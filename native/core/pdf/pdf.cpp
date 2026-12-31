#include "pdf.h"

#include <new>
#include <set>

#include "file.h"
#include "drawing.h"

namespace pdf {

namespace {

constexpr size_t kMostPages = 100'000;
constexpr int kDeepest = 60;

class Document {
 public:
  Document(File& file, std::vector<std::string>& pages) : file_(file), pages_(pages) {}
  void read(const Object& node, const Object& above, int depth) {
    const Object& own = file_.at(node, "Resources");
    const Object& resources = own.is(Object::Kind::dict) ? own : above;  // a page has those of the part it is in
    if (!node["Kids"].is(Object::Kind::null)) {
      if (depth > kDeepest || !seen_.insert(&node).second) return;
      for (const Object& kid : file_.at(node, "Kids").list) read(file_.follow(kid), resources, depth + 1);
      return;
    }
    if (pages_.size() >= kMostPages) throw TooMuch();
    // A page that can't be read still counts, so that the numbers of the others stay right.
    pages_.push_back(node.is(Object::Kind::dict) ? Page(file_, shared_).text(node, resources) : std::string());
  }

 private:
  File& file_;
  std::vector<std::string>& pages_;
  Shared shared_;
  std::set<const Object*> seen_;
};

bool readOnce(File& file, std::vector<std::string>& pages, std::string& error) {
  pages.clear();
  if (!file.open(error)) return false;
  Document(file, pages).read(file.at(file.catalog(), "Pages"), kNull, 0);
  if (pages.empty()) error = "The PDF file is damaged.";
  return !pages.empty();
}

}  // namespace

bool read(std::string_view bytes, std::vector<std::string>& pages, std::string& error, uint64_t work) {
  error.clear();
  try {
    try {
      File file(bytes, false);
      file.budget.work = work;
      if (readOnce(file, pages, error)) return true;
    } catch (const WrongContents&) {
      File file(bytes, true);
      file.budget.work = work;
      if (readOnce(file, pages, error)) return true;
    }
  } catch (const TooMuch&) {
    error = "The PDF file is too large to be read.";
  } catch (const std::bad_alloc&) {
    error = "The PDF file is too large to be read.";
  }
  pages.clear();
  return false;
}

}  // namespace pdf
