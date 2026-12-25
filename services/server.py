"""Local AI services: embeddings, re-ranking, speech-to-text and text-to-speech.

Embeddings and re-ranking run on the RTX Spark N1X's NPU (an NVIDIA DLA) in FP16 through the npu runtime in this
repo (cuDLA + precompiled TensorRT DLA loadables; see docs/npu.md). Models (pick with "model"; defaults first):
  embeddings  nemotron-3-embed-1b (default, 2048-dim, "dimensions" can shorten it; NPU only, inputs cut at 512 tokens)
              qwen3-embedding-0.6b (1024-dim; NPU, CPU INT8 fallback for long inputs or a missing NPU)
  re-ranking  bge-reranker-v2-m3 (default; NPU, CPU INT8 fallback) | llama-nemotron-rerank-1b-v2 (NPU only, best quality)
The default embedder never silently falls back to a different model: without the NPU it returns 503.
  speech-to-text  granite-speech-5.0-470m-turboctc (default with the NPU: IBM, CTC, whole network on the NPU;
                  en fr de es pt it ja) | parakeet-tdt-0.6b-v3 (CPU INT8; 25 European languages; default without NPU)
  text-to-speech  supertonic-3 (default: Supertone, 31 languages, voices M1-M5/F1-F5 and OpenAI's alloy ... verse
                  mapped onto them, 44.1 kHz; flow-matching vector estimator + vocoder on the NPU) | kokoro-82m
                  (CPU INT8, 24 kHz; also used when a request names a Kokoro voice such as af_heart without a model)
Set AI_SERVICES_NPU=0 to use the CPU for everything.

OpenAI-style endpoints (default http://127.0.0.1:9940):
  GET  /health, /v1/models, /v1/audio/voices[?model=]
  POST /v1/embeddings            {"input": str | [str], "input_type": "document" | "query", "instruction": str?}
  POST /v1/rerank                {"query": str, "documents": [str], "top_n": int?, "return_documents": bool?}
  POST /v1/audio/transcriptions  multipart: file=<audio>, model=?, response_format=json|text
  POST /v1/audio/speech          {"input": str, "model": ?, "voice": "af_heart", "speed": 1.0, "lang": ?,
                                  "response_format": "wav"}
  POST /admin/unload-idle        {"idle_seconds": 0} frees loaded models idle that long (0 = all that no request
                                  is using); they reload on their next request. The model router sends it before a
                                  load that needs the shared GPU/NPU memory. AI_SERVICES_IDLE_UNLOAD_SECONDS does the
                                  same on a timer while the server runs; it is off by default (0), because a reload
                                  can take minutes.
"""
import contextlib
import io
import os
import re
import sys
import threading
import time

_SERVICES_DIR = os.path.dirname(os.path.abspath(__file__))
if _SERVICES_DIR not in sys.path:
    sys.path.insert(0, _SERVICES_DIR)
from audio_check import MIN_SAMPLES_16K, audio_length_problem, audio_problem, speech_problem
from http_guard import (
    MAX_AUDIO_BYTES,
    MAX_INSTRUCTION_CHARS,
    MAX_TEXT_CHARS,
    MAX_TEXTS,
    SecurityMiddleware,
    safe_detail,
    texts_problem,
)

import numpy as np
import onnxruntime as ort
import soundfile as sf
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse, Response
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel
from tokenizers import Tokenizer

# Data folder (weights, compiled NPU loadables, CPU ONNX models, logs): SURFACE_ULTRA_SERVICESDIR from
# config/settings.json via Start-AI-Services.ps1, default %USERPROFILE%\models\surface-ultra\services.
# AI_SERVICES_ROOT is still honoured as an alias. The npu package lives at the repo root, one level up.
ROOT = os.path.expandvars(os.environ.get("SURFACE_ULTRA_SERVICESDIR") or os.environ.get("AI_SERVICES_ROOT")
                          or os.path.join(os.path.expanduser("~"), "models", "surface-ultra", "services"))
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
THREADS = int(os.environ.get("AI_SERVICES_THREADS", "8"))
EMBED_DIR = os.path.join(ROOT, "cpu", "qwen3-embedding-0.6b")
RERANK_DIR = os.path.join(ROOT, "cpu", "bge-reranker-v2-m3")
ASR_DIR = os.path.join(ROOT, "cpu", "parakeet-tdt-0.6b-v3")
TTS_DIR = os.path.join(ROOT, "cpu", "kokoro")
DEFAULT_QUERY_INSTRUCTION = "Given a web search query, retrieve relevant passages that answer the query"
NPU_ENABLED = os.environ.get("AI_SERVICES_NPU", "1") == "1"
NPU_ERROR = None


def opt_out_of_power_throttling() -> bool:
    """Windows throttles background processes without a window (EcoQoS: efficiency cores, low clocks), which made CPU
    inference here several times slower than in a foreground script. Opt this process out (its own setting only)."""
    if os.name != "nt":
        return False
    import ctypes  # noqa: PLC0415
    from ctypes import wintypes  # noqa: PLC0415

    class PowerThrottling(ctypes.Structure):
        _fields_ = [("Version", wintypes.ULONG), ("ControlMask", wintypes.ULONG), ("StateMask", wintypes.ULONG)]

    k = ctypes.windll.kernel32
    k.GetCurrentProcess.restype = wintypes.HANDLE
    state = PowerThrottling(1, 0x1, 0)  # PROCESS_POWER_THROTTLING_EXECUTION_SPEED controlled, and off
    return bool(k.SetProcessInformation(wintypes.HANDLE(k.GetCurrentProcess()), 4, ctypes.byref(state), ctypes.sizeof(state)))


