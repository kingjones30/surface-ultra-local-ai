// The build facts for tests: an address on this PC instead of GitHub, from the environment or set by the test itself.
#include "build_info.h"

namespace core {

[[maybe_unused]] const bool g_quick = os::waitForDisk = false;

Build& testBuild() {
  static Build b = [] {
    Build x;
    const auto env = [](const wchar_t* name) { return os::utf8(os::env(name)); };
    x.version = env(L"SU_VERSION").empty() ? "1.0.0" : env(L"SU_VERSION");
    x.repoUrl = env(L"SU_REPO_URL");
    x.engineUrl = env(L"SU_ENGINE_URL");
    x.engineSha256 = env(L"SU_ENGINE_SHA256");
    std::string raw;
    Json files;
    if (os::readFile(os::env(L"SU_FILES"), raw) && Json::parse(raw, files)) {
      for (const auto& [name, hash] : files.members()) x.files.emplace_back(name, hash.string());
    }
    return x;
  }();
  return b;
}
const Build& build() { return testBuild(); }

}  // namespace core
