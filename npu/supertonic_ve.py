"""Supertonic-3 flow-matching vector estimator on the NPU.

The ONNX model runs a batch of two (classifier-free guidance: conditional + unconditional) through 24 blocks and
returns x + (4 v_cond - 3 v_uncond) / steps. Here everything that does not depend on the noisy latent - the time
embedding, the text/style keys and values of both branches, the rotary tables and the masks - is computed once on
the CPU (NumPy, from the ONNX weights), and the latent path runs on the DLA once per branch per step; the guidance mix
and the Euler update are a few element-wise ops on the CPU.

Latent path per branch (512 channels, T frames, all masked by the latent mask m):
  proj_in 144->512
  4 x [ ConvNeXt(d=1,2,4,8) ; + time bias ; ConvNeXt ; text cross-attention ; ConvNeXt ; style attention ]
  ConvNeXt x 4 ; proj_out 512->144
  ConvNeXt   edge pad (replicate) -> depthwise k5 (dilation d) -> LayerNorm -> 512->2048 GELU ->2048->512 * gamma, residual
  text attn  8 heads x 64, rotary on q and k (positions i / n_valid), scores / 16, masked softmax over text, out 512->512,
             residual, LayerNorm
  style attn 2 heads x 128 against 50 style tokens (keys through tanh), scores / 16, out 256->512, residual, LayerNorm
`reference_branch` is the NumPy FP32 version of the latent path (checked against ONNX Runtime); `build_ve_graph` is the
DLA version of the same code.
"""
from __future__ import annotations

import itertools
from pathlib import Path

import numpy as np

from .xlmr import _erf

F16 = 10
MASK_NEG = -10000.0
GROUPS = 4


