#include "file.h"

#include <algorithm>
#include <set>

namespace pdf {

using Kind = Object::Kind;
using std::string;
using std::string_view;

namespace {
constexpr int kMostObjects = 8'388'607;  // the format's own limit
constexpr const char* kDamaged = "The PDF file is damaged.";
bool isDigit(char c) { return c >= '0' && c <= '9'; }
}  // namespace

bool File::open(string& error) {
  const size_t head = bytes_.substr(0, 1024).find("%PDF-");
  if (head == string_view::npos) {
    error = kDamaged;
    return false;
  }
  bytes_.remove_prefix(head);  // places are counted from here
  if (searching_) search();
  if (!searching_ && !readContents()) throw WrongContents();
  if (!unlock(error)) return false;
  if (searching_) searchPacked();
  if (at(catalog(), "Pages").is(Kind::dict)) return true;
  if (!searching_) throw WrongContents();
  error = kDamaged;
  return false;
}

bool File::unlock(string& error) {
  const Object settings = at(trailer_, "Encrypt");
  if (!settings.is(Kind::dict)) return true;
  Object plain = settings;  // with every value in it, not links
  for (auto& [key, value] : plain.dict) value = follow(value);
  const Object& ids = at(trailer_, "ID");
  const string first = ids.list.empty() ? string() : follow(ids.list[0]).text;
  if (!crypt_.open(plain, first, error)) return false;
  objects_.clear();  // read before the key was known
  packed_.clear();
  inPacked_.clear();
  return true;
}

// ---- the table of contents

bool File::readContents() {
  const size_t tail = bytes_.rfind("startxref");
  if (tail == string_view::npos) return false;
  Reader in(bytes_, budget, tail + 9);
  Object start;
  if (in.next(start) != Reader::Token::value) return false;
  std::set<int> seen;
  std::vector<int> next = {start.whole(-1)};
  while (!next.empty()) {
    const int here = next.back();
    next.pop_back();
    if (!seen.insert(here).second) continue;
    Object about;
    if (here < 0 || static_cast<size_t>(here) >= bytes_.size() || !contentsAt(here, about)) return false;
    if (about["Prev"].is(Kind::number)) next.push_back(about["Prev"].whole(-1));
    if (trailer_.is(Kind::null)) trailer_ = std::move(about);
  }
  return trailer_["Root"].is(Kind::link);
}

bool File::contentsAt(size_t at, Object& about) {
  Reader in(bytes_, budget, at);
  return in.word("xref") ? contentsTable(in, about) : contentsStream(at, about);
}

bool File::contentsTable(Reader& in, Object& about) {
  std::vector<int> unused;
  for (Object first, count, place, gen, use;;) {
    if (in.next(first) == Reader::Token::word) {
      if (first.text != "trailer" || in.next(about) != Reader::Token::value) return false;
      return about.is(Kind::dict) && contentsBoth(about, unused);
    }
    if (!first.is(Kind::number) || in.next(count) != Reader::Token::value || !count.is(Kind::number)) return false;
    for (int k = 0, id = first.whole(-1); k < count.whole(); k++, id++) {
      const size_t before = in.at;
      if (in.next(place) != Reader::Token::value) {  // it promised more than there is
        in.at = before;
        break;
      }
      if (in.next(gen) != Reader::Token::value || in.next(use) != Reader::Token::word) return false;
      if (id < 0 || id > kMostObjects) return false;
      Budget::take(budget.values, 1);
      if (use.text != "n") {
        unused.push_back(id);
        continue;
      }
      places_.try_emplace(id, Place{static_cast<size_t>(place.whole())});  // the newest counts
    }
  }
}

// A file for old and new programs calls its packed values unused in the table; a second one, a stream, knows them.
bool File::contentsBoth(Object& about, const std::vector<int>& unused) {
  const Object& second = about["XRefStm"];
  Object ignored;
  if (second.is(Kind::number) && !contentsStream(static_cast<size_t>(second.whole()), ignored)) return false;
  for (const int id : unused) places_.try_emplace(id, Place{0, 0, true});
  return true;
}

bool File::contentsStream(size_t at, Object& about) {
  if (!readAt(0, at, about) || !about.is(Kind::stream)) return false;
  string rows;
  if (!unfilter(*this, about, string(about.raw), rows)) return false;
  const Object& sizes = about["W"];
  if (sizes.list.size() < 3) return false;
  int width[3] = {};
  for (int k = 0; k < 3; k++) width[k] = sizes.list[k].whole(-1);
  if (*std::min_element(width, width + 3) < 0 || *std::max_element(width, width + 3) > 8) return false;
  const size_t row = static_cast<size_t>(width[0]) + width[1] + width[2];
  if (row == 0) return false;
  std::vector<Object> parts = about["Index"].list;
  if (parts.empty()) parts = {kNull, about["Size"]};
  size_t from = 0;
  for (size_t p = 0; p + 1 < parts.size(); p += 2) {
    for (int k = 0, id = parts[p].whole(); k < parts[p + 1].whole() && from + row <= rows.size(); k++, id++) {
      uint64_t field[3] = {width[0] ? 0u : 1u, 0, 0};
      for (int f = 0; f < 3; f++) {
        for (int b = 0; b < width[f]; b++) field[f] = field[f] << 8 | static_cast<unsigned char>(rows[from++]);
      }
      if (id < 0 || id > kMostObjects) return false;
      Budget::take(budget.values, 1);
      Place place{static_cast<size_t>(field[1]), 0, field[0] != 1 && field[0] != 2};
      if (field[0] == 2) place = {0, static_cast<int>(std::min<uint64_t>(field[1], kMostObjects))};
      places_.try_emplace(id, place);
    }
  }
  return true;
}

// ---- without one

void File::search() {
  for (size_t at = bytes_.find("obj"); at != string_view::npos; at = bytes_.find("obj", at + 3)) {
    size_t k = at;
    const auto back = [&](bool digits) {
      const size_t end = k;
      while (k > 0 && end - k < 10 && (digits ? isDigit(bytes_[k - 1]) : isSpace(bytes_[k - 1]))) k--;
      return end - k;
    };
    back(false);
    if (!back(true) || !back(false)) continue;
    const size_t end = k;
    const size_t length = back(true);
    int id = 0;
    for (size_t d = end - length; d < end; d++) id = std::min(id * 10 + (bytes_[d] - '0'), kMostObjects + 1);
    if (!length || id <= 0 || id > kMostObjects) continue;
    Budget::take(budget.values, 1);
    places_[id] = {end - length};  // the last one is the newest
  }
  Budget::take(budget.work, bytes_.size());
  Object about;
  for (size_t at = bytes_.find("trailer"); at != string_view::npos; at = bytes_.find("trailer", at + 7)) {
    Reader in(bytes_, budget, at + 7);
    if (in.next(about) == Reader::Token::value && about["Root"].is(Kind::link)) trailer_ = about;
  }
  if (trailer_["Root"].is(Kind::link)) return;
  size_t newest = 0;
  bool said = false;  // a table of contents names the root; that is better than finding one
  for (const auto& [id, place] : places_) {
    if (!readAt(0, place.at, about)) continue;
    const bool says = about["Type"].named("XRef") && about["Root"].is(Kind::link);
    if (!says && (said || !about["Type"].named("Catalog"))) continue;
    if (says == said && place.at < newest) continue;
    newest = place.at;
    said = says;
    trailer_ = says ? about : Object();
    if (says) continue;
    Object root;
    root.kind = Kind::link;
    root.id = id;
    trailer_.kind = Kind::dict;
    trailer_.dict.emplace_back("Root", root);
  }
}

void File::searchPacked() {
  std::vector<int> containers;
  for (const auto& [id, place] : places_) {
    if (!place.container && !place.free && object(id)["Type"].named("ObjStm")) containers.push_back(id);
  }
  std::sort(containers.begin(), containers.end());
  for (const int container : containers) {
    packed(container);
    for (const auto& [id, at] : inPacked_[container]) places_.try_emplace(id, Place{0, container});
  }
}

// ---- values

const Object& File::follow(const Object& value) {
  const Object* now = &value;
  for (int hops = 0; now->is(Kind::link); hops++) {
    if (hops > 20) return kNull;
    now = &object(now->id);
  }
  return *now;
}

const Object& File::object(int id) {
  const auto [slot, fresh] = objects_.try_emplace(id);  // null while it is being read, so a circle ends here
  Object& out = slot->second;
  if (!fresh) return out;
  const auto read = [&] {
    const auto place = places_.find(id);
    if (place == places_.end() || place->second.free) return true;
    const Place here = place->second;
    if (depth_ > 30) return true;
    depth_++;
    const bool done = here.container ? readPacked(id, here.container, out) : readAt(id, here.at, out);
    depth_--;
    return done;
  };
  if (read()) return out;
  if (!searching_) throw WrongContents();
  out = Object();
  return out;
}

// id 0: whatever stands there.
bool File::readAt(int id, size_t at, Object& out) {
  Reader in(bytes_, budget, at);
  Object number, gen;
  if (in.next(number) != Reader::Token::value || in.next(gen) != Reader::Token::value || !in.word("obj")) return false;
  if (id && number.whole() != id) return false;
  Object value;
  if (in.next(value) != Reader::Token::value) return false;
  const size_t behind = in.at;
  if (value.is(Kind::dict) && in.word("stream")) {
    size_t from = in.at;
    if (from < bytes_.size() && bytes_[from] == '\r') from++;
    if (from < bytes_.size() && bytes_[from] == '\n') from++;
    value.raw = streamAt(from, id ? this->at(value, "Length") : value["Length"]);
    value.kind = Kind::stream;
  }
  in.at = behind;
  if (id) makePlain(value, number.whole(), gen.whole());
  value.id = value.is(Kind::link) ? value.id : number.whole();
  value.gen = value.is(Kind::link) ? value.gen : gen.whole();
  out = std::move(value);
  return true;
}

string_view File::streamAt(size_t from, const Object& length) {
  const string_view rest = bytes_.substr(from);
  const int size = length.whole(-1);
  if (size >= 0 && static_cast<size_t>(size) <= rest.size()) {
    size_t end = size;
    for (int k = 0; k < 32 && end < rest.size() && isSpace(rest[end]); k++) end++;
    if (rest.substr(end, 9) == "endstream") return rest.substr(0, size);
  }
  size_t end = std::min(rest.find("endstream"), rest.size());  // the length is wrong or missing
  Budget::take(budget.work, end);
  end = std::min(end, rest.substr(0, end).find("endobj"));
  if (end > 0 && rest[end - 1] == '\n') end--;
  if (end > 0 && rest[end - 1] == '\r') end--;
  return rest.substr(0, end);
}

void File::makePlain(Object& value, int id, int gen) {
  if (!crypt_.on()) return;
  if (value.is(Kind::text)) value.text = crypt_.plain(value.text, id, gen, false);
  for (Object& item : value.list) makePlain(item, id, gen);
  for (auto& [key, item] : value.dict) makePlain(item, id, gen);
}

const string& File::packed(int container) {
  const auto [slot, fresh] = packed_.try_emplace(container);  // empty while it is being read, so a circle ends here
  string& kept = slot->second;
  if (!fresh) return kept;
  const Object& stream = object(container);
  if (!stream.is(Kind::stream)) return kept;
  string bytes = unpack(stream);
  const int count = at(stream, "N").whole(), first = at(stream, "First").whole(-1);
  std::unordered_map<int, size_t> places;
  Reader in(bytes, budget);
  Object id, from;
  for (int k = 0; k < count && first >= 0; k++) {
    if (in.next(id) != Reader::Token::value || in.next(from) != Reader::Token::value) break;
    if (id.whole() > 0 && from.whole(-1) >= 0) places[id.whole()] = static_cast<size_t>(first) + from.whole();
  }
  inPacked_[container] = std::move(places);
  return kept = std::move(bytes);
}

bool File::readPacked(int id, int container, Object& out) {
  const string& bytes = packed(container);
  const auto& places = inPacked_[container];
  const auto place = places.find(id);
  if (place == places.end() || place->second >= bytes.size()) return false;
  Reader in(bytes, budget, place->second);
  return in.next(out) == Reader::Token::value;
}

string File::unpack(const Object& stream) {
  string out;
  if (!stream.is(Kind::stream)) return out;
  const bool plain = !crypt_.on() || stream["Type"].named("XRef");
  Budget::take(budget.unpacked, stream.raw.size());
  unfilter(*this, stream, plain ? string(stream.raw) : crypt_.plain(stream.raw, stream.id, stream.gen, true), out);
  return out;
}

}  // namespace pdf
