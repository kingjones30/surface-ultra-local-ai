# How a page is made

The pattern is `check.cpp` (small) and `engine.cpp` (cards, two columns, a dialog, work with progress). A page is one
file `app/<id>.cpp` with one class derived from `Page` (`page.h`) in an anonymous namespace and one maker
`std::unique_ptr<Page> make<Id>(App& a)` at its end, listed in `pages.cpp`.

- **What it shows and says** is the web page `../app/src/features/<name>/*.tsx` with its CSS: the same parts, order,
  wording, sizes, colours, states (empty, loading, failed, done) and rules for what is disabled. The wording comes from
  the generated `copy::<name>` (`.build/gen/` after a build, made from each feature's `copy.ts`); do not type a
  sentence again that is there. A sentence that is only in the `.tsx` is typed here.
- **What it does** goes through `a.s.core->call("channel", {arguments}, [this](const Json& v, const string& error) {...})`.
  The answer comes later on the window's thread. `error` is not empty when the call failed: show it. End with
  `a.u.again()`. The channels are those of the web page (`invoke('channel', ...)`), same arguments, same answers. News
  (`on('channel', ...)`) arrive in `pushed()`. A page never opens files, starts programs, uses the network or waits.
- **Dialogs** for files and folders: `sys::post([this] { sys::fileDialog(...) })`, as in `engine.cpp`, and then the call
  with the chosen path as an argument (`library:pick`, `library:import`, `npu:pickZip`, `docs:add`, ... take it).
  Asking back: `a.modal(...)` or `a.drawer(...)` (see `models.cpp`, `settings.cpp`).
- **Drawing** is `ui::Flow` (`ui/flow.h`, read its top) and, where a part has its own shape, `ui::Ui` (`ui/ui.h`) and
  `ui::Canvas`. Colours only from `*a.u.t` (light and dark). `draw()` runs for every picture: no parsing, no copying of
  large lists; prepare them when the data arrives. Something that moves asks for the next picture with `a.u.after(ms)`.
- **Everybody can use it**: each control has a name that says what it does (two "Delete" buttons on one page are
  "Delete NAME" for a screen reader: `ButtonStyle.say`, or `touch`), each heading is a `heading()`, a state is never only
  a colour. An `Id` is made from what a thing is, not from its place: `hashOn("library-delete", hash(file))`.
- **Style**: lines up to 120 columns, one statement per line, names that say what a thing is, comments only for a why.
  No `new`/`delete`, no raw owning pointers, no `reinterpret_cast`, no globals. Small functions, one per part of the page.
- **Test**: `tests/window/pages/<id>.txt` is a script for `tests/window/drive.cpp` (its top lists the commands). It opens
  the page, waits for its parts, uses every control that is harmless and ends with `audit`. Run it with
  `bash tools/drive.sh tests/window/pages/<id>.txt FOLDER` (FOLDER: a data folder of its own; look at the pictures it makes).
