"""IBM Granite Speech 5.0 470M TurboCTC (Apache-2.0) speech-to-text on the NPU.

A 16-layer Conformer encoder with a CTC head: fully non-autoregressive, so the whole network runs on the DLA and only
the front end and the greedy CTC decode stay on the CPU.

Split of work:
  CPU   log-mel features (NumPy port of the model's torchaudio front end: 80 mels, deltas, frames stacked in pairs ->
        320-dim at 50 Hz), masks, the softmax of the self-conditioned CTC step (the DLA cannot compile a softmax over
        16,384 tokens), argmax + CTC collapse, detokenisation
  NPU   input projection, all 16 Conformer blocks, the 16,384-token projection (twice: mid-layer self-conditioning
        and the final CTC head share it) and the projection back into the encoder

How the Conformer maps onto the DLA (FP16, 4-D tensors):
  activations     [1, D, 1, T]; linear layers are 1x1 convolutions; LayerNorm via transpose to [1, 1, T, D]
  subsampling     layers 0 and 1 halve the frame rate: stride-2 depthwise conv + 1x2 average pool (50 -> 12.5 Hz)
  attention       block-wise (128 frames) with Shaw relative positions: blocks are folded into the head axis
                  ([1, H*nb, 128, hd]); the position bias q_i . E[i-j] is a MatMul batched over the query position
                  against a constant [128, hd, 128] table per layer; scale folded into the query weights
  conv module     GLU as two 1x1 convs and a sigmoid gate, frame mask (padded frames -> 0), depthwise 1x7 conv with
                  BatchNorm folded in, SiLU as x*sigmoid(x)
  vocab           the 16384 -> 1024 projection is four 4096-channel convolutions summed (16384 input channels do not
                  compile)
Length buckets of 512 / 1024 / 1536 frames at 50 Hz (10.24 / 20.48 / 30.72 s). Padding is masked exactly like the
reference implementation, so a bucket gives the same result as the unpadded input.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

from .safetensors_np import SafeTensors

F16 = 10
MASK_NEG = -10000.0
SR, HOP, N_FFT, WIN = 16000, 160, 512, 400


class GraniteWeights:
    def __init__(self, model_dir: str | Path) -> None:
        self.dir = Path(model_dir)
        cfg = json.loads((self.dir / "config.json").read_text())
        e = self.ecfg = cfg["encoder_config"]
        self.st = SafeTensors(self.dir / "model.safetensors")
        self.D, self.H, self.hd = e["hidden_size"], e["num_attention_heads"], e["head_dim"]
        self.FF, self.L, self.K = e["intermediate_size"], e["num_hidden_layers"], e["conv_kernel_size"]
        self.inner = self.D * e["conv_expansion_factor"]
        self.sub = set(e["subsample_layers"])
        self.block, self.maxpos = e["context_size"], e["max_position_embeddings"]
        self.V, self.blank = cfg["vocab_size"], cfg["pad_token_id"]
        self.mid = self.L // 2          # self-conditioned CTC after layer mid-1
        self.n_mels = e["num_mel_bins"]

    def t(self, name: str) -> np.ndarray:
        return self.st["encoder." + name].astype(np.float32)

    def lay(self, i: int, name: str) -> np.ndarray:
        return self.t(f"layers.{i}.{name}")

    def div(self, i: int) -> int:
        """Frame-rate divisor at the input of layer i (1, 2, then 4)."""
        return 2 ** sum(1 for s in self.sub if s < i)


# ------------------------------------------------------------------------------------------------ CPU front end
def _mel_filterbank(n_mels: int) -> np.ndarray:
    """torchaudio.functional.melscale_fbanks(257, 0, 8000, n_mels, 16000, norm=None, mel_scale='htk') -> [257, n_mels]."""
    all_freqs = np.linspace(0, SR // 2, N_FFT // 2 + 1)
    hz2mel = lambda f: 2595.0 * np.log10(1.0 + f / 700.0)  # noqa: E731
    f_pts = 700.0 * (10 ** (np.linspace(hz2mel(0.0), hz2mel(SR / 2), n_mels + 2) / 2595.0) - 1.0)
    f_diff = f_pts[1:] - f_pts[:-1]
    slopes = f_pts[None, :] - all_freqs[:, None]
    down, up = -slopes[:, :-2] / f_diff[:-1], slopes[:, 2:] / f_diff[1:]
    return np.maximum(0.0, np.minimum(down, up))


_FB: dict[int, np.ndarray] = {}


def features(audio: np.ndarray, n_mels: int = 80) -> tuple[np.ndarray, int]:
    """16 kHz mono float audio -> (features [F, 320] float32, number of valid frames). Mirrors
    GraniteSpeech5FeatureExtractor: torchaudio MelSpectrogram (center, reflect pad, periodic Hann 400 in a 512 FFT,
    power 2), log10 floored 8 dB below the clip maximum, /4 + 1, deltas (window 3, replicate edges), pairs stacked."""
    audio = np.asarray(audio, np.float32)
    mel_frames = len(audio) // HOP
    if mel_frames == 0:  # no frame: the log-mel maximum below would be taken over an empty array
        raise ValueError("audio is shorter than 10 ms")
    n_frames = 2 * -(-mel_frames // 2)
    need = (n_frames - 1) * HOP + 1
    if len(audio) < need:
        audio = np.pad(audio, (0, need - len(audio)))
    x = np.pad(audio, (N_FFT // 2, N_FFT // 2), mode="reflect")
    hann = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(WIN) / WIN)
    window = np.zeros(N_FFT, np.float32)
    window[(N_FFT - WIN) // 2:(N_FFT - WIN) // 2 + WIN] = hann
    count = 1 + (len(x) - N_FFT) // HOP
    frames = np.lib.stride_tricks.as_strided(x, (count, N_FFT), (x.strides[0] * HOP, x.strides[0]))
    spec = np.abs(np.fft.rfft(frames * window, axis=1)) ** 2              # [count, 257]
    if n_mels not in _FB:
        _FB[n_mels] = _mel_filterbank(n_mels).astype(np.float32)
    mel = (spec @ _FB[n_mels]).T[:, :n_frames]                            # [n_mels, F]
    logmel = np.log10(np.maximum(mel, 1e-10))
    logmel = np.maximum(logmel, logmel.max() - 8.0) / 4 + 1
    padded = np.pad(logmel, ((0, 0), (1, 1)), mode="edge")
    deltas = (padded[:, 2:] - padded[:, :-2]) / 2
    feats = np.concatenate([logmel, deltas], 0).T.reshape(-1, 4 * n_mels)
    return feats.astype(np.float32), -(-mel_frames // 2)


# ------------------------------------------------------------------------------------------------ NPU graphs
def _graph_tools():
    from onnx import helper, numpy_helper  # noqa: PLC0415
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

    def finish(out, name, ins, out_shape):
        for nd in nodes:
            nd.output[:] = ["y" if o == out else o for o in nd.output]
            nd.input[:] = ["y" if o == out else o for o in nd.input]
        used = {i for nd in nodes for i in nd.input}
        ins = list(dict(ins).items())  # each input once, first-seen order
        g = helper.make_graph(nodes, name, [helper.make_tensor_value_info(k, F16, s) for k, s in ins if k in used],
                              [helper.make_tensor_value_info("y", F16, out_shape)], [t for t in inits if t.name in used])
        m = helper.make_model(g, opset_imports=[helper.make_opsetid("", 20)])
        m.ir_version = 9
        return m.SerializeToString()

    return const, op, finish


def mask_names(T: int) -> tuple[str, str]:
    return f"m{T}", f"km{T}"


def build_chunk(w: GraniteWeights, a: int, b: int, T0: int) -> bytes:
    """Layers [a, b) for a bucket of T0 frames at 50 Hz. Input x: features [1, 320, 1, T0] when a == 0, otherwise the
    hidden states [1, D, 1, T0 / div(a)]. Masks per frame rate T: m<T> [1, 1, 1, T] (1 = real frame) and km<T>
    [1, H*T/128, 128, 128] (additive, -1e4 on padded keys of each block). Output y: [1, D, 1, T0 / div(b)]."""
    const, op, finish = _graph_tools()
    D, H, hd, B = w.D, w.H, w.hd, w.block
    half = w.inner

    def linear(x, W, bias=None, scale=1.0):
        ins = [x, const((W * scale)[:, :, None, None])] + ([const(bias * scale)] if bias is not None else [])
        return op("Conv", ins, kernel_shape=[1, 1])

    def norm(x, g, beta):
        r = op("Transpose", [x], perm=[0, 2, 3, 1])
        r = op("LayerNormalization", [r, const(g.reshape(1, 1, 1, D)), const(beta.reshape(1, 1, 1, D))], axis=-1, epsilon=1e-5)
        return op("Transpose", [r], perm=[0, 3, 1, 2])

    def silu(z):
        return op("Mul", [z, op("Sigmoid", [z])])

    def shape(z, s):
        return op("Reshape", [z, const(np.array(s, np.int64), np.int64)])

    def ffn(x, L, which):
        h = norm(x, L(f"norm_feed_forward{which}.weight"), L(f"norm_feed_forward{which}.bias"))
        h = silu(linear(h, L(f"feed_forward{which}.linear1.weight"), L(f"feed_forward{which}.linear1.bias")))
        return linear(h, L(f"feed_forward{which}.linear2.weight"), L(f"feed_forward{which}.linear2.bias"), 0.5)

    dist = np.clip(np.arange(B)[:, None] - np.arange(B)[None, :], -B, B) + w.maxpos
    ins = [("x", [1, 4 * w.n_mels if a == 0 else D, 1, T0 // w.div(a)])]
    x = "x"
    if a == 0:
        m0, _ = mask_names(T0)
        x = op("Mul", [linear(x, w.t("input_linear.weight"), w.t("input_linear.bias")), m0])
    for i in range(a, b):
        L = lambda name, i=i: w.lay(i, name)  # noqa: E731
        T = T0 // w.div(i)
        nb = T // B
        mT, kmT = mask_names(T)
        ins += [(mT, [1, 1, 1, T]), (kmT, [1, H * nb, B, B])]
        x = op("Add", [x, ffn(x, L, 1)])
        # --- block attention with Shaw relative positions
        hn = norm(x, L("norm_self_att.weight"), L("norm_self_att.bias"))
        blocks = lambda z, T=T, nb=nb: shape(op("Transpose", [shape(z, [1, H, hd, T])], perm=[0, 1, 3, 2]), [1, H * nb, B, hd])  # noqa: E731
        q = blocks(linear(hn, L("self_attn.q_proj.weight"), scale=hd ** -0.5))
        k = blocks(linear(hn, L("self_attn.k_proj.weight")))
        v = blocks(linear(hn, L("self_attn.v_proj.weight")))
        scores = op("MatMul", [q, op("Transpose", [k], perm=[0, 1, 3, 2])])
        Erel = L("self_attn.rel_pos_emb.weight")[dist].transpose(0, 2, 1)[None]          # [1, B(i), hd, B(j)]
        bias = op("Transpose", [op("MatMul", [op("Transpose", [q], perm=[0, 2, 1, 3]), const(Erel)])], perm=[0, 2, 1, 3])
        p = op("Softmax", [op("Add", [op("Add", [scores, bias]), kmT])], axis=-1)
        ctx = shape(op("Transpose", [shape(op("MatMul", [p, v]), [1, H, T, hd])], perm=[0, 1, 3, 2]), [1, H * hd, 1, T])
        x = op("Add", [x, linear(ctx, L("self_attn.o_proj.weight"), L("self_attn.o_proj.bias"))])
        # --- convolution module
        hn = norm(x, L("norm_conv.weight"), L("norm_conv.bias"))
        W1, b1 = L("conv.pointwise_lin1.weight"), L("conv.pointwise_lin1.bias")
        g = op("Mul", [linear(hn, W1[:half], b1[:half]), op("Sigmoid", [linear(hn, W1[half:], b1[half:])])])
        g = op("Mul", [g, mT])
        s = L("conv.norm.weight") / np.sqrt(L("conv.norm.running_var") + 1e-5)
        Wd = L("conv.depthwise_conv.weight")[:, :, None, :] * s[:, None, None, None]        # [C, 1, 1, K]
        bd = L("conv.norm.bias") - L("conv.norm.running_mean") * s
        stride = 2 if i in w.sub else 1
        c = op("Conv", [g, const(Wd), const(bd)], group=half, kernel_shape=[1, w.K], pads=[0, w.K // 2, 0, w.K // 2], strides=[1, stride])
        c = linear(silu(c), L("conv.pointwise_lin2.weight"), L("conv.pointwise_lin2.bias"))
        if i in w.sub:
            x = op("Add", [op("AveragePool", [x], kernel_shape=[1, 2], strides=[1, 2]), c])
        else:
            x = op("Add", [x, c])
        x = op("Add", [x, ffn(x, L, 2)])
        x = norm(x, L("norm_out.weight"), L("norm_out.bias"))
    return finish(x, f"granite_L{a}_{b}_T{T0}", ins, [1, D, 1, T0 // w.div(b)])


def build_head(w: GraniteWeights, T: int) -> bytes:
    """Encoder states [1, D, 1, T] -> CTC logits [1, V, 1, T] (encoder.out; the CTC head is tied to it)."""
    const, op, finish = _graph_tools()
    y = op("Conv", ["x", const(w.t("out.weight")[:, :, None, None]), const(w.t("out.bias"))], kernel_shape=[1, 1])
    return finish(y, f"granite_head_T{T}", [("x", [1, w.D, 1, T])], [1, w.V, 1, T])


def build_mid(w: GraniteWeights, T: int, groups: int = 4) -> bytes:
    """Self-conditioning: x + out_mid(softmax(logits)); the softmax arrives from the CPU as `groups` slices p0..p3."""
    const, op, finish = _graph_tools()
    Wm, bm = w.t("out_mid.weight"), w.t("out_mid.bias")
    G = w.V // groups
    parts = [op("Conv", [f"p{g}", const(Wm[:, g * G:(g + 1) * G, None, None])], kernel_shape=[1, 1]) for g in range(groups)]
    acc = parts[0]
    for p in parts[1:]:
        acc = op("Add", [acc, p])
    y = op("Add", ["x", op("Add", [acc, const(bm.reshape(1, w.D, 1, 1))])])
    ins = [("x", [1, w.D, 1, T])] + [(f"p{g}", [1, G, 1, T]) for g in range(groups)]
    return finish(y, f"granite_mid_T{T}", ins, [1, w.D, 1, T])


# ------------------------------------------------------------------------------------------------ runtime
class _Bucket:
    """The loadables of one length bucket, wired so data stays on the device except for the vocabulary softmax."""

    def __init__(self, dev, w: GraniteWeights, T0: int, blobs: dict) -> None:
        from .dla import DlaModule  # noqa: PLC0415
        dev.cuda.bind()
        self.dev, self.T0, self.T = dev, T0, T0 // w.div(w.L)
        self.stream = dev.cuda.stream()
        self.owners: dict = {}      # input name -> (module that allocated it, tensor); later modules share it
        self.first: list = []
        self.second: list = []

        def chain(blob_list: list, prev, out_list: list):
            for blob in blob_list:
                share = {k: t for k, (_, t) in self.owners.items()}
                if prev is not None:
                    share["x"] = prev
                m = DlaModule(dev, blob, share, self.stream)
                for t in m.inputs:
                    if t.name not in share:
                        self.owners[t.name] = (m, t)
                out_list.append(m)
                prev = m.outputs[0]
            return prev

        h_mid = chain(blobs["first"], None, self.first)
        self.head_a = DlaModule(dev, blobs["head"], {"x": h_mid}, self.stream)
        self.mid = DlaModule(dev, blobs["mid"], {"x": h_mid}, self.stream)
        h_end = chain(blobs["second"], self.mid.outputs[0], self.second)
        self.head_b = DlaModule(dev, blobs["head"], {"x": h_end}, self.stream)

    def write(self, name: str, a: np.ndarray) -> None:
        m, t = self.owners[name]
        m.write(name, a)

    def run_first(self) -> np.ndarray:
        for m in self.first + [self.head_a]:
            m.submit()
        self.dev.cuda.sync(self.stream)
        return self.head_a.read(0)

    def run_second(self, probs: list[np.ndarray]) -> np.ndarray:
        for g, p in enumerate(probs):
            self.mid.write(f"p{g}", p)
        for m in [self.mid] + self.second + [self.head_b]:
            m.submit()
        self.dev.cuda.sync(self.stream)
        return self.head_b.read(0)

    def close(self) -> None:
        self.dev.cuda.sync(self.stream)
        for m in reversed(self.first + [self.head_a, self.mid] + self.second + [self.head_b]):
            m.close()
        self.dev.cuda.destroy_stream(self.stream)  # created in __init__; the modules only borrowed it


def ctc_collapse(ids: np.ndarray, blank: int) -> list[int]:
    out, prev = [], -1
    for t in ids.tolist():
        if t != prev and t != blank:
            out.append(t)
        prev = t
    return out


class GraniteSpeechNPU:
    """Speech-to-text: features (CPU) -> encoder + CTC head (NPU, bucketed) -> greedy CTC decode (CPU)."""

    NAME = "granite-speech-5.0-470m-turboctc"

    def __init__(self, model_dir: str | Path, dev, buckets=(512, 1024, 1536), log=print, preload=False) -> None:
        from tokenizers import Tokenizer  # noqa: PLC0415
        self.w = GraniteWeights(model_dir)
        self.dev, self.log = dev, log
        self.buckets = tuple(sorted(buckets))
        self.tok = Tokenizer.from_file(str(Path(model_dir) / "tokenizer.json"))
        import threading  # noqa: PLC0415
        self.loaded: dict[int, _Bucket] = {}
        self.last_used: dict[int, float] = {}
        self.pins: dict[int, int] = {}
        self._mu = threading.Lock()
        self.max_seconds = self.buckets[-1] * 2 * HOP / SR
        if preload:
            for T0 in self.buckets:
                self.bucket(T0)

    def blobs(self, T0: int) -> dict:
        """Loadables of one bucket: compiled (and cached) with the build tools, read from the cache without them."""
        from .build import CACHE, load_or_compile  # noqa: PLC0415
        w, tag = self.w, f"{self.NAME}_T{T0}"
        out = {}
        for half, (lo, hi) in (("first", (0, w.mid)), ("second", (w.mid, w.L))):
            sizes = [s for s in (8, 4, 2) if all((CACHE / f"{tag}_L{a}-{a + s}.dla").exists() for a in range(lo, hi, s))] or [8, 4, 2]
            for size in sizes:
                try:
                    out[half] = [load_or_compile(f"{tag}_L{a}-{a + size}", lambda a=a, size=size: build_chunk(w, a, a + size, T0), self.log)
                                 for a in range(lo, hi, size)]
                    break
                except Exception as e:  # noqa: BLE001
                    self.log(f"  {size} layers per loadable failed for {tag} ({str(e)[:120]}); trying smaller")
            else:
                raise RuntimeError(f"could not compile {tag} {half}")
        T = T0 // w.div(w.L)
        out["head"] = load_or_compile(f"{self.NAME}_head_T{T}", lambda: build_head(w, T), self.log)
        out["mid"] = load_or_compile(f"{self.NAME}_mid_T{T}", lambda: build_mid(w, T), self.log)
        return out

    def bucket(self, T0: int) -> _Bucket:
        """Compiles/loads outside _mu: /health reads loaded_keys() under _mu and must not wait the seconds to minutes
        a bucket takes. Callers hold the NPU lock, so no other thread loads or frees a bucket meanwhile."""
        import time  # noqa: PLC0415
        with self._mu:
            bk = self.loaded.get(T0)
            if bk is not None:
                self.last_used[T0] = time.monotonic()
                return bk
        bk = _Bucket(self.dev, self.w, T0, self.blobs(T0))
        with self._mu:
            self.loaded[T0] = bk
            self.last_used[T0] = time.monotonic()
        return bk

    def pin(self, T0: int) -> None:
        with self._mu:
            self.pins[T0] = self.pins.get(T0, 0) + 1

    def unpin(self, T0: int) -> None:
        import time  # noqa: PLC0415
        with self._mu:
            left = self.pins.get(T0, 0) - 1
            if left <= 0:
                self.pins.pop(T0, None)
            else:
                self.pins[T0] = left
            self.last_used[T0] = time.monotonic()

    def loaded_keys(self) -> list[int]:
        with self._mu:
            return sorted(self.loaded)

    def close(self) -> None:
        """Frees every loaded bucket that no request has pinned. Buckets reload on the next transcription. The caller
        holds the NPU lock, so no chain is running on the device."""
        import time  # noqa: PLC0415
        with self._mu:
            for T0 in sorted(self.loaded):
                if self.pins.get(T0, 0) > 0:
                    continue
                self.dev.cuda.bind()
                self.loaded.pop(T0).close()
                self.last_used[T0] = time.monotonic()

    def unload_idle(self, max_idle_s: float, keep_smallest: bool = True) -> list[int]:
        """Frees buckets unused for max_idle_s. A pinned bucket stays until the request checks it back in."""
        import time  # noqa: PLC0415
        with self._mu:
            freed = []
            loaded = sorted(self.loaded)
            for T0 in loaded[1:] if keep_smallest else loaded:
                if self.pins.get(T0, 0) > 0:
                    continue
                if time.monotonic() - self.last_used.get(T0, 0) > max_idle_s:
                    self.dev.cuda.bind()
                    self.loaded.pop(T0).close()
                    freed.append(T0)
            return freed

    def masks(self, n0: int, T0: int) -> dict:
        w, B, H = self.w, self.w.block, self.w.H
        out, n = {}, n0
        for d in sorted({w.div(i) for i in range(w.L)}):
            T = T0 // d
            mT, kmT = mask_names(T)
            fm = (np.arange(T) < n).astype(np.float16).reshape(1, 1, 1, T)
            pad = (np.arange(T) >= n).reshape(T // B, 1, B)            # padded key frames of each block
            km = np.broadcast_to(np.where(pad, MASK_NEG, 0.0), (H, T // B, B, B)).astype(np.float16)
            out[mT], out[kmT] = fm, km.reshape(1, H * (T // B), B, B)  # head-major: index h * nb + block
            n = n // 2                                                 # a half-rate frame is real iff both are
        return out

    def logits(self, feats: np.ndarray, n0: int) -> np.ndarray:
        """features [F, 320] -> CTC logits [n12, V] (float32) for the real frames."""
        T0 = next((b for b in self.buckets if b >= len(feats)), None)
        if T0 is None:
            raise ValueError(f"audio longer than {self.max_seconds:.1f} s; split it first")
        bk = self.bucket(T0)
        self.pin(T0)
        try:
            self.dev.cuda.bind()
            x = np.zeros((T0, feats.shape[1]), np.float32)
            x[:len(feats)] = feats
            bk.write("x", x.T.reshape(1, -1, 1, T0))
            for name, m in self.masks(n0, T0).items():
                if name in bk.owners:
                    bk.write(name, m)
            mid = bk.run_first().astype(np.float32).reshape(self.w.V, bk.T)
            mid = np.exp(mid - mid.max(0, keepdims=True))
            mid /= mid.sum(0, keepdims=True)
            G = self.w.V // 4
            y = bk.run_second([mid[g * G:(g + 1) * G].reshape(1, G, 1, bk.T) for g in range(4)])
            n12 = n0 // 2 // 2
            return y.astype(np.float32).reshape(self.w.V, bk.T)[:, :n12].T
        finally:
            self.unpin(T0)

    def transcribe_segment(self, audio: np.ndarray) -> str:
        feats, n0 = features(audio, self.w.n_mels)
        ids = ctc_collapse(self.logits(feats, n0).argmax(-1), self.w.blank)
        return self.tok.decode(ids, skip_special_tokens=True).strip()

    def transcribe(self, audio: np.ndarray) -> str:
        return " ".join(t for t in (self.transcribe_segment(s) for s in split_audio(audio, self.max_seconds - 0.3)) if t)


def split_audio(audio: np.ndarray, max_s: float, min_s: float = 5.0) -> list[np.ndarray]:
    """Cuts long audio at the quietest 100 ms window between min_s and max_s from each segment start."""
    out, start, n = [], 0, len(audio)
    maxn, minn, win = int(max_s * SR), int(min_s * SR), SR // 10
    while n - start > maxn:
        seg = audio[start + minn:start + maxn]
        e = np.convolve(seg.astype(np.float32) ** 2, np.ones(win, np.float32), mode="valid")
        cut = start + minn + int(e.argmin()) + win // 2
        out.append(audio[start:cut])
        start = cut
    out.append(audio[start:])
    return out
