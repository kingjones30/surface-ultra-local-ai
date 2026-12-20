"""Supertone Supertonic-3 text-to-speech (OpenRAIL-M; 31 languages, 10 voices, 44.1 kHz) with the heavy networks on
the NPU.

Pipeline (all non-autoregressive): text -> characters -> duration predictor (how long the utterance is) -> text
encoder -> flow-matching vector estimator, run `steps` times on a noise latent -> vocoder -> waveform.

Split of work:
  CPU   text normalisation and character ids (the supertonic SDK's UnicodeProcessor), duration predictor and text
        encoder (ONNX Runtime; 1M and 9M parameters, run once per utterance), noise, the per-utterance keys/values of
        the vector estimator, the guidance mix and Euler update (see supertonic_ve.py)
  NPU   the vector estimator's latent path (64M parameters, both guidance branches, every step) and the vocoder
        (25M parameters at 86 frames/s). Inputs longer than the largest bucket fall back to ONNX Runtime.

The vocoder on the DLA: latent -> 24 x (6 L) frames (CPU reshape, de-normalise), then a causal ConvNeXt stack:
embedding conv k7, 10 blocks (depthwise k7 with dilation 1/2/4, LayerNorm, 512->2048->512 with GELU, layer scale),
BatchNorm, head conv k3 512->2048, PReLU, 1x1 conv to 512 samples per frame. The original pads every causal conv on
the left with copies of its first frame; here the CPU prepends R >= receptive field (116 frames) copies of the first
input frame instead and the DLA graph left-pads with zeros: every real frame then sees exactly the same inputs, so
the output matches the original (the prepended frames are dropped).
"""
from __future__ import annotations

import json
import time
from pathlib import Path

import numpy as np

F16 = 10
PREPEND = 128   # >= vocoder receptive field (6 + 6*(1+2+4+1+2+4+1+1+1+1) + 2 = 116 frames)


class SupertonicAssets:
    def __init__(self, model_dir: str | Path) -> None:
        self.dir = Path(model_dir)
        self.onnx_dir = self.dir / "onnx"
        self.cfg = json.loads((self.onnx_dir / "tts.json").read_text())
        self.sr = self.cfg["ae"]["sample_rate"]
        self.base_chunk = self.cfg["ae"]["base_chunk_size"]
        self.ccf = self.cfg["ttl"]["chunk_compress_factor"]
        self.ldim = self.cfg["ttl"]["latent_dim"]
        self.dilations = self.cfg["ae"]["decoder"]["dilation_lst"]

    def voices(self) -> list[str]:
        return sorted(p.stem for p in (self.dir / "voice_styles").glob("*.json"))

    def voice(self, name: str) -> tuple[np.ndarray, np.ndarray]:
        # The file is picked from the shipped voice_styles list, never built from the name, so a name such as
        # "../x" cannot reach another file.
        path = next((p for p in (self.dir / "voice_styles").glob("*.json") if p.stem == name), None)
        if path is None:
            raise ValueError(f"unknown voice {name!r}")
        j = json.loads(path.read_text())
        arr = lambda d: np.array(d["data"], np.float32).reshape(*d["dims"])  # noqa: E731
        return arr(j["style_ttl"]), arr(j["style_dp"])


