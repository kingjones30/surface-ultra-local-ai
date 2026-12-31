// Voice and search, the AI services on this PC: their files and health, speech, transcription, re-ranking and voices.
#include <windows.h>
#include <shellapi.h>

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>

#include "core.h"
#include "logic.h"
#include "loopback.h"

using std::map;
using std::string;
using std::vector;
using std::wstring;

namespace core {

namespace voice {

// ---- pure readers (ts/lib/npu.ts): what the step list means, from files that are actually present

struct NpuFileState {
  bool tensorRtUnpacked = false, venvPresent = false, weightsPresent = false, compiledPresent = false;
};
struct NpuStep {
  string id, title, detail;
  bool done = false, current = false;
};
struct NpuSteps {
  vector<NpuStep> steps;
  bool allDone = false;
};
NpuSteps computeNpuSteps(const NpuFileState* files, bool preview, bool hasZip);
struct SetupProgress {
  long step = 0, total = 7, pct = 0;
  string label;
  bool done = false;
};
SetupProgress parseSetupProgress(const vector<string>& lines);
const char* kSupertonicModel = "supertonic-3";
string voicesPath();

}  // namespace voice

namespace voice {

namespace {

const char* kTensorRtUrl = "https://developer.nvidia.com/tensorrt/download";

NpuSteps computeNpuStepsImpl(const NpuFileState* files, bool preview, bool hasZip) {
  const bool known = !preview && files != nullptr;
  const bool tensorRtDone = known && files->tensorRtUnpacked;
  const bool setupDone = known && files->venvPresent && files->weightsPresent && files->compiledPresent;
  NpuSteps out;
  out.allDone = known && tensorRtDone && setupDone;
  vector<string> missing;
  if (known && !files->venvPresent) missing.push_back("Python environment");
  if (known && !files->weightsPresent) missing.push_back("model weights");
  if (known && !files->compiledPresent) missing.push_back("compiled NPU files");
  string setupDetail = "Downloads several GB of models and compiles the NPU files once \xE2\x80\x94 this "
                         "takes a while.";
  if (!known)
    setupDetail = "Unavailable in preview";
  else if (setupDone)
    setupDetail = "Python environment, model weights and compiled NPU files are present.";
  else if (!missing.empty()) {
    setupDetail = "Still to do: ";
    for (size_t i = 0; i < missing.size(); i++) setupDetail += (i ? ", " : "") + missing[i];
    setupDetail += ".";
  }
  out.steps = {
      {"tensorrt", "Get NVIDIA TensorRT",
       !known ? "Unavailable in preview"
               : tensorRtDone ? "TensorRT is unpacked (compiler DLL and Python wheel in bin\\tensorrt)."
                              : hasZip ? "Zip chosen \xE2\x80\x94 it is unpacked by the next step."
                                       : "Download the zip from NVIDIA, then choose it below.",
       tensorRtDone, !tensorRtDone},
      {"setup", "Set up the NPU", setupDetail, setupDone, tensorRtDone && !setupDone},
      {"done", "Done",
       out.allDone ? "The NPU is set up. Start the services below."
                   : "Finishes when the files above are all present.",
       out.allDone, out.allDone},
  };
  return out;
}

const char* kStepLabels[] = {"Checking this PC",        "NVIDIA TensorRT", "Unpacking the NPU compiler",
                             "cuDLA runtime",           "Python environment",    "Model weights",
                             "Compiling the NPU files"};

}  // namespace

NpuSteps computeNpuSteps(const NpuFileState* files, bool preview, bool hasZip) {
  return computeNpuStepsImpl(files, preview, hasZip);
}

SetupProgress parseSetupProgress(const vector<string>& lines) {
  SetupProgress out;
  long step = 0;
  for (const string& line : lines) {
    const string t = app::trim(line);
    if (t.starts_with("Done.")) {
      out.done = true;
    } else if (t.size() > 2 && t[0] >= '1' && t[0] <= '7' && t[1] == '.' &&
               (t[2] == ' ' || t[2] == '\t' || t[2] == '\r' || t[2] == '\n')) {
      const long digit = static_cast<long>(t[0] - '0');
      if (digit > step) step = digit;
    }
  }
  if (out.done) {
    out.step = out.total;
    out.pct = 100;
    out.label = "Done";
    return out;
  }
  if (step == 0) {
    out.label = "Waiting to start";
    return out;
  }
  out.step = step;
  out.pct = static_cast<long>(std::llround(step * 100.0 / out.total));
  out.label = kStepLabels[step - 1];
  return out;
}

string voicesPath() { return "/v1/audio/voices?model=supertonic-3"; }

namespace {

bool asciiWord(char c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
}

// In UTF-16 units, as the limit is meant in both editions; malformed bytes count as one each.
size_t utf16Units(const string& s) {
  size_t n = 0;
  for (size_t i = 0; i < s.size();) {
    const unsigned char c = s[i];
    if (c < 0x80) {
      n++;
      i++;
    } else if (c < 0xC0) {
      n++;
      i++;
    } else if (c < 0xE0) {
      n++;
      i += 2;
    } else if (c < 0xF0) {
      n++;
      i += 3;
    } else {
      n += 2;
      i += 4;
    }
  }
  return n;
}

bool voiceOk(const string& v) {
  if (v.empty() || v.size() > 64) return false;
  for (const char c : v) {
    if (!asciiWord(c) && c != ' ' && c != '.' && c != '-') return false;
  }
  return true;
}

bool wavOk(const string& v) {
  if (v.empty() || v.size() > 80 || v.size() < 5) return false;
  if (app::lower(v.substr(v.size() - 4)) != ".wav") return false;
  for (size_t i = 0; i + 4 < v.size(); i++) {
    if (!asciiWord(v[i]) && v[i] != '.' && v[i] != '-') return false;
  }
  return true;
}

bool base64Text(const string& s) {
  if (s.empty() || s.size() > 30000000) return false;
  for (const char c : s) {
    if (asciiWord(c) || c == '+' || c == '/' || c == '=' || c == '\r' || c == '\n') continue;
    return false;
  }
  return true;
}

string coerceString(const Json& v) {
  if (v.is(Json::String)) return v.string();
  if (v.is(Json::Number)) return app::number(v.number());
  if (v.is(Json::Bool)) return v.boolean() ? "true" : "false";
  return {};
}

Json numOrNull(const string& s) {
  if (s.empty()) return Json();
  char* end = nullptr;
  const double v = strtod(s.c_str(), &end);
  if (end == s.c_str() || !std::isfinite(v)) return Json();
  return Json(v);
}

Json numOrNull(const Json& v) {
  if (v.is(Json::Number)) return std::isfinite(v.number()) ? Json(v.number()) : Json();
  if (v.is(Json::String)) {
    const double d = app::jsNumber(v.string()).number(std::numeric_limits<double>::quiet_NaN());
    return std::isfinite(d) ? Json(d) : Json();
  }
  return Json();
}

string clipped(const string& s, size_t most) { return s.size() <= most ? s : s.substr(0, most); }

// The services' own error, or its answer trimmed to one line; detail passes through as the services wrote it.
string serviceError(int status, const string& body) {
  Json parsed;
  if (Json::parse(body, parsed)) {
    if (parsed["detail"].is(Json::String)) return parsed["detail"].string();
    if (parsed["detail"]) return parsed["detail"].dump();
  }
  const string text = app::trim(body);
  if (text.empty()) return "The services answered " + std::to_string(status) + ".";
  return app::redact("The services answered " + std::to_string(status) + ": " + clipped(text, 300));
}

Json no(const string& why) { return Json::object({{"ok", false}, {"error", why}}); }

Json healthOf(const Core& c) {
  const Core::Services v = c.services();
  HttpOptions options;
  options.timeout_ms = 4000;
  const HttpAnswer r = loopback_http("GET", v.port, "/health", {}, options);
  if (r.status != 200) {
    if (r.status == 0) {
      const string why = r.timed_out ? "timed out" : r.cancelled ? "cancelled" : "no answer";
      return Json::object(
          {{"running", false}, {"error", "Not reachable: " + why}, {"servicesPort", v.port}});
    }
    return Json::object(
        {{"running", false}, {"error", serviceError(r.status, r.body)}, {"servicesPort", v.port}});
  }
  Json body;
  if (!Json::parse(r.body, body)) {
    return Json::object({{"running", false}, {"error", "Not reachable: bad json"}, {"servicesPort", v.port}});
  }
  Json npuError;
  if (body["npu"]["error"].is(Json::String)) npuError = body["npu"]["error"].string();
  return Json::object({{"running", body["status"].string() == "ok"},
                       {"status", body["status"] ? body["status"] : Json()},
                       {"npuReady", body["npu"]["ready"].boolean()},
                       {"npuError", npuError},
                       {"npuEnabled", body["npu"]["enabled"].boolean()},
                       {"servicesPort", v.port},
                       {"raw", body}});
}

// The full TensorRT wheel (with the builder), or the cu13 bindings wheel: never dispatch or lean.
bool wheelName(const string& name, bool bindings) {
  string rest;
  if (!bindings) {
    if (!name.starts_with("tensorrt-")) return false;
    rest = name.substr(9);
  } else {
    if (!name.starts_with("tensorrt-") && !name.starts_with("tensorrt_")) return false;
    string tail = name.substr(9);
    if (!tail.starts_with("cu")) return false;
    size_t i = 2;
    while (i < tail.size() && tail[i] >= '0' && tail[i] <= '9') i++;
    if (i == 2 || i >= tail.size() || (tail[i] != '-' && tail[i] != '_')) return false;
    tail = tail.substr(i + 1);
    if (!tail.starts_with("bindings-")) return false;
    rest = tail.substr(9);
  }
  const string suffix = "-cp313-none-win_arm64.whl";
  if (rest.size() <= suffix.size() || !rest.ends_with(suffix)) return false;
  for (size_t i = 0; i + suffix.size() < rest.size() + 1 && i < rest.size() - suffix.size(); i++) {
    if (!(rest[i] >= '0' && rest[i] <= '9') && rest[i] != '.') return false;
  }
  return rest.size() > suffix.size();
}

string wheelOf(const vector<os::Entry>& entries) {
  string full, bindings;
  for (const os::Entry& entry : entries) {
    if (entry.info.folder) continue;
    const string name = app::lower(os::utf8(entry.name));
    if (wheelName(name, false))
      full = os::utf8(entry.name);
    else if (wheelName(name, true))
      bindings = os::utf8(entry.name);
  }
  return !full.empty() ? full : bindings;
}

}  // namespace

void addVoice(Core& c) {
  c.on("npu:state", [&c](const Args&) {
    const Core::Services v = c.services();
    const vector<os::Entry> tensorRt = os::list(v.tensorRt);
    map<string, bool> have;
    for (const os::Entry& entry : tensorRt) have[app::lower(os::utf8(entry.name))] = !entry.info.folder;
    const wchar_t* dlls[] = {L"nvdla_compiler.dll", L"nvinfer_11.dll", L"nvonnxparser_11.dll",
                             L"nvinfer_plugin_11.dll"};
    bool dllsPresent = true;
    for (const wchar_t* dll : dlls) {
      if (!os::isFile(os::join(v.tensorRt, dll))) dllsPresent = false;
    }
    struct Weight {
      const char* label, *slug, *marker;
    };
    const Weight weights[] = {
        {"ibm-granite/granite-speech-5.0-470m-turboctc", "ibm-granite--granite-speech-5.0-470m-turboctc",
         "model.safetensors"},
        {"Supertone/supertonic-3", "Supertone--supertonic-3", "onnx\\tts.json"},
        {"nvidia/Nemotron-3-Embed-1B-BF16", "nvidia--Nemotron-3-Embed-1B-BF16", "model.safetensors"},
        {"BAAI/bge-reranker-v2-m3", "BAAI--bge-reranker-v2-m3", "model.safetensors"},
    };
    Json listed = Json::array();
    bool weightsPresent = true;
    for (const Weight& w : weights) {
      const bool present = os::isFile(os::join(os::join(os::join(v.dir, L"weights"), os::wide(w.slug)),
                                               os::wide(w.marker)));
      if (!present) weightsPresent = false;
      listed.push(Json::object({{"label", w.label}, {"present", present}}));
    }
    const bool venvPresent = os::isFile(v.python);
    const bool compiledPresent = os::isFile(os::join(v.dir, L"cache\\services.json"));
    const wstring cudla = os::join(c.places.repo, L"bin\\cudla\\bin\\arm64\\cudla.dll");
    const string wheel = wheelOf(tensorRt);
    return Json::object({{"servicesDir", os::utf8(v.dir)},
                         {"servicesPort", v.port},
                         {"tensorRtDir", os::utf8(v.tensorRt)},
                         {"tensorRtUnpacked", dllsPresent && !wheel.empty()},
                         {"tensorRtWheel", wheel.empty() ? Json() : Json(wheel)},
                         {"cudlaPresent", os::isFile(cudla)},
                         {"venvPresent", venvPresent},
                         {"weights", listed},
                         {"weightsPresent", weightsPresent},
                         {"compiledPresent", compiledPresent}});
  });

  c.on("npu:pickZip", [&c](const Args& a) {
    if (!arg(a, 0)) return Json::object({{"ok", false}});
    const string path = arg(a, 0).string();
    if (path.empty()) return Json::object({{"ok", false}});
    const paths::Checked gate = paths::userFile(path, c.limits());
    if (!gate.ok) return Json::object({{"ok", false}, {"error", gate.error}});
    return Json::object({{"ok", true}, {"path", os::utf8(gate.path)}});
  });

  c.on("npu:openTensorRt", [](const Args&) {
    string error;
    if (process::openLink(kTensorRtUrl, error)) return Json::object({{"ok", true}});
    return Json::object({{"ok", false}, {"error", error}});
  });

  c.on("services:health", [&c](const Args&) { return healthOf(c); });

  c.on("services:speech", [&c](const Args& a) {
    const string input = arg(a, 0).is(Json::String) ? arg(a, 0).string() : "";
    const string voice = arg(a, 1).is(Json::String) ? arg(a, 1).string() : "";
    const string model = arg(a, 2).is(Json::String) ? arg(a, 2).string() : "";
    if (utf16Units(input) < 1 || utf16Units(input) > 8000) return no("That speech request was not valid.");
    if (!voice.empty() && !voiceOk(voice)) return no("That voice was not valid.");
    if (!model.empty() && model != kSupertonicModel) return no("That speech model is not available.");
    Json payload = Json::object({{"input", input}});
    if (!voice.empty()) payload.set("voice", voice);
    if (!model.empty()) payload.set("model", model);
    const Core::Services v = c.services();
    HttpOptions options;
    options.timeout_ms = 300000;
    const HttpAnswer r = loopback_http("POST", v.port, "/v1/audio/speech", payload.dump(), options);
    if (r.status == 0) return no("Could not reach the services: no answer");
    if (r.status != 200) return no(serviceError(r.status, r.body));
    string mime = r.header("content-type");
    return Json::object({{"ok", true},
                         {"audioBase64", app::base64(r.body)},
                         {"mime", mime.empty() ? "audio/wav" : mime},
                         {"audioSeconds", numOrNull(r.header("x-audio-seconds"))},
                         {"processingSeconds", numOrNull(r.header("x-processing-seconds"))},
                         {"model", r.header("x-model").empty() ? Json() : Json(r.header("x-model"))},
                         {"backend", r.header("x-backend").empty() ? Json() : Json(r.header("x-backend"))}});
  });

  c.on("services:transcribe", [&c](const Args& a) {
    const string audio = arg(a, 0).is(Json::String) ? arg(a, 0).string() : "";
    const Json& nameArg = arg(a, 1);
    if (nameArg && !nameArg.is(Json::String)) return no("That recording name was not valid.");
    string filename = nameArg.is(Json::String) ? nameArg.string() : "";
    if (!base64Text(audio)) return no("That recording was not valid.");
    if (filename.empty()) filename = "recording.wav";
    if (!wavOk(filename)) return no("That recording name was not valid.");
    const string decoded = app::unbase64(audio);
    char boundary[64];
    snprintf(boundary, sizeof boundary, "----super-ultra-%llx",
             static_cast<unsigned long long>(os::nowMs()));
    const string head = "--" + string(boundary) + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"" +
                        filename + "\"\r\nContent-Type: audio/wav\r\n\r\n";
    const string tail = "\r\n--" + string(boundary) + "--\r\n";
    HttpOptions options;
    options.timeout_ms = 300000;
    options.type = "multipart/form-data; boundary=" + string(boundary);
    const Core::Services v = c.services();
    const HttpAnswer r =
        loopback_http("POST", v.port, "/v1/audio/transcriptions", head + decoded + tail, options);
    if (r.status == 0) return no("Could not reach the services: no answer");
    if (r.status != 200) return no(serviceError(r.status, r.body));
    Json body;
    if (!Json::parse(r.body, body)) return no("Could not reach the services: bad json");
    Json model = body["model"];
    if (!model) model = r.header("x-model").empty() ? Json() : Json(r.header("x-model"));
    Json backend = body["backend"];
    if (!backend) backend = r.header("x-backend").empty() ? Json() : Json(r.header("x-backend"));
    Json duration = body["duration_seconds"];
    if (!duration) duration = numOrNull(r.header("x-audio-seconds"));
    Json processing = body["processing_seconds"];
    if (!processing) processing = numOrNull(r.header("x-processing-seconds"));
    return Json::object({{"ok", true},
                         {"text", coerceString(body["text"])},
                         {"model", model},
                         {"backend", backend},
                         {"durationSeconds", duration},
                         {"processingSeconds", processing}});
  });

  c.on("services:voices", [&c](const Args&) {
    const Json health = healthOf(c);
    if (!health["running"].boolean()) {
      const string error =
          health["error"].is(Json::String) ? health["error"].string() : "The services are not running.";
      return Json::object({{"ok", false}, {"error", error}});
    }
    const Core::Services v = c.services();
    HttpOptions options;
    options.timeout_ms = 8000;
    const HttpAnswer r = loopback_http("GET", v.port, voicesPath(), {}, options);
    if (r.status == 0) return no("Could not reach the services: no answer");
    if (r.status != 200) {
      const string text = app::trim(r.body);
      if (text.empty()) return no("The services answered " + std::to_string(r.status) + ".");
      return no("The services answered " + std::to_string(r.status) + ": " + clipped(text, 300));
    }
    Json body;
    if (!Json::parse(r.body, body)) return no("The services did not return a voice list.");
    Json voices = Json::array();
    if (body["voices"].is(Json::Array)) {
      for (const Json& item : body["voices"].items()) {
        if (item.is(Json::String) && !item.string().empty()) voices.push(item.string());
      }
    }
    return Json::object({{"ok", true},
                         {"model", body["model"].is(Json::String) ? body["model"] : Json()},
                         {"voices", voices}});
  });
}

}  // namespace voice

void addVoice(Core& c) { voice::addVoice(c); }

}  // namespace core