def make_session(path: str) -> ort.InferenceSession:
    so = ort.SessionOptions()
    so.intra_op_num_threads = THREADS
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(path, so, providers=["CPUExecutionProvider"])


class Lazy:
    """Loads a model on first use (thread-safe) and records how long loading took. Requests take the model with
    use(), which counts them: unload() leaves a model alone while a request is using it. close_lock, when given,
    returns the lock the model's close() must run under (the NPU lock for models with NPU modules)."""

    def __init__(self, loader, close_lock=None):
        self._loader, self._lock, self._obj, self.load_seconds = loader, threading.Lock(), None, None
        self._close_lock = close_lock or contextlib.nullcontext
        self._users = 0
        self.last_used = time.monotonic()

    def _load_locked(self):
        obj = self._obj
        if obj is None:
            t = time.perf_counter()
            obj = self._obj = self._loader()
            self.load_seconds = round(time.perf_counter() - t, 2)
        return obj

    def get(self):
        obj = self._obj  # one read: a concurrent unload() must not turn the answer into None
        if obj is None:
            with self._lock:
                obj = self._load_locked()
        self.last_used = time.monotonic()
        return obj

    @contextlib.contextmanager
    def use(self):
        """The model for the length of a request. unload() does not close it until the block ends."""
        with self._lock:
            obj = self._load_locked()
            self._users += 1
        try:
            yield obj
        finally:
            with self._lock:
                self._users -= 1
                self.last_used = time.monotonic()

    @property
    def loaded(self):
        return self._obj is not None

    def unload(self) -> bool:
        """Frees the loaded model unless a request is using it. The next use loads it again. True when something
        was freed."""
        with self._lock:
            obj = self._obj
            if obj is None or self._users:
                return False
            self._obj = None
        close = getattr(obj, "close", None)
        if callable(close):
            try:
                with self._close_lock():
                    close()
            except Exception:  # noqa: BLE001 - freeing the reference below is the part that matters
                pass
        return True

    def unload_idle(self, idle_seconds: float) -> bool:
        """Unloads when no request is using the model and it has not been used for idle_seconds."""
        if self._obj is None or self._users or time.monotonic() - self.last_used < idle_seconds:
            return False
        return self.unload()


class ModelNotDownloaded(Exception):
    """A model's files are not in the services folder. The HTTP answer is a 503 that names the model and how to get
    it (never a path), and nothing is downloaded while a request waits."""

    def __init__(self, model: str, how: str) -> None:
        super().__init__(f"{model} is not downloaded; {how}")


GET_CPU_MODELS = "run services\\download_models.py to get the CPU models"


def _need(model: str, folder: str, files: tuple[str, ...], how: str = GET_CPU_MODELS) -> None:
    """Raises ModelNotDownloaded unless every file is in the folder. Before this check a missing file ended as a 500,
    and a missing Parakeet folder made onnx-asr download the model from Hugging Face inside the request."""
    if not all(os.path.isfile(os.path.join(folder, *f.split("/"))) for f in files):
        raise ModelNotDownloaded(model, how)


# ---------- embeddings: Qwen3-Embedding-0.6B (INT8), last-token pooling ----------
def _load_embed():
    _need(CPU_EMBED_MODEL, EMBED_DIR, ("onnx/model_int8.onnx", "tokenizer.json"))
    sess = make_session(os.path.join(EMBED_DIR, "onnx", "model_int8.onnx"))
    tok = Tokenizer.from_file(os.path.join(EMBED_DIR, "tokenizer.json"))
    tok.enable_truncation(max_length=8192)
    past = [i for i in sess.get_inputs() if i.name.startswith("past_key_values")]
    return sess, tok, past


EMBED = Lazy(_load_embed)


# ---------- NPU back ends (this repo's npu package): FP16 embeddings and re-ranking on the DLA ----------
# A failed open is not retried on every request: opening takes seconds and would stall each one. Until this many
# seconds have passed the services answer from the CPU (or 503 for NPU-only models).
NPU_RETRY_SECONDS = 60.0
_npu_failed_at: float | None = None


def _open_npu():
    if REPO_ROOT not in sys.path:
        sys.path.insert(0, REPO_ROOT)
    from npu.services import NpuServices  # noqa: PLC0415
    return NpuServices()


def _load_npu():
    global NPU_ERROR, _npu_failed_at
    if not NPU_ENABLED:
        return None
    if _npu_failed_at is not None and time.monotonic() - _npu_failed_at < NPU_RETRY_SECONDS:
        return None
    try:
        npu = _open_npu()
    except Exception as e:  # noqa: BLE001
        # The HTTP API reports "unavailable" only. The exception text can contain a filesystem path,
        # so it stays on this process's log and is not returned to the client.
        NPU_ERROR = "unavailable"
        _npu_failed_at = time.monotonic()
        print(f"NPU unavailable, using the CPU; next try in {NPU_RETRY_SECONDS:.0f}s ({type(e).__name__})", flush=True)
        return None
    NPU_ERROR, _npu_failed_at = None, None
    return npu


NPU = Lazy(_load_npu)


CPU_EMBED_MODEL, CPU_RERANK_MODEL = "qwen3-embedding-0.6b", "bge-reranker-v2-m3"
DEFAULT_EMBED_MODEL = "nemotron-3-embed-1b"  # what a request without "model" gets (the NPU manifest's default)
# Every model npu/build_service_models.py can build. Without the NPU these names get a 503 (the NPU is what's missing)
# and any other name gets a 400 (unknown model). With the NPU, its manifest decides.
NPU_EMBED_MODELS = ("nemotron-3-embed-1b", "qwen3-embedding-0.6b")
NPU_RERANK_MODELS = ("bge-reranker-v2-m3", "llama-nemotron-rerank-1b-v2")


