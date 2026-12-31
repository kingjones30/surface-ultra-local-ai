// The words the local agent loop sends the builder model.
#include "build/agent_prompt.h"

#include "build/agent_tools.h"
#include "build/gates_common.h"

namespace core {
namespace deploy {

using std::string;
using std::vector;

namespace {

const char* kServer = "super-ultra-builder";

// Where to stop instead of acting. Kept out of the shared Copilot prompt so it guides only the local agent loop,
// which shares this system prompt. Short on purpose: the prompt cache reuses it, so it costs tokens once per build.
const char* kStopRules =
    "Stop and tell the user what to do instead of acting when the problem is outside what the tools can change:\n"
    "no disk space left, the port belongs to a program this repo did not start, the router fails in a way no preset\n"
    "explains, or your own tool call failed the quality check. After an action answers with a failure twice, stop "
    "and\n"
    "report instead of trying a third time.";

// What to look at and what to try when a gate fails. Starting points, not a script: the model decides from the gate
// detail, the logs and check_pc, within the tools and preset keys it has.
const char* kTroubleshooting =
    "When something does not work\n"
    "These are starting points, not a script. Read the failing gate's detail, call read_log with source \"router\" "
    "(and \"builder\" when a tool itself failed), call check_pc, then decide. Try the fix the evidence points to "
    "first, in any order. If a change makes a gate worse, set that key back to its catalog value before you try "
    "something else.\n"
    "- Engine: check_pc reports engineFound, engineVersion and engineProblem. If the engine is missing or does not "
    "start, no tool can fix it: stop. If engineProblem names Smart App Control (exit code 0xC0E90002), tell the user "
    "to open Windows Security › App & browser control › Smart App Control, choose Off, then start the build again; "
    "downloading the engine again does not help. Otherwise tell the user to open Engine in Super Ultra and click "
    "Download.\n"
    "- A gate whose measured.setupStep is set means the build stopped at that step (download_recipe or start_router) "
    "before any gate ran; its detail is the step's own output.\n"
    "- files gate, or download_recipe failed:\n"
    "  - \"HTTP 401\", \"403\", \"404\" or \"410\", \"moved or removed\", or \"SHA-256 mismatch\": the publisher "
    "moved, replaced or removed a file. Call check_recipe_files. For each file it marks canPin, call use_recipe_file, "
    "then download_recipe, start_router and run_gates. A file that is gone with no replacement, or from an untrusted "
    "publisher: stop and tell the user the recipe needs an update (Super Ultra fetches corrected recipes when it "
    "starts).\n"
    "  - \"no data arrived\", \"connection\", \"curl exit\": the network dropped. Call download_recipe once more (it "
    "resumes partial files). If it fails the same way, stop: the user must check the internet connection.\n"
    "  - Not enough disk space: stop and tell the user how much is free (check_pc freeDiskGB) and how much the "
    "recipe needs.\n"
    "  - A file missing or partial with no error: call download_recipe. It resumes partial files and checks every "
    "SHA-256.\n"
    "- router gate, or start_router failed: read the gate detail, the start_router detail and the router log.\n"
    "  - \"It is in config/local-models.ini, so the running router has an older copy\": call start_router (it asks "
    "the router to reload). If the recipe is still not listed, call start_router with restart true.\n"
    "  - \"It is not in config/local-models.ini\": a file is missing (fix the files gate) or this PC's memory fit "
    "left the recipe out (\"Leaving out <recipe>\" in the start_router detail): lower ctx-size (131072, then 65536, "
    "then 32768) and call start_router again.\n"
    "  - The port is held by a router this app did not start: stop and tell the user. Do not try other ports.\n"
    "  - The router does not start: the router log names the reason (often the engine, see Engine above).\n"
    "- any gate whose detail says \"Settings changed on this PC\": the recipe passes with its own values, so first set "
    "each key named there back to the value after \"recipe:\" (set_preset_value), then start_router and run_gates.\n"
    "- load gate (state failed, or a timeout): find the reason in the router log.\n"
    "  - Out of memory (\"out of memory\", \"cudaMalloc failed\", \"failed to allocate\", \"unable to allocate\"): "
    "compare the recipe's Memory with check_pc modelBudgetGB. Lower ctx-size first (halve it, not below 32768), then "
    "ubatch-size 512, then cache-type-k and cache-type-v q8_0, and last spec-type none (it drops the draft model, so "
    "generation is slower).\n"
    "  - The draft or MTP head fails (\"draft\", \"mtp\", \"spec\", a vocabulary mismatch): set spec-type none to "
    "confirm the main model loads, then try another spec-type value.\n"
    "  - \"unknown argument\", \"invalid value\", or an unsupported tensor type: the engine is older than the preset "
    "needs. Set the keys you changed back to the catalog values. If the catalog preset itself is refused, stop and "
    "report engineVersion.\n"
    "  - The first load of a large file can time out on a slow disk: call load_model once more before you change "
    "settings.\n"
    "  - Flash attention errors: set flash-attn off.\n"
    "- chat or long-answer gate: if the router log shows the server exited or ran out of memory, treat it as a load "
    "failure.\n"
    "- prompt-cache gate: turn 2 must reuse the prompt of turn 1, and caching stays on. Try cache-type-k and "
    "cache-type-v f16, and make sure ctx-size is not below the prompt size.\n"
    "- speed gate: try spec-draft-n-max one step above and below the catalog value, ubatch-size 1024 or 2048, and "
    "flash-attn on. Never trade answer quality for speed.\n"
    "- quality gate: sampling settings are not yours to change.\n"
    "  - The image check fails (the vision text is wrong or empty, for example \"HERON 024\"): the image got too "
    "few tokens to read small text. Set image-min-tokens 1024, call start_router, then run_gates; if it still "
    "misreads, try 2048.\n"
    "  - If only the tool-call check fails, report it with the gate detail.\n"
    "- copilot gate: call register_copilot (it closes the GitHub Copilot app, registers the recipe, and opens "
    "Copilot again), then run_gates. If it says Copilot did not close, stop and tell the user to quit Copilot fully "
    "(also from the system tray) and run the build again.\n"
    "- When the fix is outside your tools (the engine, the NVIDIA driver, disk space, the network, an open app), "
    "stop and say in one plain sentence what the user must do.";

string catalogSummary(const Json& recipe) {
  string files;
  if (recipe["files"].is(Json::Array)) {
    for (const Json& file : recipe["files"].items()) {
      if (!files.empty()) files += "\n";
      files += file["role"].string() + ": " + file["saveAs"].string() + " (" +
               std::to_string(static_cast<long long>(file["size"].number(0))) + " bytes)";
    }
  }
  const string highlight = recipe["highlight"].string();
  const Json& copilot = recipe["copilot"];
  return "Id: " + recipe["id"].string() + "\nTitle: " + recipe["title"].string() +
         "\nFamily: " + recipe["family"].string() + "\nSummary: " + recipe["summary"].string() +
         (highlight.empty() ? "" : "\nHighlight (from the catalog): " + highlight) + "\nMemory: " +
         round1(recipe["memoryGB"].number(0)) + " GB\nCopilot display name: " +
         copilot["name"].string() + "\nVision: " + (copilot["vision"].boolean(false) ? "yes" : "no") +
         "\nMax prompt tokens: " + std::to_string(static_cast<long long>(copilot["maxPromptTokens"].number(0))) +
         "\nCatalog preset: " + recipe["preset"].dump() + "\nFiles:\n" + files;
}

string presetKeyLines() {
  string lines;
  for (const PresetRuleDesc& rule : presetRules()) {
    if (!lines.empty()) lines += "\n";
    lines += "- " + rule.key + ": ";
    if (rule.isInt) {
      lines += "integer from " + std::to_string(rule.min) + " to " + std::to_string(rule.max);
    } else {
      string values;
      for (const string& value : rule.values) {
        if (!values.empty()) values += ", ";
        values += value;
      }
      lines += "one of " + values;
    }
  }
  return lines;
}

}  // namespace

vector<string> agentToolNames() {
  return {"check_pc",        "list_recipes", "download_recipe", "start_router",     "stop_router",
          "load_model",      "get_preset",   "set_preset_value", "run_gates",       "register_copilot",
          "read_log",        "rollback",     "check_recipe_files", "use_recipe_file"};
}

string availableToolsArgument() {
  string out;
  for (const string& name : agentToolNames()) {
    if (!out.empty()) out += ",";
    out += "mcp:" + string(kServer) + "-" + name;
  }
  return out;
}

string buildPromptCore(const Json& recipe, const string& reportText) {
  const vector<string> names = agentToolNames();
  string tools;
  for (const string& name : names) {
    if (!tools.empty()) tools += ", ";
    tools += name;
  }
  return "Set up the local recipe \"" + recipe["id"].string() + "\" on this PC.\nYou can act only by calling tools "
         "on the MCP server " + kServer +
         ".\n"
         "You have no shell, no file tools, and no other MCP server.\n"
         "\nRecipe\n" +
         catalogSummary(recipe) + "\n\nFailing gate report\n" + reportText +
         "\nRules\n- Use only these " +
         string(kServer) + " tools: " + tools +
         ".\n"
         "- Call get_preset before you change anything, so you see the catalog preset and the current overrides.\n"
         "- Change one preset setting at a time, so each run_gates shows what that change did. When the log clearly "
         "points to two related settings (for example both cache types), you may change both, and say why.\n"
         "- Call run_gates after each change.\n"
         "- Stop when all gates pass, when you have no further safe idea, or when the fix is outside your tools. "
         "Then say in one plain sentence what is left.\n"
         "- Never claim success yourself. Only the harness runGates() measurement decides that a gate passed.\n"
         "\n" +
         kTroubleshooting +
         "\n\nAllowed preset keys\n" + presetKeyLines() +
         "\n\nAny other preset key is rejected. Do not change a key that is not in that list.";
}

string buildAgentSystem(const Json& recipe) {
  return buildPromptCore(
             recipe,
             "Not measured. This is a dry run. When a gate fails, this section is the GateReport JSON from "
             "runGates().\n") +
         "\n\n" + kStopRules;
}

string buildCopilotPrompt(const Json& recipe, const Json& report) {
  return buildPromptCore(recipe, report.dump(2) + "\n");
}

string buildAgentUser(const Json& report, long long turnsLeft) {
  return "The harness measured this failing report. Fix it with the tools, then call run_gates.\n" +
         report.dump(2) + "\n\nYou have " + std::to_string(turnsLeft) +
         " tool turns left this attempt.\n"
         "When every gate passes, or when no safe tool can help, stop calling tools and say in one plain sentence "
         "what is left.";
}

}  // namespace deploy
}  // namespace core
