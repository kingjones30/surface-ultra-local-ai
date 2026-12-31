# Super Ultra, native

Super Ultra as one Windows program in C++20: no web view, no Node, no package from anybody but Windows itself. It runs AI
models on this PC, connects GitHub Copilot to them, and looks and works like the Electron app it was made after.

It is a beta beside the standard Electron app. Which one to take is in the
[comparison](../README.md#two-apps-which-one).

| 2026-12-31, Surface Laptop Ultra, 128 GB | Native | Electron |
|---|---|---|
| Start to the first picture | 161 ms | 630 ms |
| Start to the router's live status | 205 ms | 921 ms |
| Memory (private working set, all processes) | 19 MB | 159 MB |
| Memory promised by Windows (commit) | 62 MB | 386 MB |
| Processor time while nothing happens, window open | 2 ms per second | 6 ms per second |
| Processes | 1 | 4 |
| On the disk | 8 MB | 506 MB |

Middle of five starts each, in turn, on the same PC with the same settings, both built from the same commit
(`tools/measure.mjs`). Another job kept the graphics chip 95 % busy meanwhile; on a quiet PC both start faster. When the
chip has been idle, Windows holds up the window of *any* program for up to 1.4 seconds, and a start can take that much
longer than it says here.

What only this app has: 17 skins and a colour picker (`ui/skin.h` works out every colour from three, and keeps words
readable with any of them), and a panel beside the clock that shows the running models, swaps them, keeps them loaded
or puts them on ice (`app/glimpse.h`, `host/flyout.h`).

## How it is built

Each layer knows only the ones below it. `tests/layers.mjs` checks that, also who may open a connection, start a program or
load a library.

| Folder | What it is | Knows |
|---|---|---|
| `host/` | The program: window, tray and its panel, dialogs, sound, Windows' protections | all below |
| `app/` | The pages. They draw what the core answers and ask it for what the user wants. [PAGES.md](app/PAGES.md) | `ui`, `core` by its calls |
| `ui/` | The drawing kit: text, icons, input, scrolling, focus, screen readers (Direct2D, DirectWrite, UI Automation) | nothing of the app |
| `core/` | Everything the app does, without a window: about 120 named calls, on background threads. [How to add one](core/README.md) | `engine` |
| `engine/` | The interface to the program that runs the models, and its drivers. [CONTRACT.md](engine/CONTRACT.md) | nothing of the app |
| `setup/` | The installer and remover, with the app inside | `core` |

A **page never waits**: it calls `core->call("models:download", {id}, answer)`, the core works on another thread, and the
answer comes back on the window's thread. News (a download's progress, a line of the log) come the same way.

**Files from outside** (PDF, Word, pictures) are read by a second process without any rights, PDF by our own code in
`core/pdf`. What else could go wrong, and which test proves that it does not, is in [SECURITY.md](SECURITY.md).

Colours, icons, wording and the font come from `../app` at build time (`tools/assets.mjs`), so both apps say the same. The
program's icon is `host/mark.svg`; `node tools/icon.mjs` draws `host/app.ico` from it.

## Another engine

The app talks to an engine through `engine/su_engine.h`, a C interface of one struct. A driver can be built into the app or
be a DLL. `engine_check.exe --dll engine.dll --model <id>` tells whether one follows the contract.

## Build and test

Needs the Visual C++ Build Tools for Arm64, and Node at build time only.

| Command | What it does |
|---|---|
| `tools/check.sh` | Compiles; warnings are errors. With `SU_ANALYZE=1`, `tools\make.cmd` runs the compiler's deep analysis |
| `tools/test.sh` | All tests without a window, under a minute |
| `tools/pages.sh` | Opens every page, uses it through Windows' accessibility interface and checks each control |
| `tools/fuzz.sh 600` | Random data for every reader of outside data, with the address checker |
| `tools/soak.sh 60` | An hour of use: memory, handles and processor time must not grow |
| `tools/measure.mjs 7 native=… electron=…` | Start, memory and size of both apps, in turn |
| `tools/release.ps1` | Builds, tests, packs and signs a release. It uploads nothing |

Three kinds of proof that it behaves like the original: `tests/vectors.mjs` asks the rules of both the same questions,
`tests/wiring.mjs` checks that whatever a page of the Electron app uses, a page here uses too.
`tests/parity.mjs` sends the same calls to both backends and compares every answer and every file, and the page scripts
read the finished window.

After a crash: `tools/crash.py FILE.dmp` says where, `tools/where.py` turns that into a line of code.
