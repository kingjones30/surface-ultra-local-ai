# When the app is complete

Each line has a check that a second engineer can run. Nothing counts as done by being written: `done` stands only where
the check was run on the version it names. `tools/test.sh` runs every check without a window, `tools/pages.sh` those with.

| # | Requirement | Check | State |
|---|---|---|---|
| 1 | One program. No web view, no Node, no package from outside; at run time only libraries that are part of Windows | `tests/ship.mjs` reads the libraries of every shipped program and the list of shipped files | done, 2026-12-31 |
| 2 | Every page and every call of the Electron app, drawn and answered in C++ | `tests/parity.mjs` asks both apps the same questions; `tests/wiring.mjs`: whatever a page uses there, a page uses here; `tests/window/pages` uses every page like a person | done, 2026-12-31 |
| 3 | A written threat model; each threat names the test that proves its defence | [SECURITY.md](SECURITY.md), 23 threats | done, 2026-12-31 |
| 4 | Windows' defences are on: control flow guard, signed return addresses, no remote or low-trust libraries, libraries from System32 only | `guard_test` reads them from the running program, `tests/ship.mjs` from the files | done, 2026-12-31 |
| 5 | Files from outside (PDF, Word, web pages) are read by a process that can do nothing else | `sandbox_test` tries to break out, `docs_test` reads documents through it; `pdf_test` asks the PDF reader everything the format allows | done, 2026-12-31 |
| 6 | The program vouches for every file its scripts can read; a changed one is put back or refused, also at sign-in | `state_test scripts`, `state_test sign-in` | done, 2026-12-31 |
| 7 | Readers of outside data survive broken input | `tools/fuzz.sh 600`, with the address checker | done, 2026-12-30; again on 2026-12-31 with the Router's readers, 100 seconds each |
| 8 | Screen readers, keyboard only, high contrast, larger text, less motion | the page scripts read and press everything through Windows' accessibility interface and end with `audit`; `SU_LOOKS="contrast calm large"` for the rest | done, 2026-12-30 |
| 9 | The sources stand alone: without an edition they compile, pass their tests and name nothing that was left out | `tools/public.sh` | done, 2026-12-31 |
| 10 | Install, update, go back, remove. An update is taken only from the right signer and only forwards | `setup_test`, also cut off in the middle | done, 2026-12-30: installed, updated with the app open (1.8 s), removed (0.9 s) and installed again on a real PC; what it shares with the Electron app was untouched. Open: an update taken from GitHub, which needs a signed release |
| 11 | Failures say what happened and lose nothing: no network, a disk that takes nothing more, a broken file, a dead engine, a killed program | `core_test net`, `core_test download`, `state_test full`, `state_test settings`, `state_test engine`, `copilot_test`, `setup_test` | done, 2026-12-30 |
| 12 | No leak and no idle work: memory, handles and processor time while it is used and while it waits | `tools/soak.sh 60` | done, 2026-12-30: 71 rounds in 60 minutes without a failure; memory 27 to 24 MB, handles 616 to 632, then 4.7 ms of processor time per second |
| 13 | Better than the Electron app in every number we publish, measured in turn on the same PC | `tools/measure.mjs`; the numbers are in [README.md](README.md) | done, 2026-12-31 |
| 14 | Code that reads well: 120 columns, warnings are errors, no finding of the compiler's analysis, layers kept apart | `tools/check.sh`, `SU_ANALYZE=1 tools\make.cmd`, `tests/layers.mjs` | done, 2026-12-30 |
| 15 | Read by someone else, and every serious finding closed | Three looks on 2026-12-30. First: 25 findings, 16 faults fixed, 9 judged to be none. Second: 12, all handled. PDF reader: 8, of which 4 were faults and are fixed | done, 2026-12-30 |
| 16 | Words can be read in every skin and with any three colours a user picks; the panel beside the clock shows what runs, swaps it, keeps it loaded, unloads it or puts it on ice | `ui_test` works out all 17 skins and more than 20,000 random colours; `tests/window/pages/settings.txt` and `tray.txt` use both | done, 2026-12-31 |

## Rules for the code

- `core/` has no window code, `ui/` knows no page, `app/` never touches the network or the disk itself, and an edition
  (`../*/edition.cmake`) is the only folder that names an engine of its own. `tests/layers.mjs` checks this.
- Slow work never runs on the window's thread. Every wait can be cancelled.
- A new way in or out of the program gets a row in SECURITY.md and a test.
