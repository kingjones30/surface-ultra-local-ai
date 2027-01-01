// Which update may be installed. The rules are here, apart from the network, so each one has its own test.
#pragma once
#include <optional>
#include <string>
#include <string_view>

namespace updates {

std::optional<int> compare(std::string_view a, std::string_view b);  // semver order: -1, 0, 1; nothing: not versions

struct Offer {
  std::string version, file, sha256;
  double size = 0;
};
// The feed is only a hint: whoever controls it can offer a file, but not make it pass the checks below.
bool readFeed(std::string_view json, Offer& out);

// Empty: this file may be installed. The file itself must say who made it and which version it is, both covered by its
// signature, so a real but older installer under a new name is refused too.
std::string refuse(const std::wstring& file, const std::string& running, const std::string& offered);
constexpr char kPublisher[] = "Myron Jones";

// Where the next version is announced. The app's "latest" release belongs to the Electron app while this one is a beta;
// the last beta release offers the finished version, and from then on it is "latest" here too.
std::string feedOf(const std::string& repoUrl, bool beta, const std::string& channel);

}  // namespace updates