def _backend(n_cpu: int, n: int) -> str:
    return "npu" if n_cpu == 0 else ("cpu" if n_cpu == n else "npu+cpu")


def embed_texts(texts: list[str], model: str | None = None, input_type: str = "document",
                instruction: str | None = None) -> tuple[np.ndarray, str, str]:
    """NPU first (any embedding model in the NPU manifest); texts longer than the model's largest bucket go to the
    CPU model when one exists (Qwen3). Returns (vectors, backend, model)."""
    instruction = instruction or DEFAULT_QUERY_INSTRUCTION
    npu = NPU.get()
    # The CPU model asked for by name runs on the CPU when the NPU build has no copy of it (the default build): the
    # 503 below tells clients to send exactly that name while the NPU is down, and it must still work once it is up.
    if npu is not None and npu.embedders and not (model == CPU_EMBED_MODEL and model not in npu.embedders):
        model = model or npu.default_embedder
        emb = npu.embedders.get(model)
        if emb is None:
            raise HTTPException(400, f"unknown embedding model {model!r}; see /v1/models")
        formatted = emb.format(texts, input_type, instruction)
        vecs = emb.embed(formatted)
        todo = [i for i, v in enumerate(vecs) if v is None]
        if todo:
            if model != CPU_EMBED_MODEL:
                raise HTTPException(400, f"input longer than {emb.max_tokens} tokens for {model}")
            for i, v in zip(todo, embed_texts_cpu([formatted[i] for i in todo])):
                vecs[i] = v
        return np.stack(vecs), _backend(len(todo), len(texts)), model
    model = model or DEFAULT_EMBED_MODEL
    if model != CPU_EMBED_MODEL:  # includes the default: never hand back vectors from a different model
        if model not in NPU_EMBED_MODELS:
            raise HTTPException(400, f"unknown embedding model {model!r}; see /v1/models")
        raise HTTPException(503, f"{model} runs only on the NPU, which is unavailable; "
                                 f"send \"model\": \"{CPU_EMBED_MODEL}\" for the CPU model")
    if input_type == "query":
        texts = [f"Instruct: {instruction}\nQuery:{t}" for t in texts]
    return embed_texts_cpu(texts), "cpu", CPU_EMBED_MODEL


def embed_texts_cpu(texts: list[str]) -> np.ndarray:
    with EMBED.use() as (sess, tok, past):
        out = []
        for start in range(0, len(texts), 16):
            encs = tok.encode_batch(texts[start:start + 16])
            n, width = len(encs), max(len(e.ids) for e in encs)
            ids = np.zeros((n, width), dtype=np.int64)  # right padding; causal attention keeps real tokens unaffected
            mask = np.zeros((n, width), dtype=np.int64)
            for i, e in enumerate(encs):
                ids[i, :len(e.ids)] = e.ids
                mask[i, :len(e.ids)] = 1
            pos = np.clip(np.cumsum(mask, axis=1) - 1, 0, None)
            feed = {"input_ids": ids, "attention_mask": mask, "position_ids": pos}
            for p in past:  # empty KV cache: [batch, kv_heads, 0, head_dim]
                feed[p.name] = np.zeros((n, p.shape[1], 0, p.shape[3]), dtype=np.float32)
            hidden = sess.run(["last_hidden_state"], feed)[0]
            last = mask.sum(axis=1) - 1
            vec = hidden[np.arange(n), last]
            out.append(vec / np.linalg.norm(vec, axis=1, keepdims=True))
    return np.concatenate(out)


# ---------- re-ranking: bge-reranker-v2-m3 (INT8) cross-encoder ----------
def _load_rerank():
    _need(CPU_RERANK_MODEL, RERANK_DIR, ("onnx/model_int8.onnx", "tokenizer.json"))
    sess = make_session(os.path.join(RERANK_DIR, "onnx", "model_int8.onnx"))
    tok = Tokenizer.from_file(os.path.join(RERANK_DIR, "tokenizer.json"))
    tok.enable_truncation(max_length=1024)
    tok.enable_padding(pad_id=1, pad_token="<pad>")
    return sess, tok


RERANK = Lazy(_load_rerank)


def rerank_scores(query: str, docs: list[str], model: str | None = None) -> tuple[list[float], str, str]:
    """NPU first (any re-ranker in the NPU manifest); pairs longer than the model's largest bucket go to the CPU
    model when one exists (bge-reranker-v2-m3). Returns (scores, backend, model)."""
    npu = NPU.get()
    if npu is not None and npu.rerankers:
        model = model or npu.default_reranker
        rr = npu.rerankers.get(model)
        if rr is None:
            raise HTTPException(400, f"unknown re-ranking model {model!r}; see /v1/models")
        scores = rr.scores(query, docs)
        todo = [i for i, s in enumerate(scores) if s is None]
        if todo:
            if model != CPU_RERANK_MODEL:
                raise HTTPException(400, f"pair longer than {rr.max_tokens} tokens for {model}")
            for i, s in zip(todo, rerank_scores_cpu(query, [docs[i] for i in todo])):
                scores[i] = s
        return scores, _backend(len(todo), len(docs)), model
    if model and model != CPU_RERANK_MODEL:
        if model not in NPU_RERANK_MODELS:
            raise HTTPException(400, f"unknown re-ranking model {model!r}; see /v1/models")
        raise HTTPException(503, f"{model} runs only on the NPU, which is unavailable")
    return rerank_scores_cpu(query, docs), "cpu", CPU_RERANK_MODEL


