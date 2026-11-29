"""XLM-RoBERTa cross-encoder re-ranker (bge-reranker-v2-m3) on the NPU.

Split of work:
  CPU   tokenizer, word + position + token-type embeddings and their LayerNorm (a table lookup the DLA can't do),
        and the classifier head on the <s> token (dense -> tanh -> out_proj, 1M parameters)
  NPU   the 24 post-LN encoder layers, written the DLA way: activations [1, D, 1, T] (features as channels, tokens
        along width), linear layers as 1x1 convolutions, LayerNorm via transpose to [1, 1, T, D], attention scale
        folded into the query weights, and a full-size additive mask [1, H, T, T] (the DLA cannot broadcast).
        The layers are compiled per sequence-length bucket and split into chained loadables.
`reference_logits` is a plain NumPy FP32 implementation used to check the NPU output.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

from .safetensors_np import SafeTensors

F16 = 10  # onnx.TensorProto.FLOAT16; onnx itself is imported only when building graphs
MASK_NEG = -10000.0


class XlmrWeights:
    def __init__(self, model_dir: str | Path) -> None:
        self.dir = Path(model_dir)
        self.cfg = json.loads((self.dir / "config.json").read_text())
        self.st = SafeTensors(self.dir / "model.safetensors")
        self.D, self.H = self.cfg["hidden_size"], self.cfg["num_attention_heads"]
        self.L, self.FF = self.cfg["num_hidden_layers"], self.cfg["intermediate_size"]
        self.eps = self.cfg["layer_norm_eps"]
        self.pad = self.cfg["pad_token_id"]
        self.prefix = "roberta." if any(k.startswith("roberta.") for k in self.st.keys()) else ""

    def t(self, name: str) -> np.ndarray:
        return self.st[self.prefix + name].astype(np.float32)

    def layer(self, i: int, name: str) -> np.ndarray:
        return self.t(f"encoder.layer.{i}.{name}")


# ------------------------------------------------------------------------------------------------ NPU graph
def build_chunk(w: XlmrWeights, a: int, b: int, T: int) -> bytes:
    from onnx import helper, numpy_helper  # noqa: PLC0415
    D, H = w.D, w.H
    hd = D // H
    nodes, inits, n = [], [], [0]

    def nid(p):
        n[0] += 1
        return f"{p}_{n[0]}"

    def const(arr, dtype=np.float16):
        name = nid("c")
        inits.append(numpy_helper.from_array(np.asarray(arr, dtype=dtype), name))
        return name

    def op(t, ins, **kw):
        o = nid(t.lower())
        nodes.append(helper.make_node(t, ins, [o], **kw))
        return o

    def linear(x, W, bias, scale=1.0):  # W: [out, in] (PyTorch Linear layout)
        return op("Conv", [x, const((W * scale)[:, :, None, None]), const(bias * scale)], kernel_shape=[1, 1])

    def norm(x, g, beta):
        r = op("Transpose", [x], perm=[0, 2, 3, 1])                        # [1, D, 1, T] -> [1, 1, T, D]
        r = op("LayerNormalization", [r, const(g.reshape(1, 1, 1, D)), const(beta.reshape(1, 1, 1, D))], axis=-1, epsilon=w.eps)
        return op("Transpose", [r], perm=[0, 3, 1, 2])                     # back to [1, D, 1, T]

    shape_heads = const(np.array([1, H, hd, T], np.int64), np.int64)
    shape_merge = const(np.array([1, D, 1, T], np.int64), np.int64)
    x = "x"
    for i in range(a, b):
        L = lambda name: w.layer(i, name)  # noqa: E731
        q = linear(x, L("attention.self.query.weight"), L("attention.self.query.bias"), 1.0 / math.sqrt(hd))
        k = linear(x, L("attention.self.key.weight"), L("attention.self.key.bias"))
        v = linear(x, L("attention.self.value.weight"), L("attention.self.value.bias"))
        q = op("Transpose", [op("Reshape", [q, shape_heads])], perm=[0, 1, 3, 2])   # [1, H, T, hd]
        kt = op("Reshape", [k, shape_heads])                                         # [1, H, hd, T] = K^T
        v = op("Transpose", [op("Reshape", [v, shape_heads])], perm=[0, 1, 3, 2])   # [1, H, T, hd]
        probs = op("Softmax", [op("Add", [op("MatMul", [q, kt]), "mask"])], axis=-1)
        ctx = op("Reshape", [op("Transpose", [op("MatMul", [probs, v])], perm=[0, 1, 3, 2]), shape_merge])
        x = norm(op("Add", [x, linear(ctx, L("attention.output.dense.weight"), L("attention.output.dense.bias"))]),
                 L("attention.output.LayerNorm.weight"), L("attention.output.LayerNorm.bias"))
        h = op("Gelu", [linear(x, L("intermediate.dense.weight"), L("intermediate.dense.bias"))])
        x = norm(op("Add", [x, linear(h, L("output.dense.weight"), L("output.dense.bias"))]),
                 L("output.LayerNorm.weight"), L("output.LayerNorm.bias"))
    nodes[-1].output[0] = "y"
    g = helper.make_graph(nodes, f"xlmr_L{a}_{b}_T{T}",
                          [helper.make_tensor_value_info("x", F16, [1, D, 1, T]), helper.make_tensor_value_info("mask", F16, [1, H, T, T])],
                          [helper.make_tensor_value_info("y", F16, [1, D, 1, T])], inits)
    m = helper.make_model(g, opset_imports=[helper.make_opsetid("", 20)])
    m.ir_version = 9
    return m.SerializeToString()


# ------------------------------------------------------------------------------------------------ CPU parts
def _ln(x, g, b, eps):
    mu = x.mean(-1, keepdims=True)
    var = ((x - mu) ** 2).mean(-1, keepdims=True)
    return (x - mu) / np.sqrt(var + eps) * g + b


def _erf(x):  # Abramowitz & Stegun 7.1.26, |error| < 1.5e-7
    s = np.sign(x)
    a = np.abs(x)
    t = 1.0 / (1.0 + 0.3275911 * a)
    y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * np.exp(-a * a)
    return s * y


class CpuParts:
    def __init__(self, w: XlmrWeights) -> None:
        self.w = w
        self.word = w.st[w.prefix + "embeddings.word_embeddings.weight"]   # memory-mapped
        self.pos = w.t("embeddings.position_embeddings.weight")
        self.tok = w.t("embeddings.token_type_embeddings.weight")[0]
        self.ln_g, self.ln_b = w.t("embeddings.LayerNorm.weight"), w.t("embeddings.LayerNorm.bias")
        self.cls_w, self.cls_b = w.st["classifier.dense.weight"].astype(np.float32), w.st["classifier.dense.bias"].astype(np.float32)
        self.out_w, self.out_b = w.st["classifier.out_proj.weight"].astype(np.float32), w.st["classifier.out_proj.bias"].astype(np.float32)

    def embed(self, ids: np.ndarray) -> np.ndarray:
        """ids [T] (right-padded with pad id) -> [T, D] float32."""
        mask = (ids != self.w.pad).astype(np.int64)
        positions = np.cumsum(mask) * mask + self.w.pad
        x = self.word[ids].astype(np.float32) + self.pos[positions] + self.tok
        return _ln(x, self.ln_g, self.ln_b, self.w.eps)

    def head(self, cls_vec: np.ndarray) -> float:
        h = np.tanh(cls_vec @ self.cls_w.T + self.cls_b)
        return float((h @ self.out_w.T + self.out_b)[0])


def additive_mask(n_real: int, T: int, H: int) -> np.ndarray:
    m = np.zeros((1, H, T, T), np.float16)
    m[..., n_real:] = MASK_NEG
    return m


def reference_logits(w: XlmrWeights, cpu: CpuParts, ids: np.ndarray) -> float:
    """Exact FP32 forward pass in NumPy (no padding) - the yardstick for the NPU path."""
    x = cpu.embed(ids)
    D, H = w.D, w.H
    hd = D // H
    for i in range(w.L):
        L = lambda name: w.layer(i, name)  # noqa: E731
        q = (x @ L("attention.self.query.weight").T + L("attention.self.query.bias")).reshape(-1, H, hd).transpose(1, 0, 2)
        k = (x @ L("attention.self.key.weight").T + L("attention.self.key.bias")).reshape(-1, H, hd).transpose(1, 0, 2)
        v = (x @ L("attention.self.value.weight").T + L("attention.self.value.bias")).reshape(-1, H, hd).transpose(1, 0, 2)
        s = q @ k.transpose(0, 2, 1) / math.sqrt(hd)
        p = np.exp(s - s.max(-1, keepdims=True))
        p /= p.sum(-1, keepdims=True)
        ctx = (p @ v).transpose(1, 0, 2).reshape(-1, D)
        x = _ln(x + ctx @ L("attention.output.dense.weight").T + L("attention.output.dense.bias"),
                L("attention.output.LayerNorm.weight"), L("attention.output.LayerNorm.bias"), w.eps)
        hdn = x @ L("intermediate.dense.weight").T + L("intermediate.dense.bias")
        hdn = 0.5 * hdn * (1.0 + _erf(hdn / math.sqrt(2.0)))
        x = _ln(x + hdn @ L("output.dense.weight").T + L("output.dense.bias"),
                L("output.LayerNorm.weight"), L("output.LayerNorm.bias"), w.eps)
    return cpu.head(x[0])


# ------------------------------------------------------------------------------------------------ runtime
class XlmrRerankerNPU:
    """Scores (query, passage) pairs: tokenizer -> CPU embeddings -> NPU encoder (bucketed, chained) -> CPU head."""

    def __init__(self, model_dir: str | Path, dev, buckets=(128, 256, 512), name: str = "bge-reranker-v2-m3", log=print) -> None:
        from tokenizers import Tokenizer  # noqa: PLC0415
        from .build import compile_layer_chunks  # noqa: PLC0415
        from .dla import DlaChain  # noqa: PLC0415

        self.w = XlmrWeights(model_dir)
        self.cpu = CpuParts(self.w)
        self.buckets = tuple(sorted(buckets))
        self.tok = Tokenizer.from_file(str(Path(model_dir) / "tokenizer.json"))
        self.tok.enable_truncation(max_length=self.buckets[-1])
        self.chains = {}
        for T in self.buckets:
            blobs = compile_layer_chunks(f"{name}_T{T}", self.w.L, lambda a, b, T=T: build_chunk(self.w, a, b, T), log=log)
            self.chains[T] = DlaChain(dev, blobs, chain_input="x", shared=("mask",))

    def logit_ids(self, ids: list[int]) -> float:
        n = len(ids)
        T = next(b for b in self.buckets if b >= n)
        padded = np.full(T, self.w.pad, np.int64)
        padded[:n] = ids
        x = self.cpu.embed(padded)                                   # [T, D]
        chain = self.chains[T]
        chain.write("x", x.T.reshape(1, self.w.D, 1, T))
        chain.write("mask", additive_mask(n, T, self.w.H))
        y = chain.run().astype(np.float32).reshape(self.w.D, T)
        return self.cpu.head(y[:, 0])

    def scores(self, query: str, docs: list[str]) -> list[float]:
        encs = self.tok.encode_batch([(query, d) for d in docs])
        logits = [self.logit_ids(e.ids) for e in encs]
        return [1.0 / (1.0 + math.exp(-z)) for z in logits]

    def close(self) -> None:
        for c in self.chains.values():
            c.close()