class VEWeights:
    def __init__(self, onnx_path: str | Path) -> None:
        import onnx  # noqa: PLC0415
        from onnx import numpy_helper  # noqa: PLC0415
        m = onnx.load(str(onnx_path))
        self.init = {t.name: numpy_helper.to_array(t).astype(np.float32) for t in m.graph.initializer}
        self.const = {}
        for n in m.graph.node:
            if n.op_type == "Constant":
                self.const[n.output[0]] = numpy_helper.to_array(n.attribute[0].t)
        self.nodes = {n.name: n for n in m.graph.node}
        P = "/vector_estimator/vector_field/"
        self.P = P
        self.proj_in = self.w(P + "proj_in/net/Conv")[:, :, 0]
        self.proj_out = self.w(P + "proj_out/net/Conv")[:, :, 0]
        # time encoder
        self.t_freq = self.v(self.nodes[P + "time_encoder/sinusoidal/Mul_1"].input[1]).reshape(-1)
        self.t_scale = float(self.v(self.nodes[P + "time_encoder/sinusoidal/Mul"].input[1]).ravel()[0])
        g0, g2 = self.nodes[P + "time_encoder/mlp/mlp.0/linear/Gemm"], self.nodes[P + "time_encoder/mlp/mlp.2/linear/Gemm"]
        self.t_w0, self.t_b0 = self.v(g0.input[1]), self.v(g0.input[2])
        self.t_w2, self.t_b2 = self.v(g2.input[1]), self.v(g2.input[2])
        self.blocks = []
        for g in range(GROUPS):
            b = 6 * g
            self.blocks.append({
                "conv0": [self.convnext(f"main_blocks.{b}/convnext.{j}") for j in range(4)],
                "time": self.linear(f"main_blocks.{b + 1}/linear/linear"),
                "conv1": self.convnext(f"main_blocks.{b + 2}/convnext.0"),
                "text": self.text_attn(b + 3),
                "conv2": self.convnext(f"main_blocks.{b + 4}/convnext.0"),
                "style": self.style_attn(b + 5),
            })
        self.last = [self.convnext(f"last_convnext/convnext.{j}") for j in range(4)]
        # unconditional (guidance) tokens and the learned style keys
        self.text_uncond = self.init["vector_estimator.tts.ttl.uncond_masker.text_special_token"].reshape(-1)   # [256]
        self.style_key_uncond = self.init["vector_estimator.tts.ttl.uncond_masker.style_key_special_token"][0]  # [50, 256]
        self.style_val_uncond = self.init["vector_estimator.tts.ttl.uncond_masker.style_value_special_token"][0]
        self.style_key_cond = self.v(self.nodes["/vector_estimator/Tile"].input[0])[0]                          # [50, 256]
        # guidance: v = cfg_cond * v_cond - cfg_uncond * v_uncond (4 and 3 in this export)
        self.cfg_cond = float(self.v(self.nodes["/Mul_1"].input[1]).ravel()[0])
        self.cfg_uncond = float(self.v(self.nodes["/Mul_2"].input[1]).ravel()[0])

    def v(self, name):
        if name in self.init:
            return self.init[name]
        return np.asarray(self.const[name], np.float32)

    def w(self, node_name, i=1):
        return self.v(self.nodes[node_name].input[i])

    def linear(self, scope):
        mm, add = self.nodes[self.P + scope + "/MatMul"], self.nodes[self.P + scope + "/Add"]
        b = self.v(add.input[0] if add.input[0] in self.init else add.input[1])
        return self.v(mm.input[1]), b                                   # W [in, out] (x @ W + b)

    def convnext(self, scope):
        p = self.P + scope
        dw = self.nodes[p + "/dwconv/Conv"]
        dil = next(a for a in dw.attribute if a.name == "dilations").ints[0]
        ln = self.nodes[p + "/norm/norm/LayerNormalization"]
        eps = next(a.f for a in ln.attribute if a.name == "epsilon")
        gamma_node = self.nodes[p + "/Mul_2"]
        gamma = self.v(gamma_node.input[0] if gamma_node.input[0] in self.init else gamma_node.input[1]).reshape(-1)
        return {"dw_w": self.v(dw.input[1])[:, 0, :], "dw_b": self.v(dw.input[2]), "dil": dil,
                "ln_g": self.v(ln.input[1]), "ln_b": self.v(ln.input[2]), "eps": eps,
                "w1": self.w(p + "/pwconv1/Conv")[:, :, 0], "b1": self.w(p + "/pwconv1/Conv", 2),
                "w2": self.w(p + "/pwconv2/Conv")[:, :, 0], "b2": self.w(p + "/pwconv2/Conv", 2), "gamma": gamma}

    def _norm(self, scope):
        ln = self.nodes[self.P + scope + "/norm/norm/LayerNormalization"]
        return self.v(ln.input[1]), self.v(ln.input[2]), next(a.f for a in ln.attribute if a.name == "epsilon")

    def _score_divisor(self, scope):
        """The scalar the attention scores are divided by (the Div fed by the q.k MatMul)."""
        mm = {n.output[0] for name, n in self.nodes.items() if name.startswith(self.P + scope + "/MatMul") and n.op_type == "MatMul"}
        div = next(n for name, n in self.nodes.items() if name.startswith(self.P + scope + "/") and n.op_type == "Div" and n.input[0] in mm)
        return float(self.v(div.input[1]).ravel()[0])

    def text_attn(self, b):
        s = f"main_blocks.{b}/attn"
        d = {k: self.linear(f"{s}/{n}/linear") for k, n in (("q", "W_query"), ("k", "W_key"), ("v", "W_value"), ("o", "out_fc"))}
        d["scale"] = self._score_divisor(s)
        d["norm"] = self._norm(f"main_blocks.{b}")
        # rotary tables are shared by all four text-attention blocks (computed in block 3)
        base = self.P + "main_blocks.3/attn"
        d["theta"] = self.v(self.nodes[base + "/Mul"].input[1]).reshape(-1)               # [32]
        d["increments"] = self.v(self.nodes[base + "/Slice"].input[0]).reshape(-1)        # [1000]
        return d

    def style_attn(self, b):
        s = f"main_blocks.{b}/attention"
        d = {k: self.linear(f"{s}/{n}/linear") for k, n in (("q", "W_query"), ("k", "W_key"), ("v", "W_value"), ("o", "out_fc"))}
        d["scale"] = self._score_divisor(s)
        d["norm"] = self._norm(f"main_blocks.{b}")
        return d


