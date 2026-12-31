# Troubleshooting

Every failure below happened during the original build-out; most came from Windows-on-ARM packaging, not from llama.cpp itself. Each entry is symptom, cause, then fix.

## Setup and install

| Symptom | Cause | Fix |
|---|---|---|
| `llama-server.exe` exits with `0xC0E90002` | Smart App Control blocks the unsigned llama.cpp DLLs (Code Integrity logs event 3077) | Turn Smart App Control off (Windows Security > App & browser control > Smart App Control > Off). Binaries signed by a trusted publisher run with it on. |
| Copilot: "llama-server not found" | llama.cpp not installed, or Copilot cannot find it | Install the CUDA build and set the user variable `LLAMACPP_SERVER_PATH` to its `llama-server.exe`, then fully restart Copilot. |
| `Copy-Item` skips files | Windows PowerShell 5.1 path-length limit (260 chars) | Use `robocopy /E`. |
| Launcher says the port is busy (PID 0) | `Get-NetTCPConnection` returns stale PID-0 listen entries for a minute or two | Find `llama-server` by its command line instead of trusting the reported PID. |

## Copilot providers and MCP servers

| Symptom | Cause | Fix |
|---|---|---|
| Copilot: "Could not connect to local model provider at `http://127.0.0.1:9932/v1`" after switching models | That model's server was not running: only one model fits in memory, each launcher stopped the others, and Copilot cannot start a custom provider's server | Serve the fast models from the single llama-server router (`.\scripts\Start-Local-Models.ps1`), which loads whichever model a request names. If the model is **Auto**, it uses this port: start the router on Home, or turn Auto on in Copilot Center ([auto-model.md](auto-model.md)). |
| Copilot provider error: `error sending request for url (http://localhost:5273/v1/models)` | Foundry Local not installed; every Foundry Local CLI package download returned 404 | Repoint or remove the provider. |
| Copilot MCP servers report "program not found" (Playwright, MarkItDown) | Node.js and uv missing | Install both (`winget install OpenJS.NodeJS.LTS astral-sh.uv`); use full paths to the installed tool executables in `mcp-config.json`. |
| Playwright MCP fails to open a browser | It defaults to Chrome, which is not installed | Add `--browser msedge`. |
| MCP stdio test never answers | PowerShell 5.1 writes a UTF-8 BOM at the start of a child process's stdin | Write raw UTF-8 bytes to the stream instead. |

## Python, uv and the skills toolchain

| Symptom | Cause | Fix |
|---|---|---|
| `uv tool install` builds Rust from source and fails | The wrong Python: newer `cryptography` has no win_arm64 wheel, and the newest Python has no wheels for some packages | Pin the interpreter (`--python 3.13` / `3.14`) and pin `cryptography` (`--with cryptography==46.0.3`, `--no-build-package cryptography`). |
| uv: "Missing expected target directory for Python minor version link" | AppData writes redirected into a packaged app's private storage | Set `UV_PYTHON_INSTALL_DIR`, `UV_TOOL_DIR` and `UV_CACHE_DIR` outside AppData. |
| A just-uninstalled Python reappears | The `python.exe` alias silently installs the newest Python on first call (seen twice with a new major version) | Put a real Python (a uv venv) ahead of `WindowsApps` in the user PATH, and set `UV_PYTHON_PREFERENCE=only-managed`. |
| Skill LibreOffice helper crashes with `AttributeError: socket has no AF_UNIX` | Windows Python has no `socket.AF_UNIX`, and the helper only caught `OSError` | Patch the helper's check to return `False` when `AF_UNIX` is missing (note the change in the file; the helper is Apache 2.0). |

## Model loading and running

| Symptom | Cause | Fix |
|---|---|---|
| Muse Glimmer NVFP4 GGUF repeats one token (or HTTP 500) on a stock build | Stock llama.cpp b12532 drops this architecture's NVFP4 per-tensor scales | Use the router build (b12613 or later, which attaches the scales automatically) or apply the four-line patch and build llama.cpp yourself. See [building-llama-cpp.md](building-llama-cpp.md) and the [Muse Glimmer recipe](recipes/muse-glimmer-30b.md). |
| Inkling 2 Mini fails to load: cudaMalloc of ~51 GB, "failed to allocate compute pp buffers" | The compute buffer grows with context x micro-batch; 128K context with a 2048 micro-batch needs a 54 GB buffer | Use micro-batch 512 (also the fastest setting for prompt reading on this model). |
| Inkling 2 Mini NVFP4 GGUF produces gibberish | A build older than the 2026-11-21 loop-scale fix drops the per-expert NVFP4 scales on the 2nd and 3rd loop passes | Use a build from 2026-11-21 or later (the router build qualifies). |
| A model server fails with out-of-memory right after another one stopped | The previous server has not released its GPU memory yet | Wait for the GPU memory to be free before starting (the benchmark scripts wait first). |
| Long NPU job stalls for minutes, then resumes (`nvlddmkm` event 153 in the System log) | The laptop entered Modern Standby after 5 idle minutes on AC (3 on battery); a system-required power request does not prevent it | Hold a display-required request during NPU work, or lengthen the screen timeout on AC (`powercfg /change monitor-timeout-ac 0`). |
| "... needs about 13 GB, and 4 GB of memory are missing", although the Router page allows several models | The guard keeps a reserve free for your other programs, and every loaded model that could go is answering right now | Wait for the answer, close other programs, pick a smaller model, or lower **Memory to leave free** on the Router page (4 GB at least) ([model-swapping.md](model-swapping.md)) |
| Models still change places although several may stay loaded | They do not fit side by side in the memory that is free at that moment | See the list on the Router page: it shows what each model takes and why one was unloaded. Smaller models or a smaller context help |
| A question stays on this PC although it should go to an outside model | A rule, a limit, a missing key or price, the never list, or the chat began here | Router page > **Try a question** names the reason and sends nothing ([outside-models.md](outside-models.md)) |

## Downloads

| Symptom | Cause | Fix |
|---|---|---|
| Hugging Face download slows to ~2 MB/s partway through | One slow CDN connection (a fresh one ran at 25 MB/s) | Retry in a loop with resume, dropping slow connections and resuming on new ones (`Get-Model.ps1` does this). |

Two habits prevented most repeats: verify every download against the Hub's or GitHub's SHA-256 digests, and back up any app file before editing it.
