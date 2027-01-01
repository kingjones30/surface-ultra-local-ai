// Document collections: the docs:* calls. How a file becomes text can be replaced, for the tests; the app reads every
// file in the process that can do nothing else (sandbox.h).
#pragma once
#include <functional>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "core.h"
#include "docs_text.h"

namespace core {

struct Docs {
  using ReadText = bool(std::string_view kind, std::string_view bytes, std::vector<docs_text::Part>& out,
      std::string& error);
  std::function<ReadText> readText;  // empty: in the sandbox
  std::mutex m;
  std::set<std::string> busy;  // collections being read
};

void addDocs(Core& c, const std::shared_ptr<Docs>& docs);

}  // namespace core
