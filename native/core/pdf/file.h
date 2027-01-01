// A PDF file as a store of numbered values: where each one stands, links followed, compressed parts unpacked, protected
// ones made plain. When the table of contents is wrong, reading starts again and looks through the whole file instead.
#pragma once
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>

#include "crypt.h"
#include "object.h"

namespace pdf {

// Thrown when a value is not where the table of contents says.
struct WrongContents {};

class File {
 public:
  File(std::string_view bytes, bool search) : bytes_(bytes), searching_(search) {}
  File(const File&) = delete;
  File& operator=(const File&) = delete;
  bool open(std::string& error);

  const Object& catalog() { return at(trailer_, "Root"); }
  const Object& follow(const Object& value);  // what a link leads to; anything else is itself
  const Object& at(const Object& dict, std::string_view key) { return follow(dict[key]); }
  // A stream's data. A damaged one gives what could be read, a picture nothing.
  std::string unpack(const Object& stream);
  Budget budget;

 private:
  struct Place {
    size_t at = 0;      // in the file, or in the packed values
    int container = 0;  // the stream it is packed in; 0: none
    bool free = false;
  };
  bool readContents();                       // the table of contents, newest part first
  bool contentsAt(size_t at, Object& about);
  bool contentsTable(Reader& in, Object& about);
  bool contentsBoth(Object& about, const std::vector<int>& unused);
  bool contentsStream(size_t at, Object& about);
  void search();                             // every "12 0 obj" of the file
  void searchPacked();
  bool unlock(std::string& error);
  const Object& object(int id);
  bool readAt(int id, size_t at, Object& out);
  bool readPacked(int id, int container, Object& out);
  const std::string& packed(int container);  // and notes the places in it
  std::string_view streamAt(size_t from, const Object& length);
  void makePlain(Object& value, int id, int gen);

  std::string_view bytes_;
  Object trailer_;
  std::unordered_map<int, Place> places_;
  std::unordered_map<int, Object> objects_;  // read so far; their addresses stay
  std::unordered_map<int, std::string> packed_;
  std::unordered_map<int, std::unordered_map<int, size_t>> inPacked_;
  Crypt crypt_;
  const bool searching_;
  int depth_ = 0;  // values that need another value to be read
};

// Undoes a stream's filters. False: a picture or an unknown filter; `out` is what could be read.
bool unfilter(File& file, const Object& stream, std::string bytes, std::string& out);

}  // namespace pdf
