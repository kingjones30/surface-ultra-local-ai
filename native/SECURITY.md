# Threat model of the native app

What could go wrong, what stops it, and the test that proves the stop works. `tools/test.sh` runs all of them.
A row without a test says so.

## What is worth protecting

| | Where it is |
|---|---|
| The user's chats, documents and voice | In the app's data folder, on this PC only, unless the user turns on outside models (threat 23). There is no telemetry and no account. |
| The user's Windows account | The app runs as this user, never as administrator, and installs for this account only. |
| GitHub Copilot's settings and sign-in | In Copilot's own files. The app changes one list in them, and the change can be taken back. |
| The app itself and the scripts it runs | In the app's folder, which this user can write to. |

## Who might attack

A website the user visits. A downloaded document, picture or model. Someone on the network. Another account on the same
PC. A planted file in Downloads. A manipulated update. A model that was talked into asking for something harmful.

**Not covered:** a program that already runs as this user with full rights. It can read the same files as the app, so no
app can keep it out. The checks below still notice changed scripts and refuse them.

## The threats

| # | Threat | What stops it | Proof |
|---|---|---|---|
| 1 | A document or picture takes over the program that reads it | It is read by a second process in an AppContainer: no files, no network, no registry, no other programs, no clipboard, a memory limit and a time limit. The part of Windows' kernel that manages windows is closed to it. It gets the bytes through a pipe and gives text back. PDF files are read by our own code (`core/pdf`), not by a library of Windows; pictures in them are not opened. | `sandbox_test` makes the reader try each of these, and crash, hang and flood, also while other programs register or remove the container. `docs_test` reads plain and protected PDF files through it |
| 2 | Broken data crashes a reader, writes outside its memory or keeps it busy for ever | Bounds on every size, depth and count. Text patterns are matched by our own matcher, whose time grows with the length of the text and never faster. The readers of JSON, ZIP, file names, text, addresses, engine answers, tool calls, the way out, patterns and PDF files are run on random data with the address checker. | `tools/fuzz.sh`, ten minutes per reader (2026-12-30: 0.04 to 13 million inputs each, nothing found), `core_test patterns` (compared with a second matcher 66,000 times), `pdf_test hostile` (loops, bombs, 12,000 damaged files) |
| 3 | A web page is drawn inside the app and runs code | There is no web view and no script engine. Text from a model is drawn as text; links open in the browser only after their address is checked. | `ship.mjs` (which libraries are linked), `logic_test` (links) |
| 4 | A script or a recipe is exchanged on disk | The program holds the SHA-256 of all its files, and its signature covers that list. All files are compared at every start. Before a script runs, everything it can read (scripts, recipes, services, patches) is compared again and kept open, so nothing can be exchanged in between. A changed file is restored or refused, and only a shipped script runs. At sign-in Windows starts this program, which does the same, and not a script. | `state_test`, `watch_test` ("a changed script is refused") |
| 5 | A wrong program starts because of its name | Windows' own tools start by their full path. The current folder is never searched. Arguments are passed as a list and quoted by one tested function. | `core_test` (3,000 command lines read back) |
| 6 | A child process learns a token | Variables whose name looks like a credential's are removed from its environment, and it inherits only its own output. | `core_test` |
| 7 | A library is planted beside the program, in Downloads or on a share | Libraries come from System32 only, both the linked ones and those loaded later. Remote libraries are off. | `guard_test`, `ship.mjs` |
| 8 | An overwritten pointer leads to foreign code | Control flow guard, signed return addresses, random addresses, no memory that is both writable and executable, the heap ends the program when it is damaged. | `guard_test` reads them from the running program, `ship.mjs` from the file |
| 9 | A false update | The update must be signed by the publisher, be the version it was offered as, and be newer. It is checked after the download and again just before it starts, while the file is held open. | `core_test`, `setup_test`. The signature of a real release: see "Open" |
| 10 | An update breaks the app | The new version is unpacked beside the old one and must pass its own check. Then it has to draw its first picture: in its window, or unseen when the update is installed at closing. If it does not, the old one returns, and that version is not offered again. | `setup_test`, also cut off in the middle of the exchange |
| 11 | A download is changed on the way or at its source | HTTPS to GitHub and Hugging Face only, also after a redirect. Size and SHA-256 come from the signed catalog; a file that differs is deleted. | `core_test` |
| 12 | A name in an archive or a catalog leads out of its folder | Names are checked before they become paths. Links and junctions are not followed when files are written or deleted. | `core_test` ("nothing was written outside", "a listing does not follow a junction") |
| 13 | Another program takes the engine's port | The app talks to 127.0.0.1 only, and first asks Windows whose program listens there. It says nothing to another account's program. | `guard_test`, also against a service of Windows itself |
| 14 | A website uses the local engine | The engine answers 403 to requests from web pages and to foreign host names. The app never changes that. | `tests/engine-web.mjs PORT` asks a running engine as a web page would. 2026-12-30: refused, and no permission in any answer |
| 15 | The app deletes the wrong file | Only files the app knows, inside its models folder, after resolving links. Deleting models asks first. | `library_test`, `core_test` |
| 16 | A token ends up in a log or a report | Every line is searched for tokens and key assignments before it is kept or shown. | `logic_test`, `core_test` (every kind of GitHub token) |
| 17 | A stored secret is read by another account | It is encrypted by Windows for this user (DPAPI). | `core_test` |
| 18 | GitHub's Copilot program, or the model behind it, does harm while it repairs a build | The program must carry GitHub's signature. It runs in a container of its own and sees one folder: its own. Its only way out is a pipe to this app, which lets through GitHub's addresses for Copilot, or one model on this PC and then nothing else. There is no switch to run it without the container. A model on this PC needs no sign-in, and none is handed over. Programs outside, of any account, cannot reach into the container. | `contain_test` (tries files, programs, ports, pipes and the network from inside, knocks from outside, also with GitHub's real program), `tools/fuzz.sh` targets `egress` and `mcp` |
| 19 | A model asks for something harmful in Build mode | It has fourteen tools and no other: no shell, no files, no addresses. Each call is checked against a list of names, types and ranges. It can change a dozen settings within fixed limits, and pin a file only from the same publisher. Every change is written to a journal first and undone when the build fails. It cannot undo what earlier builds did, stop the router it runs on, or touch Copilot when the user said no. | `build_test`, `copilot_test` |
| 20 | Settings or chats are lost in a crash | Files are written beside the old one and then exchanged. If a chat cannot be written, the app says so and asks before it closes. What cannot be read is kept as a copy, up to nine of them, never overwritten. | `state_test`, `library_test` |
| 21 | A key for an outside model leaks | It is typed into a box that shows dots, is never copied, and is a secret to screen readers too. It goes to the script on standard input, so it is in no command line, settings file or log, and into Windows Credential Manager for this user. No page can read it back. Programs that run as the same user can. | `ui_test`, `tests/parity.mjs routing`, `tests/window/pages/routing.txt` |
| 22 | A key or a chat goes to the wrong address | A saved key belongs to one scheme, host and port. Plain http only to this PC, or to a home network when the user allows it. 127.0.0.1 in disguise, look-alike letters, names and passwords in an address are refused. | `logic_test` |
| 23 | A chat leaves the PC although the user did not want that | Off until the user turns it on and says what may go. The server checks the rules again for each question; a file of rules that cannot be read means that nothing leaves. A never list, a search for keys and passwords, limits for money and questions. Whether a question fits a description is judged by a model, which can be wrong: the page says so. | `logic_test`, `tests/parity.mjs routing`, `scripts/tests/test_auto_outside.py` |

## Rules that keep it so

- No package from outside is part of the program. The one library that is not ours is Windows.
- Warnings are errors, and the compiler's deep analysis (`SU_ANALYZE=1 tools\make.cmd`) has no finding.
- Every script starts through `Core::script` or `Core::python`. Every connection goes through `core/net` or
  `engine/loopback`. A new way in or out belongs in one of these, with a row in the table above.
- `tests/ship.mjs` reads the finished installer: no key, no path of the PC it was built on, no file without a fingerprint.

## Open

- An unsigned build checks updates in the same way, but nobody vouches for the first installation. The first signed
  release has to be installed and updated once by hand.
- The scripts are PowerShell and Python that the Electron app also uses. They are checked for changes, and their
  arguments are limited, but they run with the user's rights.