def rerank_scores_cpu(query: str, docs: list[str]) -> list[float]:
    with RERANK.use() as (sess, tok):
        scores = []
        for start in range(0, len(docs), 16):
            encs = tok.encode_batch([(query, d) for d in docs[start:start + 16]])
            ids = np.array([e.ids for e in encs], dtype=np.int64)
            mask = np.array([e.attention_mask for e in encs], dtype=np.int64)
            logits = sess.run(["logits"], {"input_ids": ids, "attention_mask": mask})[0][:, 0]
            scores.extend((1 / (1 + np.exp(-logits))).tolist())
    return scores


# ---------- speech-to-text: NVIDIA Parakeet TDT 0.6B v3 (INT8) via onnx-asr ----------
def _load_asr():
    # The files services/download_models.py fetches. onnx-asr would download a missing folder itself.
    _need(CPU_ASR_MODEL, ASR_DIR, ("config.json", "vocab.txt", "encoder-model.int8.onnx", "decoder_joint-model.int8.onnx"))
    import onnx_asr
    return onnx_asr.load_model("nemo-parakeet-tdt-0.6b-v3", ASR_DIR, quantization="int8",
                               providers=["CPUExecutionProvider"])


ASR = Lazy(_load_asr)


def to_16k_mono(data: np.ndarray, sr: int) -> np.ndarray:
    problem = audio_problem(int(np.asarray(data).size), int(sr))
    if problem:
        raise ValueError(problem)
    if data.ndim > 1:
        data = data.mean(axis=1)
    data = data.astype(np.float32)
    if sr != 16000:
        n = int(round(len(data) * 16000 / sr))
        data = np.interp(np.linspace(0, len(data) - 1, n), np.arange(len(data)), data).astype(np.float32)
    return data


# ---------- text-to-speech: Kokoro-82M v1.0 (INT8) via kokoro-onnx ----------
def _load_tts():
    _need(CPU_TTS_MODEL, TTS_DIR, ("kokoro-v1.0.int8.onnx", "voices-v1.0.bin"),
          "put kokoro-v1.0.int8.onnx and voices-v1.0.bin in the services cpu\\kokoro folder")
    from kokoro_onnx import Kokoro
    sess = make_session(os.path.join(TTS_DIR, "kokoro-v1.0.int8.onnx"))
    return Kokoro.from_session(sess, os.path.join(TTS_DIR, "voices-v1.0.bin"))


TTS = Lazy(_load_tts)


# ---------- NPU speech (this repo's npu package): Granite Speech 5.0 470M TurboCTC and Supertonic-3 ----------
GRANITE_MODEL, SUPERTONIC_MODEL = "granite-speech-5.0-470m-turboctc", "supertonic-3"
CPU_ASR_MODEL, CPU_TTS_MODEL = "parakeet-tdt-0.6b-v3", "kokoro-82m"
GRANITE_DIR = os.path.join(ROOT, "weights", "ibm-granite--granite-speech-5.0-470m-turboctc")
SUPERTONIC_DIR = os.path.join(ROOT, "weights", "Supertone--supertonic-3")
TTS_DEFAULT = os.environ.get("AI_SERVICES_TTS_DEFAULT", SUPERTONIC_MODEL)
SUPERTONIC_VOICES = {f"{g}{i}" for g in "MF" for i in range(1, 6)}
SUPERTONIC_LANGS = {"en-us": "en", "en-gb": "en", "pt-br": "pt", "es-419": "es"}
# OpenAI's voice names, so OpenAI clients work unchanged: each speaks with a fixed Supertonic voice of the same gender.
OPENAI_VOICES = {"alloy": "F1", "ash": "M2", "ballad": "M3", "coral": "F2", "echo": "M1", "fable": "M4",
                 "nova": "F3", "onyx": "M5", "sage": "F4", "shimmer": "F5", "verse": "M2"}
# Kokoro voice names: language letter, f/m, underscore, name (af_heart, am_adam, bf_emma, zm_yunjian).
KOKORO_VOICE = re.compile(r"[a-z][fm]_[a-z0-9]+")


def tts_model_for(model: str | None, voice: str | None) -> str:
    """The text-to-speech model of a request. Without a model (or with OpenAI's tts-1 names) the voice decides: a Kokoro
    voice name goes to Kokoro, a Supertonic or OpenAI voice name to Supertonic, and anything else to the default
    model, which answers 400 for a voice it doesn't have. Before, every other voice went to Kokoro, which a default
    NPU install doesn't have (503)."""
    if model not in (None, "", "tts-1", "tts-1-hd"):
        return model
    if voice and KOKORO_VOICE.fullmatch(voice):
        return CPU_TTS_MODEL
    if voice in SUPERTONIC_VOICES or voice in OPENAI_VOICES:
        return SUPERTONIC_MODEL
    return TTS_DEFAULT


NPU_IDLE_UNLOAD_SECONDS = float(os.environ.get("NPU_IDLE_UNLOAD_SECONDS", "600"))


def _npu_lock():
    """The NPU lock when the NPU is open. Closing NPU modules while another request runs a chain crashes the device."""
    npu = NPU._obj
    return npu.lock if npu is not None else contextlib.nullcontext()


def _load_asr_npu():
    npu = NPU.get()
    if npu is None or not os.path.isdir(GRANITE_DIR):
        return None
    from npu.granite_speech import GraniteSpeechNPU  # noqa: PLC0415
    asr = GraniteSpeechNPU(GRANITE_DIR, npu.dev, log=lambda m: print(m, flush=True))
    _start_speech_unloader()
    return asr