# ------------------------------------------------------------------------------------------------ CPU-side prep
def _ln(x, g, b, eps):  # x [T, C]
    mu = x.mean(-1, keepdims=True)
    var = ((x - mu) ** 2).mean(-1, keepdims=True)
    return (x - mu) / np.sqrt(var + eps) * g + b


def time_embedding(w: VEWeights, step: int, total: int) -> np.ndarray:
    t = step / total * w.t_scale
    e = t * w.t_freq
    h = np.concatenate([np.sin(e), np.cos(e)]) @ w.t_w0.T + w.t_b0
    h = h * np.tanh(np.log1p(np.exp(h)))                     # Mish
    return h @ w.t_w2.T + w.t_b2                              # [64]


def time_biases(w: VEWeights, step: int, total: int) -> list[np.ndarray]:
    te = time_embedding(w, step, total)
    return [te @ blk["time"][0] + blk["time"][1] for blk in w.blocks]   # 4 x [512]


def rotary(w: VEWeights, n_valid: int, T: int) -> tuple[np.ndarray, np.ndarray]:
    """cos/sin [T, 64] for positions increments[i] / n_valid (both halves of each head share the 32 angles)."""
    d = w.blocks[0]["text"]
    ang = (d["increments"][:T] / n_valid)[:, None] * d["theta"][None]
    return np.concatenate([np.cos(ang)] * 2, -1), np.concatenate([np.sin(ang)] * 2, -1)


def _rot(z, cos, sin):  # z [..., T, 64]
    h = z.shape[-1] // 2
    rh = np.concatenate([-z[..., h:], z[..., :h]], -1)
    return z * cos + rh * sin


class BranchContext:
    """Per-utterance, per-branch inputs of the latent path (text/style keys and values, masks, rotary tables)."""

    _serial = itertools.count(1)  # next() is atomic under the GIL; "+= 1" on a class attribute is not

    def __init__(self, w: VEWeights, text_emb: np.ndarray, n_text: int, style_ttl: np.ndarray, n_lat: int, T: int,
                 Tt: int, cond: bool) -> None:
        self.serial = next(BranchContext._serial)   # unique per utterance (id() can be reused once an old context is freed)
        self.T, self.Tt, self.n_lat, self.n_text = T, Tt, n_lat, n_text
        te = np.zeros((Tt, 256), np.float32)
        if cond:
            te[:n_text] = text_emb[:, :n_text].T
        else:
            te[:] = w.text_uncond[None]
        self.m = (np.arange(T) < n_lat).astype(np.float32)
        self.rc, self.rs = rotary(w, n_lat, T)
        rck, rsk = rotary(w, n_text, Tt)
        tmask = np.where(np.arange(Tt) < n_text, 0.0, MASK_NEG).astype(np.float32)
        self.tmask = np.broadcast_to(tmask[None, None, :], (8, T, Tt)).copy()
        self.text_kv, self.style_kv = [], []
        sk = w.style_key_cond if cond else w.style_key_uncond
        sv = style_ttl[0] if cond else w.style_val_uncond
        for blk in w.blocks:
            d = blk["text"]
            k = (te @ d["k"][0] + d["k"][1]).reshape(Tt, 8, 64).transpose(1, 0, 2)          # [8, Tt, 64]
            v = (te @ d["v"][0] + d["v"][1]).reshape(Tt, 8, 64).transpose(1, 0, 2)
            self.text_kv.append((_rot(k, rck, rsk).transpose(0, 2, 1), v))                    # K^T [8, 64, Tt], V
            s = blk["style"]
            ks = np.tanh((sk @ s["k"][0] + s["k"][1]).reshape(50, 2, 128).transpose(1, 2, 0))  # [2, 128, 50]
            vs = (sv @ s["v"][0] + s["v"][1]).reshape(50, 2, 128).transpose(1, 0, 2)          # [2, 50, 128]
            self.style_kv.append((ks, vs))