class VocoderWeights:
    """Pulls the vocoder's parameters out of vocoder.onnx by node name."""

    def __init__(self, assets: SupertonicAssets) -> None:
        import onnx  # noqa: PLC0415
        from onnx import numpy_helper  # noqa: PLC0415
        m = onnx.load(str(assets.onnx_dir / "vocoder.onnx"))
        init = {t.name: numpy_helper.to_array(t).astype(np.float32) for t in m.graph.initializer}
        const = {}
        for n in m.graph.node:
            if n.op_type == "Constant":
                const[n.output[0]] = numpy_helper.to_array(n.attribute[0].t).astype(np.float32)
        self.nodes = {n.name: n for n in m.graph.node}
        self.val = lambda name: init.get(name, const.get(name))  # noqa: E731
        self.scale = float(self.val(self._node("Div", "/Div").input[1]).ravel()[0])  # latent normaliser (0.25)
        self.std = init["tts.ae.latent_std"].reshape(-1)
        self.mean = init["tts.ae.latent_mean"].reshape(-1)
        self.embed = self._conv("/decoder/embed/net/Conv")
        self.blocks = []
        for i in range(len(assets.dilations)):
            p = f"/decoder/convnext.{i}"
            dw = self._conv(f"{p}/dwconv/net/Conv")
            ln = self.nodes[f"{p}/norm/norm/LayerNormalization"]
            eps = next(a.f for a in ln.attribute if a.name == "epsilon")
            self.blocks.append(dict(dw=dw, ln=(self.val(ln.input[1]), self.val(ln.input[2]), eps),
                                    pw1=self._conv(f"{p}/pwconv1/Conv"), pw2=self._conv(f"{p}/pwconv2/Conv"),
                                    gamma=init[f"tts.ae.decoder.convnext.{i}.gamma"].reshape(-1)))
        bn = self.nodes["/decoder/final_norm/BatchNormalization"]
        g, b, mu, var = (self.val(x) for x in bn.input[1:5])
        eps = next(a.f for a in bn.attribute if a.name == "epsilon")
        self.bn_scale = g / np.sqrt(var + eps)
        self.bn_shift = b - mu * self.bn_scale
        self.head1 = self._conv("/decoder/head/layer1/net/Conv")
        self.prelu = float(self.val(self.nodes["/decoder/head/act/PRelu"].input[1]).ravel()[0])
        self.head2 = self._conv("/decoder/head/layer2/Conv")

    def _node(self, op, name):
        return self.nodes[name]

    def _conv(self, name):
        n = self.nodes[name]
        attrs = {a.name: a for a in n.attribute}
        W = self.val(n.input[1])
        b = self.val(n.input[2]) if len(n.input) > 2 else np.zeros(W.shape[0], np.float32)
        dil = list(attrs["dilations"].ints)[0] if "dilations" in attrs else 1
        group = attrs["group"].i if "group" in attrs else 1
        return dict(W=W, b=b, dil=dil, group=group)