ASR_NPU = Lazy(_load_asr_npu, close_lock=_npu_lock)


def _load_supertonic():
    _need(SUPERTONIC_MODEL, SUPERTONIC_DIR,
          tuple(f"onnx/{f}" for f in ("tts.json", "unicode_indexer.json", "duration_predictor.onnx", "text_encoder.onnx",
                                      "vector_estimator.onnx", "vocoder.onnx")),
          "run scripts\\Setup-NPU.ps1, which downloads its weights")
    npu = NPU.get()
    from npu.supertonic_tts import SupertonicTTS  # noqa: PLC0415
    tts = SupertonicTTS(SUPERTONIC_DIR, dev=npu.dev if npu else None, vocoder="npu" if npu else "cpu",
                        threads=THREADS, log=lambda m: print(m, flush=True), lock=npu.lock if npu else None)
    if npu is not None and tts.ve_npu is not None:
        _start_speech_unloader()
    return tts


TTS_ST = Lazy(_load_supertonic, close_lock=_npu_lock)


def unload_idle_speech_buckets(idle: float) -> dict[str, list]:
    """Frees length buckets of the NPU speech models unused for idle seconds: Granite's are ~1 GB each (it keeps the
    10 s one), Supertonic's vector estimator ~300 MB each. Reads the current models on every call, so a model that
    was unloaded and loaded again is handled and the old one is not kept alive."""
    npu = NPU._obj
    out: dict[str, list] = {}
    if npu is None:
        return out
    asr, tts = ASR_NPU._obj, TTS_ST._obj
    ve = tts.ve_npu if tts is not None else None
    for name, model in ((GRANITE_MODEL, asr), (SUPERTONIC_MODEL, ve)):
        if model is not None:
            with npu.lock:
                freed = model.unload_idle(idle)
            if freed:
                out[name] = freed
    return out


def _speech_unload_loop() -> None:
    while True:
        time.sleep(60)
        for name, freed in unload_idle_speech_buckets(NPU_IDLE_UNLOAD_SECONDS).items():
            print(f"NPU: unloaded idle {name} buckets {freed}", flush=True)


_speech_unloader: threading.Thread | None = None
_speech_unloader_mu = threading.Lock()


def _start_speech_unloader() -> None:
    """Starts the one bucket unloader of the process. Loading a model again does not start another."""
    global _speech_unloader
    with _speech_unloader_mu:
        if _speech_unloader is None and NPU_IDLE_UNLOAD_SECONDS > 0:
            _speech_unloader = threading.Thread(target=_speech_unload_loop, daemon=True, name="npu-speech-idle-unload")
            _speech_unloader.start()

# ---------- HTTP API ----------
app = FastAPI(title="Local AI services (NPU + CPU)")
app.add_middleware(SecurityMiddleware)


@app.exception_handler(HTTPException)
async def _http_error(_request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code, content={"detail": safe_detail(exc.detail)})


@app.exception_handler(ModelNotDownloaded)
async def _not_downloaded(_request, exc: ModelNotDownloaded):
    return JSONResponse(status_code=503, content={"detail": safe_detail(str(exc))})


@app.exception_handler(Exception)
async def _unhandled(_request, exc: Exception):
    if isinstance(exc, RequestValidationError):
        return JSONResponse(status_code=422, content={"detail": "request failed"})
    # Type name only: the message can contain a filesystem path.
    print(f"request failed ({type(exc).__name__})", flush=True)
    return JSONResponse(status_code=500, content={"detail": "internal error"})


def _model_name_ok(model: str | None) -> bool:
    if model is None or model == "":
        return True
    if len(model) > 80 or any(ch in model for ch in "/\\:\r\n\x00"):
        return False
    return True
MODELS = {"qwen3-embedding-0.6b": EMBED, "bge-reranker-v2-m3": RERANK,
          "parakeet-tdt-0.6b-v3": ASR, "kokoro-82m": TTS}
SPEECH_MODELS = {GRANITE_MODEL: ("speech-to-text", "npu", ASR_NPU), SUPERTONIC_MODEL: ("text-to-speech", "npu+cpu", TTS_ST)}


@app.get("/health")
def health():
    npu = NPU._obj
    asr = ASR_NPU._obj
    return {"status": "ok", "threads": THREADS,
            "npu": {"enabled": NPU_ENABLED, "ready": npu is not None, "error": NPU_ERROR,
                    "models": npu.status() if npu is not None else None,
                    "speech": {GRANITE_MODEL: {"loaded": ASR_NPU.loaded, "buckets_s": [round(b * 0.02, 2) for b in asr.buckets] if asr else None,
                                               "loaded_buckets_s": [round(b * 0.02, 2) for b in asr.loaded_keys()] if asr else None},
                               SUPERTONIC_MODEL: {"loaded": TTS_ST.loaded}}},
            "cpu_models_loaded": {k: v.loaded for k, v in MODELS.items()}}


# Off by default: the router asks for an unload when it needs the memory, and a timed one would drop warm models
# that take minutes to load again.
IDLE_UNLOAD_SECONDS = float(os.environ.get("AI_SERVICES_IDLE_UNLOAD_SECONDS", "0"))


def unload_idle_models(idle_seconds: float) -> list[str]:
    """Frees every loaded model that has been idle for idle_seconds (0 frees all of them).

    The GPU and NPU share one memory pool on this PC, so the model router asks for
    this before it loads a model that needs the room. Everything here reloads on
    its next request: CPU models through their Lazy, NPU buckets through theirs.
    A model or bucket that a request is using stays loaded.
    Returns the names of the models that were freed.
    """
    freed: list[str] = []
    for name, lazy in MODELS.items():
        if lazy.unload_idle(idle_seconds):
            freed.append(name)
    for name, (_kind, _dev, lazy) in SPEECH_MODELS.items():
        if lazy.unload_idle(idle_seconds):
            freed.append(name)
    npu = NPU._obj
    if npu is not None:
        for name in npu.unload_idle(idle_seconds):
            if name not in freed:
                freed.append(name)
    return freed