# ------------------------------------------------------------------------------------------------ NumPy reference
def _convnext_ref(x, c, m):  # x [512, T]
    xm = x * m
    P = 2 * c["dil"]
    xp = np.concatenate([np.repeat(xm[:, :1], P, 1), xm, np.repeat(xm[:, -1:], P, 1)], 1)   # edge padding
    k = c["dw_w"].shape[1]
    y = sum(xp[:, j * c["dil"]: j * c["dil"] + x.shape[1]] * c["dw_w"][:, j:j + 1] for j in range(k)) + c["dw_b"][:, None]
    y = _ln((y * m).T, c["ln_g"], c["ln_b"], c["eps"]).T
    h = c["w1"] @ y + c["b1"][:, None]
    h = 0.5 * h * (1 + _erf(h / 1.414199948310852))       # GELU as exported (sqrt(2) rounded to 1.4142)
    y = (c["w2"] @ h + c["b2"][:, None]) * c["gamma"][:, None]
    return (xm + y) * m


def _softmax(s):
    s = s - s.max(-1, keepdims=True)
    e = np.exp(s)
    return e / e.sum(-1, keepdims=True)


def reference_branch(w: VEWeights, ctx: BranchContext, x_lat: np.ndarray, tbias: list[np.ndarray]) -> np.ndarray:
    """x_lat [144, T] -> v [144, T] for one guidance branch (FP32)."""
    m = ctx.m[None]
    x = (w.proj_in @ x_lat) * m
    for g, blk in enumerate(w.blocks):
        for c in blk["conv0"]:
            x = _convnext_ref(x, c, m)
        x = (x + tbias[g][:, None]) * m
        x = _convnext_ref(x, blk["conv1"], m)
        d = blk["text"]
        xm = x * m
        q = (xm.T @ d["q"][0] + d["q"][1]).reshape(-1, 8, 64).transpose(1, 0, 2)
        q = _rot(q, ctx.rc, ctx.rs)
        kt, v = ctx.text_kv[g]
        p = _softmax(q @ kt / d["scale"] + ctx.tmask)
        o = (p @ v).transpose(1, 0, 2).reshape(-1, 512) @ d["o"][0] + d["o"][1]
        x = _ln(o * m.T + xm.T, *d["norm"]).T * m
        x = _convnext_ref(x, blk["conv2"], m)
        s = blk["style"]
        xm = x * m
        q = (xm.T @ s["q"][0] + s["q"][1]).reshape(-1, 2, 128).transpose(1, 0, 2)
        ks, vs = ctx.style_kv[g]
        p = _softmax(q @ ks / s["scale"])
        o = (p @ vs).transpose(1, 0, 2).reshape(-1, 256) @ s["o"][0] + s["o"][1]
        x = _ln(o * m.T + xm.T, *s["norm"]).T * m
    for c in w.last:
        x = _convnext_ref(x, c, m)
    return (w.proj_out @ x) * m


