"""Llama-family encoders/embedders (Qwen3-Embedding, Llama-Nemotron, Ministral/Nemotron-3 Embed) on the NPU.

Pre-norm decoder layers: RMSNorm -> attention (GQA, optional per-head q/k RMSNorm, RoPE) -> residual -> RMSNorm ->
SwiGLU MLP -> residual. `causal=True` for Qwen3-Embedding (last-token pooling), False for the bidirectional
NVIDIA models (mean pooling).

How each piece maps onto the DLA (FP16 only, 4-D tensors, no broadcasting, no reduce/sqrt):
  activations      [1, D, 1, T]; linear layers are 1x1 convolutions (bias-free here)
  RMSNorm          LayerNorm of [x, -x] over the last two axes has mean 0 and variance mean(x^2), so it returns
                   [x/rms, -x/rms]; a 2->1 convolution keeps the first half. The gain is folded into the next
                   projection's weights.
  q/k norm + RoPE  the same RMSNorm trick per head; then q' = (q@G)*COS + (q@G@R)*SIN, with G = diag(gain) and
                   R the rotate-half matrix, so the gain and the rotation are two small constant MatMuls
  GQA              K/V heads are duplicated with a reshape + concat
  residual scale   the residual stream is carried multiplied by `res_scale` (folded into the output projections and
                   the embeddings) so massive activations stay inside FP16; RMSNorm is scale-invariant
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

from .safetensors_np import SafeTensors

F16 = 10  # onnx.TensorProto.FLOAT16; onnx itself is imported only when building graphs
MASK_NEG = -10000.0


class LlamaWeights:
    def __init__(self, model_dir: str | Path) -> None:
        self.dir = Path(model_dir)
        c = self.cfg = json.loads((self.dir / "config.json").read_text())
        self.st = SafeTensors(self.dir / "model.safetensors")
        keys = list(self.st.keys())
        self.prefix = next((p for p in ("model.", "") if any(k.startswith(p + "layers.0.") for k in keys)), "")
        self.D, self.H = c["hidden_size"], c["num_attention_heads"]
        self.KV = c.get("num_key_value_heads", self.H)
        self.hd = c.get("head_dim") or self.D // self.H
        self.FF, self.L = c["intermediate_size"], c["num_hidden_layers"]
        self.eps = c.get("rms_norm_eps", 1e-6)
        self.theta = c.get("rope_theta", 10000.0)
        self.qk_norm = (self.prefix + "layers.0.self_attn.q_norm.weight") in self.st.header
        self.causal = c.get("is_causal", c.get("model_type") == "qwen3")
        self.pad = c.get("pad_token_id")
        # sequence-classification head (re-rankers): "score" (Llama-Nemotron) applied to the pooled hidden state
        self.head = next((k for k in ("score.weight", "classifier.weight") if k in self.st.header), None)
        self.table = next((k for k in (self.prefix + "embed_tokens.weight", "embed_tokens.weight", "lm_head.weight")
                           if k in self.st.header), None)

    def t(self, name: str) -> np.ndarray:
        return self.st[self.prefix + name].astype(np.float32)

    def lay(self, i: int, name: str) -> np.ndarray:
        return self.t(f"layers.{i}.{name}")


def rope_inv_freq(w: LlamaWeights) -> tuple[np.ndarray, float]:
    """Inverse frequencies and cos/sin scale, following transformers' default, 'llama3' and 'yarn' RoPE types."""
    c = w.cfg
    rp = c.get("rope_parameters") or c.get("rope_scaling") or {}
    kind = rp.get("rope_type") or rp.get("type") or "default"
    base = rp.get("rope_theta", w.theta)
    dim = w.hd
    inv = 1.0 / (base ** (np.arange(0, dim, 2, dtype=np.float64) / dim))
    if kind == "llama3":  # Llama 3.x frequency smoothing
        factor, lo, hi, old = rp["factor"], rp["low_freq_factor"], rp["high_freq_factor"], rp["original_max_position_embeddings"]
        wavelen = 2 * math.pi / inv
        inv_l = np.where(wavelen > old / lo, inv / factor, inv)
        smooth = (old / wavelen - lo) / (hi - lo)
        smoothed = (1 - smooth) * inv_l / factor + smooth * inv_l
        medium = ~(wavelen < old / hi) & ~(wavelen > old / lo)
        return np.where(medium, smoothed, inv_l), 1.0
    if kind == "yarn":
        factor, orig = rp["factor"], rp["original_max_position_embeddings"]
        mscale, mscale_all = rp.get("mscale"), rp.get("mscale_all_dim")
        get_m = lambda s, m=1.0: 1.0 if s <= 1 else 0.1 * m * math.log(s) + 1.0  # noqa: E731
        att = rp.get("attention_factor") or (get_m(factor, mscale) / get_m(factor, mscale_all) if mscale and mscale_all else get_m(factor))
        bfast, bslow = rp.get("beta_fast") or 32, rp.get("beta_slow") or 1
        corr = lambda rot: (dim * math.log(orig / (rot * 2 * math.pi))) / (2 * math.log(base))  # noqa: E731
        low, high = corr(bfast), corr(bslow)
        if rp.get("truncate", True):
            low, high = math.floor(low), math.ceil(high)
        low, high = max(low, 0), min(high, dim - 1)
        if low == high:
            high += 0.001
        ramp = np.clip((np.arange(dim // 2, dtype=np.float64) - low) / (high - low), 0, 1)
        extra = 1 - ramp
        pos = base ** (np.arange(0, dim, 2, dtype=np.float64) / dim)
        return (1.0 / (factor * pos)) * (1 - extra) + (1.0 / pos) * extra, float(att)
    return inv, 1.0


def rope_tables(w: LlamaWeights, T: int):
    inv, att = rope_inv_freq(w)
    f = np.arange(T, dtype=np.float64)[:, None] * inv[None]
    emb = np.concatenate([f, f], -1)
    return (np.cos(emb) * att).astype(np.float32), (np.sin(emb) * att).astype(np.float32)


def rotate_half_matrix(hd: int) -> np.ndarray:
    """x @ R == concat(-x[hd/2:], x[:hd/2])."""
    h = hd // 2
    R = np.zeros((hd, hd), np.float32)
    R[h:, :h] = -np.eye(h)
    R[:h, h:] = np.eye(h)
    return R


# ------------------------------------------------------------------------------------------------ NumPy reference
def _rms(x, g, eps):
    return x / np.sqrt((x * x).mean(-1, keepdims=True) + eps) * g


def reference_hidden(w: LlamaWeights, ids: np.ndarray, stats: dict | None = None) -> np.ndarray:
    """Exact FP32 forward for one unpadded sequence -> final hidden states [T, D] (after the final norm)."""
    T = len(ids)
    x = w.st.rows(w.table, ids)
    cos, sin = rope_tables(w, T)
    rep = w.H // w.KV
    for i in range(w.L):
        h = _rms(x, w.lay(i, "input_layernorm.weight"), w.eps)
        q = (h @ w.lay(i, "self_attn.q_proj.weight").T).reshape(T, w.H, w.hd)
        k = (h @ w.lay(i, "self_attn.k_proj.weight").T).reshape(T, w.KV, w.hd)
        v = (h @ w.lay(i, "self_attn.v_proj.weight").T).reshape(T, w.KV, w.hd)
        if w.qk_norm:
            q = _rms(q, w.lay(i, "self_attn.q_norm.weight"), w.eps)
            k = _rms(k, w.lay(i, "self_attn.k_norm.weight"), w.eps)
        rh = lambda z: np.concatenate([-z[..., w.hd // 2:], z[..., : w.hd // 2]], -1)  # noqa: E731
        q = q * cos[:, None] + rh(q) * sin[:, None]
        k = k * cos[:, None] + rh(k) * sin[:, None]
        k, v = np.repeat(k, rep, axis=1), np.repeat(v, rep, axis=1)
        s = np.einsum("thd,shd->hts", q, k) / math.sqrt(w.hd)
        if w.causal:
            s = s + np.triu(np.full((T, T), -1e9, np.float32), 1)
        p = np.exp(s - s.max(-1, keepdims=True)); p /= p.sum(-1, keepdims=True)
        ctx = np.einsum("hts,shd->thd", p, v).reshape(T, w.H * w.hd)
        x = x + ctx @ w.lay(i, "self_attn.o_proj.weight").T
        h2 = _rms(x, w.lay(i, "post_attention_layernorm.weight"), w.eps)
        g = h2 @ w.lay(i, "mlp.gate_proj.weight").T
        inter = (g / (1 + np.exp(-g))) * (h2 @ w.lay(i, "mlp.up_proj.weight").T)
        x = x + inter @ w.lay(i, "mlp.down_proj.weight").T
        if stats is not None:
            stats.setdefault("resid", []).append(float(np.abs(x).max()))
            stats.setdefault("inter", []).append(float(np.abs(inter).max()))
            stats.setdefault("scores", []).append(float(np.abs(s[np.isfinite(s) & (s > -1e8)]).max()))
    return _rms(x, w.t("norm.weight"), w.eps)


# ------------------------------------------------------------------------------------------------ NPU graph
def build_chunk(w: LlamaWeights, a: int, b: int, T: int, res_scale: float = 1.0, stop: str | None = None) -> bytes:
    """Layers [a, b) at sequence length T. Inputs x [1, D, 1, T] (residual stream * res_scale) and an additive mask
    [1, H, T, T]; output y, same layout as x. `stop` (debugging) ends the first layer early at one of
    rms | qkv | qknorm | rope | scores | attn | mlp and returns that tensor."""
    from onnx import helper, numpy_helper  # noqa: PLC0415
    D, H, KV, hd = w.D, w.H, w.KV, w.hd
    rep = H // KV
    nodes, inits, n = [], [], [0]

    def nid(p):
        n[0] += 1
        return f"{p}_{n[0]}"

    def const(arr, dtype=np.float16, name=None):
        name = name or nid("c")
        inits.append(numpy_helper.from_array(np.asarray(arr, dtype=dtype), name))
        return name

    def op(t, ins, **kw):
        o = nid(t.lower())
        nodes.append(helper.make_node(t, ins, [o], **kw))
        return o

    def conv(x, W):  # W: [out, in]
        return op("Conv", [x, const(W[:, :, None, None])], kernel_shape=[1, 1])

    # fresh constants per use: the DLA compiler fails on some constants shared by several layers
    neg1 = lambda: const(np.full((1, 1, 1, 1), -1.0))  # noqa: E731
    one = lambda: const(np.full((1, 1, 1, 1), 1.0))  # noqa: E731
    pick = lambda: const(np.array([1.0, 0.0]).reshape(1, 2, 1, 1))  # noqa: E731

    def rms_core(z4, M, width):
        """z4: [1, M, 1, width] -> [1, 1, M, width] normalised by its RMS over `width` (no gain)."""
        both = op("Concat", [z4, op("Mul", [z4, neg1()])], axis=2)                          # [1, M, 2, width]
        ln = op("LayerNormalization", [both, const(np.ones((1, 1, 2, width))), const(np.zeros((1, 1, 2, width)))],
                axis=2, epsilon=w.eps * res_scale * res_scale if width == D else w.eps)
        return op("Conv", [op("Transpose", [ln], perm=[0, 2, 1, 3]), pick()], kernel_shape=[1, 1])  # [1, 1, M, width]

    def rms_channels(x):  # [1, D, 1, T] -> normalised, same layout
        r = op("Reshape", [op("Transpose", [x], perm=[0, 2, 3, 1]), const(np.array([1, T, 1, D], np.int64), np.int64)])
        return op("Transpose", [rms_core(r, T, D)], perm=[0, 3, 1, 2])

    def rms_heads(z):
        """[1, N, T, hd] -> [1, N, T, 2*hd] = [z/rms, -z/rms] (per head and token). The RoPE MatMuls that follow
        take only the first half, by padding their constant matrices with zeros, so no extract step is needed."""
        both = op("Concat", [z, op("Mul", [z, neg1()])], axis=3)
        return op("LayerNormalization", [both, const(np.ones((1, 1, 1, 2 * hd))), const(np.zeros((1, 1, 1, 2 * hd)))],
                  axis=-1, epsilon=w.eps)

    cos, sin = rope_tables(w, T)
    R = rotate_half_matrix(hd)
    # fresh [1, 1, T, hd] tables per use (broadcast over heads): a table shared by several layers compiles, but the
    # DLA then computes wrong results from the second layer on
    tables = lambda N: (const(cos[None, None]), const(sin[None, None]))  # noqa: E731

    def rope(z, N, gain, scale=1.0, doubled=False):
        G = np.diag(gain * scale).astype(np.float32)
        GR = G @ R
        if doubled:  # input is [z/rms, -z/rms]: read the first half only
            G, GR = np.vstack([G, np.zeros_like(G)]), np.vstack([GR, np.zeros_like(GR)])
        rows = G.shape[0]
        Gm = const(np.broadcast_to(G[None, None], (1, N, rows, hd)))
        GRm = const(np.broadcast_to(GR[None, None], (1, N, rows, hd)))
        c, s = tables(N)
        return op("Add", [op("Mul", [op("MatMul", [z, Gm]), c]), op("Mul", [op("MatMul", [z, GRm]), s])])

    def heads(x, N):  # [1, N*hd, 1, T] -> [1, N, T, hd]
        return op("Transpose", [op("Reshape", [x, const(np.array([1, N, hd, T], np.int64), np.int64)])], perm=[0, 1, 3, 2])

    # GQA: repeat each K/V head `rep` times, in place (head j uses kv head j // rep). Concatenating copies along the
    # token axis gives [1, KV, rep*T, hd] with each head's copies adjacent; reshaping to [1, H, T, hd] then matches
    # repeat_kv exactly. (Two other ways fail: a [1, KV, 1, T*hd] reshape exceeds the DLA's dimension limit at
    # T=512, and a head-axis concat compiles but gives wrong attention outputs.)
    def dup(z):  # [1, KV, T, hd] -> [1, H, T, hd]
        if rep == 1:
            return z
        # the DLA rejects a concat that lists the same tensor twice, so each extra copy is a distinct x*1 tensor
        cat = op("Concat", [z] + [op("Mul", [z, one()]) for _ in range(rep - 1)], axis=2)
        return op("Reshape", [cat, const(np.array([1, H, T, hd], np.int64), np.int64)])

    def permute_q(W):
        return W

    def permute_o(W):
        return W

    x = "x"
    out = None
    for i in range(a, b):
        L = lambda name: w.lay(i, name)  # noqa: E731
        g_in = L("input_layernorm.weight")
        hn = rms_channels(x)
        if stop == "rms":
            out = hn; break
        q = heads(conv(hn, permute_q(L("self_attn.q_proj.weight")) * g_in[None]), H)
        k = heads(conv(hn, L("self_attn.k_proj.weight") * g_in[None]), KV)
        v = heads(conv(hn, L("self_attn.v_proj.weight") * g_in[None]), KV)
        if stop == "qkv":
            out = q; break
        if w.qk_norm:
            q, k = rms_heads(q), rms_heads(k)
            qg, kg = L("self_attn.q_norm.weight"), L("self_attn.k_norm.weight")
        else:
            qg, kg = np.ones(hd, np.float32), np.ones(hd, np.float32)
        if stop == "qknorm":
            out = q; break
        q = rope(q, H, qg, 1.0 / math.sqrt(hd), doubled=w.qk_norm)
        k = rope(k, KV, kg, doubled=w.qk_norm)
        if stop == "rope":
            out = q; break
        kt = op("Transpose", [dup(k)], perm=[0, 1, 3, 2])
        s = op("Add", [op("MatMul", [q, kt]), "mask"])
        if stop == "scores":
            out = s; break
        p = op("Softmax", [s], axis=-1)
        ctx = op("Reshape", [op("Transpose", [op("MatMul", [p, dup(v)])], perm=[0, 1, 3, 2]),
                             const(np.array([1, H * hd, 1, T], np.int64), np.int64)])
        x = op("Add", [x, conv(ctx, permute_o(L("self_attn.o_proj.weight")) * res_scale)])
        if stop == "attn":
            out = x; break
        g_post = L("post_attention_layernorm.weight")
        hn2 = rms_channels(x)
        g = conv(hn2, L("mlp.gate_proj.weight") * g_post[None])
        u = conv(hn2, L("mlp.up_proj.weight") * g_post[None])
        m = op("Mul", [op("Mul", [g, op("Sigmoid", [g])]), u])
        x = op("Add", [x, conv(m, L("mlp.down_proj.weight") * res_scale)])
        if stop == "mlp":
            out = x; break
    out = out or x
    for nd in nodes:  # rename the chosen output tensor to "y"
        nd.output[:] = ["y" if o == out else o for o in nd.output]
        nd.input[:] = ["y" if o == out else o for o in nd.input]
    out_shape = [1, D, 1, T] if stop in (None, "rms", "attn", "mlp") else None
    ins = [helper.make_tensor_value_info("x", F16, [1, D, 1, T])]
    if stop not in ("rms", "qkv", "qknorm", "rope"):
        ins.append(helper.make_tensor_value_info("mask", F16, [1, H, T, T]))
    used = {i for nd in nodes for i in nd.input}
    inits = [t for t in inits if t.name in used]  # an unused constant can trip the DLA constant path
    gph = helper.make_graph(nodes, f"llama_L{a}_{b}_T{T}", ins, [helper.make_tensor_value_info("y", F16, out_shape)], inits)
    m_ = helper.make_model(gph, opset_imports=[helper.make_opsetid("", 20)])
    m_.ir_version = 9
    return m_.SerializeToString()


# ------------------------------------------------------------------------------------------------ runtime
class LlamaEmbedderNPU:
    """Text embeddings: tokenizer -> CPU embedding lookup -> NPU layers (bucketed, chained) -> CPU final RMSNorm,
    pooling (last token for causal models, mean over real tokens otherwise) and L2 normalisation."""

    def __init__(self, model_dir: str | Path, dev, name: str, buckets=(128, 256, 512), res_scale: float = 1 / 64,
                 pooling: str | None = None, log=print, chunk_sizes=None) -> None:
        from tokenizers import Tokenizer  # noqa: PLC0415
        from .build import compile_layer_chunks  # noqa: PLC0415
        from .dla import DlaChain  # noqa: PLC0415

        self.w = LlamaWeights(model_dir)
        self.res_scale = res_scale
        self.pooling = pooling or ("last" if self.w.causal else "mean")
        self.buckets = tuple(sorted(buckets))
        self.tok = Tokenizer.from_file(str(Path(model_dir) / "tokenizer.json"))
        self.tok.enable_truncation(max_length=self.buckets[-1])
        self.table = self.w.table
        self.norm = self.w.t("norm.weight")
        # loadables top out around 500 MB: 12 layers of a 1024-wide model, 4 of a 2048-wide one
        sizes = chunk_sizes or ((12, 8, 6, 4) if self.w.D <= 1024 else (4, 2, 1))
        tag = f"{name}_s{int(round(1 / res_scale))}"
        self.chains = {}
        for T in self.buckets:
            blobs = compile_layer_chunks(f"{tag}_T{T}", self.w.L, lambda a, b, T=T: build_chunk(self.w, a, b, T, res_scale),
                                         sizes=sizes, log=log)
            self.chains[T] = DlaChain(dev, blobs, chain_input="x", shared=("mask",))

    def mask(self, n: int, T: int) -> np.ndarray:
        m = np.zeros((1, self.w.H, T, T), np.float16)
        if self.w.causal:
            m[..., np.triu_indices(T, 1)[0], np.triu_indices(T, 1)[1]] = MASK_NEG
        else:
            m[..., n:] = MASK_NEG
        return m

    def pooled_ids(self, ids: list[int]) -> np.ndarray:
        """Final-norm hidden states pooled (last token or mean over the real tokens), before normalisation."""
        n = len(ids)
        T = next(b for b in self.buckets if b >= n)
        x = np.zeros((T, self.w.D), np.float32)
        x[:n] = self.w.st.rows(self.table, ids) * self.res_scale
        chain = self.chains[T]
        chain.write("x", x.T.reshape(1, self.w.D, 1, T))
        chain.write("mask", self.mask(n, T))
        h = chain.run().astype(np.float32).reshape(self.w.D, T).T[:n]
        h = _rms(h, self.norm, self.w.eps * self.res_scale ** 2)
        return h[-1] if self.pooling == "last" else h.mean(0)

    def embed_ids(self, ids: list[int]) -> np.ndarray:
        v = self.pooled_ids(ids)
        return v / np.linalg.norm(v)

    def score_ids(self, ids: list[int]) -> float:
        """Re-rankers: the classification head on the pooled state, as a raw logit."""
        W = self.w.st[self.w.head].astype(np.float32)
        bias_name = self.w.head.replace(".weight", ".bias")
        b = self.w.st[bias_name].astype(np.float32) if bias_name in self.w.st.header else 0.0
        return float((W @ self.pooled_ids(ids) + b).ravel()[0]) / self.w.cfg.get("temperature", 1.0)

    def embed(self, texts: list[str]) -> np.ndarray:
        return np.stack([self.embed_ids(e.ids) for e in self.tok.encode_batch(texts)])

    def close(self) -> None:
        for c in self.chains.values():
            c.close()
