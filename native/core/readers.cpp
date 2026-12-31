#include "readers.h"

#include "docs_text.h"
#include "json.h"

namespace {

// A document's text as [[page, text], ...]; page 0: it has none.
sandbox::Job textOf(const char* kind) {
  return [kind](std::string_view input, std::string& out) {
    std::vector<docs_text::Part> parts;
    if (!docs_text::textOf(kind, input, parts, out)) return false;
    Json list = Json::array();
    for (docs_text::Part& p : parts) list.push(Json::array({p.page, std::move(p.text)}));
    out = list.dump();
    return true;
  };
}

const sandbox::Jobs& readers() {
  static const sandbox::Jobs jobs = {
      {"pdf", textOf("pdf")},   {"docx", textOf("docx")}, {"html", textOf("html")},
      {"txt", textOf("txt")},   {"md", textOf("md")},
  };
  return jobs;
}

}  // namespace

bool reader(int& exitCode) { return sandbox::reader(readers(), exitCode); }