def _idle_sweeper() -> None:
    while True:
        time.sleep(30)
        if IDLE_UNLOAD_SECONDS > 0:
            freed = unload_idle_models(IDLE_UNLOAD_SECONDS)
            if freed:
                print(f"services: unloaded idle models {freed}", flush=True)


class UnloadIdleRequest(BaseModel):
    idle_seconds: float | None = None  # default: AI_SERVICES_IDLE_UNLOAD_SECONDS (0); 0 frees every model not in use


@app.post("/admin/unload-idle")
def unload_idle(req: UnloadIdleRequest | None = None):
    idle = IDLE_UNLOAD_SECONDS if req is None or req.idle_seconds is None else req.idle_seconds
    if not (0 <= idle <= 86400):
        raise HTTPException(400, "idle_seconds must be between 0 and 86400")
    return {"unloaded": unload_idle_models(idle), "idle_seconds": idle}


@app.get("/v1/models")
def models():
    data = [{"id": k, "object": "model", "owned_by": "local", "device": "cpu",
             "loaded": v.loaded, "load_seconds": v.load_seconds} for k, v in MODELS.items()]
    data += [{"id": k, "object": "model", "owned_by": "local", "device": dev if NPU._obj is not None else "cpu", "type": kind,
              "loaded": lz.loaded, "load_seconds": lz.load_seconds} for k, (kind, dev, lz) in SPEECH_MODELS.items()
             if NPU._obj is not None or k == SUPERTONIC_MODEL]
    npu = NPU._obj
    if npu is not None:
        for kind, info in npu.status().items():
            for name, m in info.items():
                data.append({"id": name, "object": "model", "owned_by": "local", "device": "npu", "type": kind[:-1],
                             "default": m["default"], "buckets": m["buckets"], "loaded_buckets": m["loaded_buckets"]})
    return {"object": "list", "data": data}


class EmbeddingRequest(BaseModel):
    input: str | list[str]
    model: str | None = None  # default: nemotron-3-embed-1b; also qwen3-embedding-0.6b
    input_type: str | None = "document"
    instruction: str | None = None  # Qwen3 query instruction (Nemotron uses its fixed "query: " prompt)
    dimensions: int | None = None   # Nemotron only (Matryoshka): keep the first N dimensions, re-normalised


@app.post("/v1/embeddings")
def embeddings(req: EmbeddingRequest):
    texts = [req.input] if isinstance(req.input, str) else list(req.input)
    if not _model_name_ok(req.model):
        raise HTTPException(400, "unknown model")
    problem = texts_problem(texts, "input")
    if problem:
        raise HTTPException(400, problem)
    if req.instruction is not None and len(req.instruction) > MAX_INSTRUCTION_CHARS:
        raise HTTPException(400, "instruction is too long")
    if req.input_type not in (None, "document", "query"):
        raise HTTPException(400, "input_type must be document or query")
    if not texts or any(not isinstance(t, str) or not t.strip() for t in texts):
        raise HTTPException(400, "input is empty")
    vecs, backend, model = embed_texts(texts, req.model, req.input_type or "document", req.instruction)
    if req.dimensions:
        npu = NPU._obj
        info = npu.status()["embedders"].get(model, {}) if npu is not None else {}
        if not info.get("matryoshka"):
            raise HTTPException(400, f"{model} doesn't support 'dimensions'")
        if not 32 <= req.dimensions <= vecs.shape[1]:
            raise HTTPException(400, f"dimensions must be between 32 and {vecs.shape[1]}")
        vecs = vecs[:, : req.dimensions]
        vecs = vecs / np.linalg.norm(vecs, axis=1, keepdims=True)
    return {"object": "list", "model": model, "backend": backend,
            "data": [{"object": "embedding", "index": i, "embedding": v.tolist()} for i, v in enumerate(vecs)],
            "usage": {"prompt_tokens": 0, "total_tokens": 0}}


class RerankRequest(BaseModel):
    query: str
    documents: list[str]
    model: str | None = None  # default: bge-reranker-v2-m3; also llama-nemotron-rerank-1b-v2 (NPU only)
    top_n: int | None = None
    return_documents: bool | None = False


@app.post("/v1/rerank")
def rerank(req: RerankRequest):
    if not _model_name_ok(req.model):
        raise HTTPException(400, "unknown model")
    problem = texts_problem(req.documents, "documents")
    if problem:
        raise HTTPException(400, problem)
    if len(req.query) > MAX_TEXT_CHARS:
        raise HTTPException(400, "query is too long")
    if req.top_n is not None and (req.top_n < 1 or req.top_n > MAX_TEXTS):
        raise HTTPException(400, "top_n is out of range")
    if not req.documents or any(not isinstance(d, str) or not d.strip() for d in req.documents):
        raise HTTPException(400, "documents is empty")
    scores, backend, model = rerank_scores(req.query, req.documents, req.model)
    order = sorted(range(len(scores)), key=lambda i: scores[i], reverse=True)[: req.top_n or len(scores)]
    results = []
    for i in order:
        item = {"index": i, "relevance_score": scores[i]}
        if req.return_documents:
            item["document"] = {"text": req.documents[i]}
        results.append(item)
    return {"model": model, "backend": backend, "results": results}


