# Adding a feature to the core

The core is everything the app can do, without a window. A page asks it by name (`core->call("models:download", {id}, …)`),
so every action can be listed, tested and run from the command line.

One feature is one file, `core/<feature>.cpp`, that ends with `void add<Feature>(Core& c)` and adds its calls there. Rules that
need no file, clock or network go to `core/<feature>_rules.h/.cpp`, where they are tested with plain values. Good examples to
read first: `system.cpp` (small) and `models.cpp` (downloads).

## Rules

- **Answers.** Something that can go wrong in normal use answers `{ok: false, error: "words for the user"}`. A wrong argument
  calls `fail("…")`.
- **Threads.** A call runs on a background thread and may take its time. Data that several calls share needs a mutex. A long
  job takes an `os::Cancel` and is known to `core.tracked`, so quitting the app ends it.
- **News.** `c.push("channel", json)` for the page, `c.log(line)` for the Logs drawer.
- **Dialogs and the clipboard** belong to the window. A call gets the chosen path and checks it with `paths::userFile`.
- **Ways out.** `loopback_http` for programs on this PC, `net::send` for the internet, `process::run` for programs (arguments
  are a list, never one text), `c.script` for the app's own scripts. There is no other one; `tests/layers.mjs` looks.
- **Files.** `os::writeFile` writes a file whole or not at all.
- **Folders.** `c.places.data` is the user's data, `c.places.repo` the working copy (scripts, recipes, config, logs),
  `c.places.local` holds the engine, `c.places.install` the program.
- **Nothing from outside is trusted.** Files, answers of servers and arguments are checked for type, size and range first. A
  reader of such data gets a target in `tests/fuzz/fuzz.cpp`; text patterns are matched with `Pattern`, which always ends.
- **Code.** C++20, warnings are errors, no `new` or `delete`, no code from outside, 120 columns. A comment says why, not what.

## Trying it

`tools/check.sh` compiles, `tools/test.sh` runs every test without a window (under a minute). `core_ask` answers calls as
lines of JSON; it needs the folders `SU_INSTALL`, `SU_DATA`, `SU_REPO` and `SU_LOCAL`:

    echo {"id":1,"call":"system:info","args":[]} | .build\core_ask.exe
