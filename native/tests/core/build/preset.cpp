// Preset keys and values.
#include "build/support.h"

#include "build/fixes.h"

using std::string;
using std::vector;
using std::wstring;

void testPreset() {
  using namespace core::deploy;
  Fixture f = makeFixture(L"preset", 9961);
  const core::Core core = makeCore(f);
  const Json recipe = testRecipe();
  // In range passes; a bad key, type or range fails with the key named.
  {
    check(validatePresetValue(recipe, "ctx-size", Json(8192)).ok, "preset: int ok");
    check(!validatePresetValue(recipe, "ctx-size", Json(1000000)).ok, "preset: cap enforced");
    check(!validatePresetValue(recipe, "nope", Json(1)).ok, "preset: unknown key");
    check(!validatePresetValue(recipe, "ctx-size", Json(8192.5)).ok, "preset: int only");
    check(!validatePresetValue(recipe, "ubatch-size", Json(100)).ok, "preset: enum enforced");
    check(validatePresetValue(recipe, "ubatch-size", Json(512)).ok, "preset: enum number ok");
    check(validatePresetValue(recipe, "flash-attn", Json("on")).ok, "preset: enum string ok");
    check(!validatePresetValue(recipe, "flash-attn", Json("maybe")).ok, "preset: enum string rejected");
    check(!validatePresetValue(recipe, "spec-type", Json("draft-mtp")).ok, "preset: draft needs a draft file");
    Json withDraft = recipe;
    Json files = withDraft["files"];
    files.push(Json::object({{"role", "draft"},
                             {"repo", "org/D"},
                             {"path", "d.gguf"},
                             {"saveAs", "d.gguf"},
                             {"size", 1},
                             {"sha256", string(64, 'c')}}));
    withDraft.set("files", files);
    check(validatePresetValue(withDraft, "spec-type", Json("draft-mtp")).ok, "preset: draft with draft ok");
  }
  // What was changed on this PC is named in a failed check, and is the first thing to put back.
  {
    const Fixture own = makeFixture(L"preset-changed", 9961);
    const core::Core pc = makeCore(own);
    check(changedNote(pc, "test-recipe").empty(), "preset: nothing changed, nothing said");
    const wstring file = os::join(own.repo, L"config\\overrides.json");
    put(file, R"({"test-recipe":{"ctx-size":16384,"temp":1.4,"ubatch-size":512}})");
    // temp is the user's alone, and the recipe has no ubatch-size to go back to.
    const string note = changedNote(pc, "test-recipe");
    check(note == "Settings changed on this PC: ctx-size 16384 (recipe: 8192).", "preset: " + note);
    const Json report = Json::object({{"gates", Json::array({Json::object({{"id", "load"}, {"status", "fail"},
        {"detail", "Load failed after 9.0 s: out of memory " + note}})})}});
    const MatchedFixes found = matchFixes(report, {});
    check(found.fixes.size() == 5 && found.fixes[0].id == "load-revert-keys", "preset: the first suspect");
    const ResolvedSteps steps = resolveSteps(found.fixes[0], recipe, getPreset(pc, "test-recipe")["overrides"]);
    check(steps.steps.size() == 2 && steps.steps[0].args["key"].string() == "ctx-size"
        && steps.steps[0].args["value"].integer() == 8192 && steps.steps[1].tool == "start_router", "preset: put back");
    check(matchFixes(report, {{"load-revert-keys", "x"}}).fixes[0].id == "load-halve-ctx", "preset: once only");
    put(file, "[");
    check(changedNote(pc, "test-recipe").empty(), "preset: a broken file says nothing here");
  }
  // A change journals before writing; validation leaves the file alone; same value is a no-op.
  {
    const Json first = setPresetValue(core, "test-recipe", "ubatch-size", Json(1024));
    check(first["ok"].boolean() && first["detail"].string().find("1024") != string::npos, "preset: set writes");
    const vector<Json> entries = readJournal(core);
    check(!entries.empty() && entries.back()["tool"].string() == "set_preset_value" &&
              entries.back()["result"].string() == "ok",
          "preset: set journaled");
    const Json same = setPresetValue(core, "test-recipe", "ubatch-size", Json(1024));
    check(same["detail"].string().find("already") != string::npos, "preset: same value noop");
    bool failed = false;
    try {
      setPresetValue(core, "test-recipe", "ctx-size", Json(9999999));
    } catch (...) {
      failed = true;
    }
    check(failed, "preset: bad value throws");
    string text;
    os::readFile(os::join(f.repo, L"config\\overrides.json"), text, 1 << 20);
    check(text.find("1024") != string::npos && text.find("\"ctx-size\": 9999999") == string::npos,
          "preset: file has only the good value");
    check(getPreset(core, "test-recipe")["overrides"]["ubatch-size"].integer() == 1024, "preset: get shows overrides");
  }
  // The user's own keys are shown.
  {
    put(os::join(f.repo, L"config\\overrides.json"), "{\"test-recipe\": {\"temp\": 1.4}}");
    check(getPreset(core, "test-recipe")["overrides"]["temp"].number() == 1.4, "preset: user key shown");
  }
}