def transcribe(audio: np.ndarray, model: str | None) -> tuple[str, str, str]:
    """Granite on the NPU by default (Parakeet on the CPU without the NPU, or when asked for). -> (text, model, backend)"""
    if model in (None, "", "whisper-1", GRANITE_MODEL):
        with ASR_NPU.use() as asr:
            if asr is not None:
                from npu.dla import keep_awake  # noqa: PLC0415
                with NPU.get().lock, keep_awake():
                    return asr.transcribe(audio), GRANITE_MODEL, "npu"
        if model == GRANITE_MODEL:
            raise HTTPException(503, f"{GRANITE_MODEL} runs only on the NPU, which is unavailable")
        model = CPU_ASR_MODEL
    if model != CPU_ASR_MODEL:
        raise HTTPException(400, f"unknown speech-to-text model {model!r}; use {GRANITE_MODEL} or {CPU_ASR_MODEL}")
    with ASR.use() as asr:
        return asr.recognize(audio, sample_rate=16000), CPU_ASR_MODEL, "cpu"


async def _read_upload(file: UploadFile, limit: int) -> bytes:
    """Read an upload into memory, capped, and close it so a spooled temp file is deleted."""
    chunks: list[bytes] = []
    total = 0
    try:
        while True:
            block = await file.read(1024 * 1024)
            if not block:
                break
            total += len(block)
            if total > limit:
                raise HTTPException(413, "audio is too large")
            chunks.append(block)
        return b"".join(chunks)
    finally:
        await file.close()


@app.post("/v1/audio/transcriptions")
async def transcriptions(file: UploadFile = File(...), model: str | None = Form(None),
                         response_format: str = Form("json")):
    if not _model_name_ok(model):
        raise HTTPException(400, "unknown model")
    # The filename is never used as a path. The bytes stay in memory and the spool is closed.
    raw = await _read_upload(file, MAX_AUDIO_BYTES)
    # Decoding and recognition take seconds to minutes: off the event loop, so /health and other requests still answer.
    return await run_in_threadpool(_transcribe_upload, raw, model, response_format)


def _transcribe_upload(raw: bytes, model: str | None, response_format: str):
    try:
        # The header first: a small compressed upload can decode to hours of audio.
        info = sf.info(io.BytesIO(raw))
    except Exception:  # noqa: BLE001
        raise HTTPException(400, "could not read audio; send wav, flac, ogg or mp3")
    problem = audio_length_problem(int(info.frames), int(info.samplerate or 0), int(info.channels or 1))
    if problem:
        raise HTTPException(400, problem)
    try:
        data, sr = sf.read(io.BytesIO(raw), dtype="float32", always_2d=False)
    except Exception:  # noqa: BLE001
        raise HTTPException(400, "could not read audio; send wav, flac, ogg or mp3")
    arr = np.asarray(data)
    problem = audio_problem(int(arr.size), int(sr) if sr else 0)
    if problem:
        raise HTTPException(400, problem)
    try:
        audio = to_16k_mono(arr, int(sr))
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    if len(audio) < MIN_SAMPLES_16K:
        raise HTTPException(400, "audio is shorter than 10 ms")
    t = time.perf_counter()
    text, used, backend = transcribe(audio, model)
    elapsed = time.perf_counter() - t
    if response_format == "text":
        return PlainTextResponse(text)
    return {"text": text, "model": used, "backend": backend, "duration_seconds": round(len(audio) / 16000, 2),
            "processing_seconds": round(elapsed, 2)}


class SpeechRequest(BaseModel):
    input: str
    model: str | None = None     # default: AI_SERVICES_TTS_DEFAULT (supertonic-3); also kokoro-82m
    voice: str | None = None     # kokoro: af_heart ...; supertonic-3: M1-M5, F1-F5 or an OpenAI name (alloy ...)
    speed: float | None = None   # kokoro default 1.0 (0.5-2.0); supertonic default 1.05 (0.7-2.0)
    lang: str | None = None      # kokoro: en-us ...; supertonic-3: en, ko, ja, de, fr, es, ... (31 languages)
    steps: int | None = None     # supertonic-3 flow-matching steps (default 8, at most 100; fewer is faster)
    response_format: str | None = "wav"