def latent_to_frames(vw: VocoderWeights, latent: np.ndarray) -> np.ndarray:
    """[144, L] latent -> de-normalised [24, 6 L] frames (CPU part of the vocoder)."""
    C, L = latent.shape
    x = (latent / vw.scale).reshape(24, C // 24, L).transpose(0, 2, 1).reshape(24, -1)
    return x * vw.std[:, None] + vw.mean[:, None]


def build_vocoder(vw: VocoderWeights, T: int) -> bytes:
    """DLA graph: x [1, 24, 1, T] (first PREPEND frames are copies of frame 0) -> y [1, 512, 1, T] samples per frame."""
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

    def causal_conv(x, c, C_in, W=None, b=None):
        W = c["W"] if W is None else W
        b = c["b"] if b is None else b
        k, d = W.shape[-1], c["dil"]
        pad = (k - 1) * d
        xp = op("Concat", [const(np.zeros((1, C_in, 1, pad))), x], axis=3) if pad else x   # zeros on the left
        return op("Conv", [xp, const(W[:, :, None, :]), const(b)], kernel_shape=[1, k], dilations=[1, d], group=c["group"])

    def norm(x, g, beta, eps, C):
        r = op("Transpose", [x], perm=[0, 2, 3, 1])
        r = op("LayerNormalization", [r, const(g.reshape(1, 1, 1, C)), const(beta.reshape(1, 1, 1, C))], axis=-1, epsilon=eps)
        return op("Transpose", [r], perm=[0, 3, 1, 2])

    h = causal_conv("x", vw.embed, 24)
    for blk in vw.blocks:
        c = causal_conv(h, blk["dw"], 512)
        c = norm(c, *blk["ln"], 512)
        c = op("Gelu", [op("Conv", [c, const(blk["pw1"]["W"][:, :, :, None]), const(blk["pw1"]["b"])], kernel_shape=[1, 1])])
        W2 = blk["pw2"]["W"] * blk["gamma"][:, None, None]                        # layer scale folded in
        c = op("Conv", [c, const(W2[:, :, :, None]), const(blk["pw2"]["b"] * blk["gamma"])], kernel_shape=[1, 1])
        h = op("Add", [h, c])
    # final BatchNorm folded into the head conv (its zero padding only touches prepended frames)
    W1 = vw.head1["W"] * vw.bn_scale[None, :, None]
    b1 = vw.head1["b"] + (vw.head1["W"] * vw.bn_shift[None, :, None]).sum((1, 2))
    h = causal_conv(h, vw.head1, 512, W=W1, b=b1)
    h = op("LeakyRelu", [h], alpha=vw.prelu)
    y = op("Conv", [h, const(vw.head2["W"][:, :, :, None])], kernel_shape=[1, 1])
    for nd in nodes:
        nd.output[:] = ["y" if o == y else o for o in nd.output]
    g = helper.make_graph(nodes, f"supertonic_vocoder_T{T}", [helper.make_tensor_value_info("x", F16, [1, 24, 1, T])],
                          [helper.make_tensor_value_info("y", F16, [1, 512, 1, T])], inits)
    m = helper.make_model(g, opset_imports=[helper.make_opsetid("", 20)])
    m.ir_version = 9
    return m.SerializeToString()


class VocoderNPU:
    def __init__(self, assets: SupertonicAssets, dev, buckets=(64, 128, 192, 320), log=print, lock=None) -> None:
        import contextlib  # noqa: PLC0415
        self.a, self.dev, self.log = assets, dev, log
        self.lock = lock or contextlib.nullcontext()   # the NPU lock when other models share the device
        self._vw = None
        self.buckets = tuple(sorted(buckets))           # latent lengths L; frames T = 6 L + PREPEND
        self.mods = {}

    @property
    def vw(self) -> VocoderWeights:   # needs the onnx package; only loaded when used
        if self._vw is None:
            self._vw = VocoderWeights(self.a)
        return self._vw

    def module(self, L: int):
        from .build import load_or_compile  # noqa: PLC0415
        from .dla import DlaModule  # noqa: PLC0415
        if L not in self.mods:
            T = self.a.ccf * L + PREPEND
            blob = load_or_compile(f"supertonic3_vocoder_T{T}", lambda: build_vocoder(self.vw, T), self.log)
            self.dev.cuda.bind()
            self.mods[L] = DlaModule(self.dev, blob)
        return self.mods[L]

    def pick(self, L: int) -> int | None:
        """The bucket for a latent of length L, or None when it is longer than the largest (ONNX Runtime runs it)."""
        return next((b for b in self.buckets if b >= L), None)

    def __call__(self, latent: np.ndarray) -> np.ndarray:
        """latent [144, L] -> waveform [6 L * 512] float32."""
        L = latent.shape[1]
        Lb = self.pick(L)
        if Lb is None:
            raise ValueError(f"latent length {L} > {self.buckets[-1]}")
        frames = latent_to_frames(self.vw, latent)                         # [24, 6 L]
        T = self.a.ccf * Lb + PREPEND
        x = np.zeros((24, T), np.float32)
        x[:, :PREPEND] = frames[:, :1]
        x[:, PREPEND:PREPEND + frames.shape[1]] = frames
        from .dla import keep_awake  # noqa: PLC0415
        with self.lock, keep_awake():
            m = self.module(Lb)
            self.dev.cuda.bind()
            m.write("x", x.reshape(1, 24, 1, T))
            m.run()
            y = m.read(0)
        y = y.astype(np.float32).reshape(512, T)[:, PREPEND:PREPEND + frames.shape[1]]
        return y.T.reshape(-1)

    def close(self) -> None:
        """Frees the vocoder modules. The caller holds the NPU lock (self.lock, which __call__ runs under), so no
        module is running; taking it here as well would deadlock."""
        if self.mods:
            self.dev.cuda.bind()
        while self.mods:
            self.mods.popitem()[1].close()


class SupertonicTTS:
    """Text -> 44.1 kHz waveform. vocoder="npu" runs the vocoder on the NPU (needs `dev`), "cpu" uses ONNX Runtime."""

    def __init__(self, model_dir: str | Path, dev=None, vocoder: str = "npu", threads: int = 8, log=print, lock=None) -> None:
        import onnxruntime as ort  # noqa: PLC0415
        from supertonic.core import UnicodeProcessor  # noqa: PLC0415
        import threading  # noqa: PLC0415
        self.a = SupertonicAssets(model_dir)
        so = ort.SessionOptions()
        so.intra_op_num_threads = threads
        sess = lambda f: ort.InferenceSession(str(self.a.onnx_dir / f), so, providers=["CPUExecutionProvider"])  # noqa: E731
        self._sess, self._voc_mu = sess, threading.Lock()
        self.dp, self.te, self.ve = sess("duration_predictor.onnx"), sess("text_encoder.onnx"), sess("vector_estimator.onnx")
        self.voc_cpu = sess("vocoder.onnx") if vocoder == "cpu" else None
        self.voc_npu = VocoderNPU(self.a, dev, log=log, lock=lock) if vocoder == "npu" else None
        self.ve_npu = None
        if vocoder == "npu":  # the vector estimator follows the vocoder onto the NPU
            from .supertonic_ve import VectorEstimatorNPU, VEWeights  # noqa: PLC0415
            self.ve_npu = VectorEstimatorNPU(VEWeights(self.a.onnx_dir / "vector_estimator.onnx"), dev, log=log, lock=lock)
        self.text = UnicodeProcessor(str(self.a.onnx_dir / "unicode_indexer.json"))
        self._styles = {}
        self.timings = {}

    def style(self, voice: str):
        if voice not in self._styles:
            self._styles[voice] = self.a.voice(voice)
        return self._styles[voice]

    def latent(self, text: str, voice: str, lang: str, steps: int, speed: float, seed: int | None):
        ttl, dp = self.style(voice)
        ids, tmask = self.text([text], lang)
        dur = self.dp.run(None, {"text_ids": ids, "style_dp": dp, "text_mask": tmask})[0] / speed
        temb = self.te.run(None, {"text_ids": ids, "style_ttl": ttl, "text_mask": tmask})[0]
        chunk = self.a.base_chunk * self.a.ccf
        wav_len = int(dur[0] * self.a.sr)
        L = (wav_len + chunk - 1) // chunk
        rng = np.random.default_rng(seed)
        xt = rng.standard_normal((1, self.a.ldim * self.a.ccf, L)).astype(np.float32)
        n_text = ids.shape[1]
        bucket = self.ve_npu.pick(L, n_text) if self.ve_npu is not None else None
        if bucket is not None:   # NPU: both guidance branches per step, padded to a bucket (masked like a batch)
            from .supertonic_ve import BranchContext, time_biases  # noqa: PLC0415
            T, Tt = bucket
            w = self.ve_npu.w
            ctxs = [BranchContext(w, temb[0], n_text, ttl, L, T, Tt, cond=c) for c in (True, False)]
            x = np.zeros((xt.shape[1], T), np.float32)
            x[:, :L] = xt[0]
            for s in range(steps):
                x = self.ve_npu.step(x, ctxs, time_biases(w, s, steps), steps)
            self.timings["ve"] = f"npu T={T}"
            return x[:, :L], wav_len
        lmask = np.ones((1, 1, L), np.float32)
        total = np.array([steps], np.float32)
        for s in range(steps):
            xt = self.ve.run(None, {"noisy_latent": xt, "text_emb": temb, "style_ttl": ttl, "text_mask": tmask,
                                    "latent_mask": lmask, "current_step": np.array([s], np.float32), "total_step": total})[0]
        self.timings["ve"] = "cpu"
        return xt[0], wav_len

    def synthesize_chunk(self, text: str, voice: str = "M1", lang: str = "en", steps: int = 8, speed: float = 1.05,
                         seed: int | None = None) -> np.ndarray:
        t0 = time.perf_counter()
        lat, wav_len = self.latent(text, voice, lang, steps, speed, seed)
        t1 = time.perf_counter()
        wav = self.vocode(lat)
        t2 = time.perf_counter()
        self.timings.update({"latent_s": round(t1 - t0, 3), "vocoder_s": round(t2 - t1, 3)})
        return wav[:wav_len]

    def vocode(self, lat: np.ndarray) -> np.ndarray:
        """latent [144, L] -> waveform. The NPU vocoder when L fits its largest bucket, otherwise ONNX Runtime: a long
        chunk (L > 320, about 22 s) used to end in a ValueError and an HTTP 500."""
        if self.voc_npu is not None and self.voc_npu.pick(lat.shape[1]) is not None:
            return self.voc_npu(lat)
        return self.vocoder_cpu().run(None, {"latent": lat[None]})[0][0]

    def vocoder_cpu(self):
        """The ONNX Runtime vocoder, created on first use when the NPU vocoder is the default (most requests never
        need it)."""
        with self._voc_mu:
            if self.voc_cpu is None:
                self.voc_cpu = self._sess("vocoder.onnx")
            return self.voc_cpu

    def close(self) -> None:
        """Frees the NPU vector-estimator and vocoder modules. They reload on the next request. Call it with the NPU
        lock held."""
        if self.ve_npu is not None:
            self.ve_npu.close()
        if self.voc_npu is not None:
            self.voc_npu.close()

    def synthesize(self, text: str, voice: str = "M1", lang: str = "en", steps: int = 8, speed: float = 1.05,
                   silence: float = 0.3, max_chunk: int | None = None, seed: int | None = None) -> np.ndarray:
        from supertonic.utils import chunk_text  # noqa: PLC0415
        chunks = chunk_text(text, max_chunk or (120 if lang == "ko" else 300))
        gap = np.zeros(int(silence * self.a.sr), np.float32)
        out = []
        for i, c in enumerate(chunks):
            out.append(self.synthesize_chunk(c, voice, lang, steps, speed, seed))
            if i < len(chunks) - 1:
                out.append(gap)
        return np.concatenate(out)
