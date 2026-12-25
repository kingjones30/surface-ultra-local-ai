"""End-to-end test of the local AI services: embeddings, re-ranking, TTS -> ASR round trip.
Port from SURFACE_ULTRA_SERVICESPORT (default 9940). The scripts\\Test-AI-Services.ps1 wrapper runs the
same checks with timings; this file is the plain-Python version."""
import io
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np

BASE = f"http://127.0.0.1:{os.environ.get('SURFACE_ULTRA_SERVICESPORT', '9940')}"
SERVICES_DIR = Path(os.path.expandvars(os.environ.get("SURFACE_ULTRA_SERVICESDIR")
                                       or str(Path.home() / "models" / "surface-ultra" / "services")))


def post_json(path, body):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    t = time.perf_counter()
    with urllib.request.urlopen(req, timeout=300) as r:
        data = r.read()
        return data, r.headers.get("Content-Type"), time.perf_counter() - t


# 1. Embeddings: a query should be closest to the relevant passage
docs = ["Giant pandas eat bamboo almost exclusively, up to 12 kg a day.",
        "The stock market closed higher on Friday after strong earnings.",
        "Kokoro is a small text-to-speech model with 82 million parameters."]
raw, _, t_docs = post_json("/v1/embeddings", {"input": docs, "input_type": "document"})
dvec = np.array([d["embedding"] for d in json.loads(raw)["data"]])
raw, _, t_q = post_json("/v1/embeddings", {"input": "What do pandas eat?", "input_type": "query"})
qvec = np.array(json.loads(raw)["data"][0]["embedding"])
sims = dvec @ qvec
print(f"embeddings: dim={dvec.shape[1]}, cosine to query={np.round(sims, 3).tolist()}, best=doc {int(sims.argmax())}, "
      f"{len(docs)} docs in {t_docs:.2f}s, query in {t_q:.2f}s")

# 2. Re-ranking
raw, _, t = post_json("/v1/rerank", {"query": "What do pandas eat?", "documents": docs, "return_documents": False})
res = json.loads(raw)["results"]
print(f"rerank: order={[r['index'] for r in res]}, scores={[round(r['relevance_score'], 4) for r in res]}, {t:.2f}s")

# 3. TTS -> ASR round trip. Supertonic's F1 first (the NPU install's voice), then Kokoro's af_heart (the CPU install's),
# like scripts\Test-AI-Services.ps1: asking for af_heart alone answers 503 on an NPU install, which has no Kokoro.
text = "Local speech services are running. The quick brown fox jumps over the lazy dog."
try:
    wav, ctype, t_tts = post_json("/v1/audio/speech", {"input": text, "voice": "F1"})
except urllib.error.HTTPError:
    wav, ctype, t_tts = post_json("/v1/audio/speech", {"input": text, "voice": "af_heart"})
import soundfile as sf  # noqa: E402
audio, sr = sf.read(io.BytesIO(wav))
print(f"tts: {ctype}, {len(audio) / sr:.2f}s of audio at {sr} Hz in {t_tts:.2f}s (real-time factor {t_tts / (len(audio) / sr):.2f})")
_sample = SERVICES_DIR / "logs" / "tts-sample.wav"
_sample.parent.mkdir(parents=True, exist_ok=True)
with open(_sample, "wb") as f:
    f.write(wav)

boundary = "----aiservices"
body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n"
        f"Content-Type: audio/wav\r\n\r\n").encode() + wav + f"\r\n--{boundary}--\r\n".encode()
req = urllib.request.Request(BASE + "/v1/audio/transcriptions", data=body,
                             headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
t = time.perf_counter()
with urllib.request.urlopen(req, timeout=300) as r:
    out = json.loads(r.read())
elapsed = time.perf_counter() - t
said = set(w.strip(".,").lower() for w in text.split())
heard = set(w.strip(".,").lower() for w in out["text"].split())
print(f"asr: '{out['text']}' in {elapsed:.2f}s (server {out['processing_seconds']}s for {out['duration_seconds']}s audio); "
      f"word match {len(said & heard)}/{len(said)}")