# ------------------------------------------------------------------------------------------------ NPU graph
def build_ve_graph(w: VEWeights, T: int, Tt: int, stop: int | None = None) -> bytes:
    """One guidance branch of the latent path for a bucket of T latent frames and Tt text characters (DLA layout
    [1, C, 1, T]). Inputs: x [1,144,1,T], m [1,1,1,T], tb0..3 [1,512,1,T], rc/rs [1,1,T,64], tmask [1,8,T,Tt],
    kt0..3 [1,8,64,Tt], v0..3 [1,8,Tt,64], ks0..3 [1,2,128,50], vs0..3 [1,2,50,128], ohl [1,1,T,1] (one-hot of the
    last real frame), im [1,1,1,T] (1 - m). Output y = v [1,144,1,T]. The depthwise convs see edge copies of the last
    real frame in place of the bucket's padding, so a bucket computes exactly what the unpadded sequence would."""
    from .granite_speech import _graph_tools  # noqa: PLC0415
    from .llama_family import rotate_half_matrix  # noqa: PLC0415
    const, op, finish = _graph_tools()
    C = 512

    def conv1x1(x, W, b=None, scale=1.0):        # W [out, in]
        ins = [x, const((W * scale)[:, :, None, None])] + ([const(b * scale)] if b is not None else [])
        return op("Conv", ins, kernel_shape=[1, 1])

    def shape(z, s):
        return op("Reshape", [z, const(np.array(s, np.int64), np.int64)])

    def mask(z):
        return op("Mul", [z, "m"])

    def norm(x, g, b, eps):
        r = op("Transpose", [x], perm=[0, 2, 3, 1])
        r = op("LayerNormalization", [r, const(g.reshape(1, 1, 1, C)), const(b.reshape(1, 1, 1, C))], axis=-1, epsilon=eps)
        return op("Transpose", [r], perm=[0, 3, 1, 2])

    def convnext(x, c):
        xm = mask(x)
        d, K = c["dil"], c["dw_w"].shape[1]
        P = (K // 2) * d
        # edge padding exactly as for an unpadded sequence of n real frames: copies of frame 0 on the left, copies of
        # frame n-1 on the right - written over the bucket's padded frames (ohl = one-hot of frame n-1, im = 1 - m)
        # and beyond the bucket end
        E = np.zeros((1, 1, T, P), np.float32)
        E[0, 0, 0, :] = 1.0
        xm4 = shape(xm, [1, 1, C, T])
        left = op("MatMul", [xm4, const(E)])                                  # [1, 1, C, P]
        last = op("MatMul", [xm4, "ohl"])                                     # [1, 1, C, 1]
        right = op("MatMul", [last, const(np.ones((1, 1, 1, P)))])            # [1, 1, C, P]
        xf = shape(op("Add", [xm4, op("MatMul", [last, "im"])]), [1, C, 1, T])
        if (K - 1) * d + 1 <= 32:
            xp = op("Concat", [shape(left, [1, C, 1, P]), xf, shape(right, [1, C, 1, P])], axis=3)
            y = op("Conv", [xp, const(c["dw_w"][:, None, None, :]), const(c["dw_b"])], group=C,
                   kernel_shape=[1, K], dilations=[1, d])
        else:
            # kernel span too wide for the DLA: fold time into d phases ([1, C, T/d, d], t = h*d + w), so the dilated
            # conv becomes a plain Kx1 conv down the h axis; the K//2 pad rows are the edge copies
            rows = K // 2
            xp = op("Concat", [shape(left, [1, C, rows, d]), shape(xf, [1, C, T // d, d]), shape(right, [1, C, rows, d])], axis=2)
            y = op("Conv", [xp, const(c["dw_w"][:, None, :, None]), const(c["dw_b"])], group=C, kernel_shape=[K, 1])
            y = shape(y, [1, C, 1, T])
        y = norm(mask(y), c["ln_g"], c["ln_b"], c["eps"])
        h = op("Gelu", [conv1x1(y, c["w1"], c["b1"])])
        y = conv1x1(h, c["w2"] * c["gamma"][:, None], c["b2"] * c["gamma"])
        return mask(op("Add", [xm, y]))

    R = rotate_half_matrix(64)
    k = [0]

    def done(z):  # debugging: stop after `stop` stages (convnext / time / attention) and return that state
        k[0] += 1
        return stop is not None and k[0] >= stop

    x = mask(conv1x1("x", w.proj_in))
    ins = [("x", [1, 144, 1, T]), ("m", [1, 1, 1, T]), ("ohl", [1, 1, T, 1]), ("im", [1, 1, 1, T]),
           ("rc", [1, 1, T, 64]), ("rs", [1, 1, T, 64]), ("tmask", [1, 8, T, Tt])]
    for g, blk in enumerate(w.blocks):
        ins += [(f"tb{g}", [1, C, 1, T]), (f"kt{g}", [1, 8, 64, Tt]), (f"v{g}", [1, 8, Tt, 64]),
                (f"ks{g}", [1, 2, 128, 50]), (f"vs{g}", [1, 2, 50, 128])]
        for c in blk["conv0"]:
            x = convnext(x, c)
            if done(x):
                return finish(x, "ve_dbg", ins, [1, C, 1, T])
        x = mask(op("Add", [x, f"tb{g}"]))
        if done(x):
            return finish(x, "ve_dbg", ins, [1, C, 1, T])
        x = convnext(x, blk["conv1"])
        d = blk["text"]
        xm = mask(x)
        q = op("Transpose", [shape(conv1x1(xm, d["q"][0].T, d["q"][1], 1.0 / d["scale"]), [1, 8, 64, T])], perm=[0, 1, 3, 2])
        q = op("Add", [op("Mul", [q, "rc"]), op("Mul", [op("MatMul", [q, const(np.broadcast_to(R, (1, 8, 64, 64)))]), "rs"])])
        p = op("Softmax", [op("Add", [op("MatMul", [q, f"kt{g}"]), "tmask"])], axis=-1)
        o = shape(op("Transpose", [op("MatMul", [p, f"v{g}"])], perm=[0, 1, 3, 2]), [1, C, 1, T])
        o = mask(conv1x1(o, d["o"][0].T, d["o"][1]))
        x = mask(norm(op("Add", [o, xm]), *d["norm"]))
        if done(x):
            return finish(x, "ve_dbg", ins, [1, C, 1, T])
        x = convnext(x, blk["conv2"])
        s = blk["style"]
        xm = mask(x)
        q = op("Transpose", [shape(conv1x1(xm, s["q"][0].T, s["q"][1], 1.0 / s["scale"]), [1, 2, 128, T])], perm=[0, 1, 3, 2])
        p = op("Softmax", [op("MatMul", [q, f"ks{g}"])], axis=-1)
        o = shape(op("Transpose", [op("MatMul", [p, f"vs{g}"])], perm=[0, 1, 3, 2]), [1, 256, 1, T])
        o = mask(conv1x1(o, s["o"][0].T, s["o"][1]))
        x = mask(norm(op("Add", [o, xm]), *s["norm"]))
        if done(x):
            return finish(x, "ve_dbg", ins, [1, C, 1, T])
    for c in w.last:
        x = convnext(x, c)
    y = mask(conv1x1(x, w.proj_out))
    return finish(y, f"supertonic_ve_T{T}_Tt{Tt}", ins, [1, 144, 1, T])


class VectorEstimatorNPU:
    """Both guidance branches on the DLA (one module each, same loadable), guidance mix + Euler step on the CPU."""

    BUCKETS = ((64, 96), (128, 160), (192, 256), (320, 384))

    def __init__(self, w: VEWeights, dev, buckets=BUCKETS, log=print, lock=None) -> None:
        import contextlib  # noqa: PLC0415
        self.w, self.dev, self.log = w, dev, log
        self.buckets = tuple(sorted(buckets))
        import threading  # noqa: PLC0415
        self.lock = lock or contextlib.nullcontext()
        self.mods: dict = {}
        self.last_used: dict = {}
        self.pins: dict = {}
        self._mu = threading.Lock()
        self._ctx_id = None

    def pick(self, n_lat: int, n_text: int):
        return next(((T, Tt) for T, Tt in self.buckets if T >= n_lat and Tt >= n_text), None)

    def modules(self, key):
        import time  # noqa: PLC0415
        from .build import load_or_compile  # noqa: PLC0415
        from .dla import DlaModule  # noqa: PLC0415
        with self._mu:
            if key not in self.mods:
                T, Tt = key
                blob = load_or_compile(f"supertonic3_ve_T{T}_Tt{Tt}", lambda: build_ve_graph(self.w, T, Tt), self.log)
                self.dev.cuda.bind()
                self.mods[key] = (DlaModule(self.dev, blob), DlaModule(self.dev, blob))
            self.last_used[key] = time.monotonic()
            return self.mods[key]

    def pin(self, key) -> None:
        with self._mu:
            self.pins[key] = self.pins.get(key, 0) + 1

    def unpin(self, key) -> None:
        import time  # noqa: PLC0415
        with self._mu:
            left = self.pins.get(key, 0) - 1
            if left <= 0:
                self.pins.pop(key, None)
            else:
                self.pins[key] = left
            self.last_used[key] = time.monotonic()

    def _write_context(self, mods, ctxs) -> None:
        for mod, c in zip(mods, ctxs):
            T = c.T
            mod.write("m", c.m.reshape(1, 1, 1, T))
            oh = np.zeros((1, 1, T, 1), np.float32)
            oh[0, 0, c.n_lat - 1, 0] = 1.0
            mod.write("ohl", oh)
            mod.write("im", (1.0 - c.m).reshape(1, 1, 1, T))
            mod.write("rc", c.rc[None, None])
            mod.write("rs", c.rs[None, None])
            mod.write("tmask", c.tmask[None])
            for g, ((kt, v), (ks, vs)) in enumerate(zip(c.text_kv, c.style_kv)):
                mod.write(f"kt{g}", kt[None]); mod.write(f"v{g}", v[None])
                mod.write(f"ks{g}", ks[None]); mod.write(f"vs{g}", vs[None])

    def step(self, x: np.ndarray, ctxs: list, tbias: list, total: int) -> np.ndarray:
        """x [144, T] (bucket length) -> next latent [144, T]; ctxs = [conditional, unconditional] BranchContexts."""
        from .dla import keep_awake  # noqa: PLC0415
        T = ctxs[0].T
        bucket = (T, ctxs[0].Tt)
        with self.lock, keep_awake():
            mods = self.modules(bucket)
            self.pin(bucket)
            try:
                self.dev.cuda.bind()
                key = (T, ctxs[0].Tt, ctxs[0].serial, ctxs[1].serial)
                if self._ctx_id != key:
                    self._write_context(mods, ctxs)
                    self._ctx_id = key
                outs = []
                for mod in mods:
                    mod.write("x", x.reshape(1, 144, 1, T))
                    for g, b in enumerate(tbias):
                        mod.write(f"tb{g}", np.broadcast_to(b.reshape(1, 512, 1, 1), (1, 512, 1, T)))
                for mod in mods:
                    mod.submit()
                for mod in mods:
                    self.dev.cuda.sync(mod.stream)
                    outs.append(mod.read(0).astype(np.float32).reshape(144, T))
            finally:
                self.unpin(bucket)
        vc, vu = outs
        return (x + (self.w.cfg_cond * vc - self.w.cfg_uncond * vu) / total) * ctxs[0].m[None]

    def unload_idle(self, max_idle_s: float) -> list:
        import time  # noqa: PLC0415
        with self._mu:
            freed = []
            for key in list(self.mods):
                if self.pins.get(key, 0) > 0:
                    continue
                if time.monotonic() - self.last_used.get(key, 0) > max_idle_s:
                    self.dev.cuda.bind()
                    for mod in self.mods.pop(key):
                        mod.close()
                    freed.append(key)
                    if self._ctx_id is not None:
                        self._ctx_id = None
            return freed

    def close(self) -> None:
        """Frees every bucket that no request has pinned. The caller holds the NPU lock (self.lock, which step()
        runs under); taking it here as well would deadlock."""
        with self._mu:
            for key in list(self.mods):
                if self.pins.get(key, 0) > 0:
                    continue
                self.dev.cuda.bind()
                for mod in self.mods.pop(key):
                    mod.close()
                self._ctx_id = None