@app.post("/v1/audio/speech")
def speech(req: SpeechRequest):
    if not _model_name_ok(req.model):
        raise HTTPException(400, "unknown model")
    if len(req.input) > MAX_TEXT_CHARS:
        raise HTTPException(400, "input is too long")
    if not req.input.strip():
        raise HTTPException(400, "input is empty")
    problem = speech_problem(req.speed, req.steps)
    if problem:
        raise HTTPException(400, problem)
    fmt = (req.response_format or "wav").lower()
    if fmt not in ("wav", "flac"):  # before synthesis: a bad format used to cost the whole synthesis first
        raise HTTPException(400, "response_format must be wav or flac")
    model = tts_model_for(req.model, req.voice)
    t = time.perf_counter()
    if model == SUPERTONIC_MODEL:
        speed = req.speed or 1.05
        if not 0.7 <= speed <= 2.0:
            raise HTTPException(400, "speed must be between 0.7 and 2.0 for supertonic-3")
        voice = OPENAI_VOICES.get(req.voice or "", req.voice or "M1")
        with TTS_ST.use() as tts:
            if voice not in tts.a.voices():
                raise HTTPException(400, f"unknown voice {voice!r} for {model}; see /v1/audio/voices?model={model}")
            lang = (req.lang or "en").lower()
            lang = SUPERTONIC_LANGS.get(lang, lang.split("-")[0])
            from supertonic.config import AVAILABLE_LANGUAGES  # noqa: PLC0415
            if lang not in AVAILABLE_LANGUAGES:
                raise HTTPException(400, f"unsupported language {lang!r} for {model}: {', '.join(AVAILABLE_LANGUAGES)}")
            samples, sr = tts.synthesize(req.input, voice=voice, lang=lang, steps=req.steps or 8, speed=speed), tts.a.sr
            backend = "npu+cpu" if tts.voc_npu is not None else "cpu"
    elif model == CPU_TTS_MODEL:
        speed = req.speed or 1.0
        if not 0.5 <= speed <= 2.0:  # kokoro-onnx raises ValueError outside this range
            raise HTTPException(400, "speed must be between 0.5 and 2.0 for kokoro-82m")
        with TTS.use() as tts:
            voice = req.voice or "af_heart"
            if voice not in tts.get_voices():
                raise HTTPException(400, f"unknown voice {voice!r}; see /v1/audio/voices?model={model}")
            try:
                samples, sr = tts.create(req.input, voice=voice, speed=speed, lang=req.lang or "en-us")
            except ValueError as e:  # e.g. text that yields no phonemes: the input's fault, not the server's
                raise HTTPException(400, f"{model} could not speak this input: {e}" if len(str(e)) < 200
                                    else f"{model} could not speak this input") from e
            backend = "cpu"
    else:
        raise HTTPException(400, f"unknown text-to-speech model {model!r}; use {CPU_TTS_MODEL} or {SUPERTONIC_MODEL}")
    buf = io.BytesIO()
    sf.write(buf, samples, sr, format=fmt.upper())
    return Response(buf.getvalue(), media_type=f"audio/{fmt}",
                    headers={"X-Model": model, "X-Backend": backend, "X-Processing-Seconds": f"{time.perf_counter() - t:.2f}",
                             "X-Audio-Seconds": f"{len(samples) / sr:.2f}"})


@app.get("/v1/audio/voices")
def voices(model: str | None = None):
    model = TTS_DEFAULT if model in (None, "", "tts-1", "tts-1-hd") else model
    if model == SUPERTONIC_MODEL:
        return {"model": SUPERTONIC_MODEL, "voices": TTS_ST.get().a.voices()}
    if model == CPU_TTS_MODEL:
        return {"model": CPU_TTS_MODEL, "voices": sorted(TTS.get().get_voices())}
    raise HTTPException(400, f"unknown text-to-speech model; use {CPU_TTS_MODEL} or {SUPERTONIC_MODEL}")


if __name__ == "__main__":
    import uvicorn
    print(f"power throttling opt-out: {opt_out_of_power_throttling()}", flush=True)
    if IDLE_UNLOAD_SECONDS > 0:
        threading.Thread(target=_idle_sweeper, daemon=True, name="services-idle-unload").start()
    if os.environ.get("AI_SERVICES_PRELOAD", "1") == "1":
        # Every warm-up step is best effort: a failure (the NPU's shared memory taken by an always-on LLM, a model that
        # isn't downloaded, a timeout) is logged and the services still start; that request gets a clear error later.
        def _warm(label: str, step) -> None:
            try:
                step()
            except ModelNotDownloaded as e:
                print(f"skipped {e}", flush=True)
            except Exception as e:  # noqa: BLE001
                print(f"warm-up of {label} failed, it loads on first use instead: {type(e).__name__}: {e}", flush=True)

        npu = NPU.get()
        if npu is not None:
            print(f"NPU ready in {NPU.load_seconds}s: embedders {list(npu.embedders)}, rerankers {list(npu.rerankers)}", flush=True)
            t = time.perf_counter()  # warm the default models' buckets that short queries and typical pairs use
            _warm("embeddings", lambda: embed_texts(["warm-up"]))
            _warm("reranker", lambda: rerank_scores("warm-up", ["warm-up " * 40]))
            print(f"NPU warm-up {time.perf_counter() - t:.1f}s", flush=True)
            if ASR_NPU.get() is not None:
                t = time.perf_counter()
                _warm(GRANITE_MODEL, lambda: transcribe(np.zeros(16000, np.float32), None))  # loads the 10 s bucket
                print(f"loaded {GRANITE_MODEL} (NPU) in {time.perf_counter() - t:.1f}s", flush=True)
        # A model that isn't downloaded is skipped: the services still start, and its requests get a clear 503.
        if TTS_DEFAULT == SUPERTONIC_MODEL:
            _warm(SUPERTONIC_MODEL, lambda: (TTS_ST.get(), print(f"loaded {SUPERTONIC_MODEL} in {TTS_ST.load_seconds}s", flush=True)))
        for name, lazy in MODELS.items():
            if npu is not None and ((lazy is EMBED and CPU_EMBED_MODEL in npu.embedders)
                                    or (lazy is RERANK and CPU_RERANK_MODEL in npu.rerankers)
                                    or (lazy is ASR and ASR_NPU._obj is not None)):
                continue  # CPU fallback models load on first use
            if lazy is TTS and TTS_DEFAULT != CPU_TTS_MODEL:
                continue
            _warm(name, lambda lazy=lazy, name=name: (lazy.get(), print(f"loaded {name} in {lazy.load_seconds}s", flush=True)))
    _port = os.environ.get("SURFACE_ULTRA_SERVICESPORT") or os.environ.get("AI_SERVICES_PORT", "9940")
    _asked = os.environ.get("AI_SERVICES_HOST", "127.0.0.1")
    if _asked not in ("127.0.0.1", "localhost"):
        print(f"AI_SERVICES_HOST={_asked!r} is ignored. The services listen on 127.0.0.1 only.", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=int(_port))


