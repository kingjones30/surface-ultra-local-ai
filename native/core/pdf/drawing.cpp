#include "drawing.h"

#include <algorithm>
#include <cmath>

#include "names.h"

namespace pdf {

using Kind = Object::Kind;
using std::string;
using std::string_view;

namespace {
constexpr size_t kDeepest = 12;                  // drawings in drawings
constexpr size_t kKeep = size_t{64} << 20;       // drawings kept unpacked
double length(Point p) { return std::hypot(p.x, p.y); }
}  // namespace

Page::Matrix Page::Matrix::then(const Matrix& m) const {
  return {a * m.a + b * m.c, a * m.b + b * m.d, c * m.a + d * m.c, c * m.b + d * m.d, e * m.a + f * m.c + m.e,
      e * m.b + f * m.d + m.f};
}

string Page::text(const Object& page, const Object& resources) {
  const Object& contents = file_.at(page, "Contents");
  string bytes;
  if (contents.is(Kind::stream)) bytes = file_.unpack(contents);
  for (const Object& part : contents.list) {
    bytes += file_.unpack(file_.follow(part));
    bytes += '\n';
  }
  draw(bytes, resources);
  drawNotes(page);
  return lines_.text();
}

void Page::draw(string_view bytes, const Object& resources) {
  const Object* const before = resources_;
  resources_ = &resources;
  values_.clear();
  Reader in(bytes, file_.budget);
  for (Object token;;) {
    const Reader::Token kind = in.next(token);
    if (kind == Reader::Token::end) break;
    if (kind == Reader::Token::value) {
      if (values_.size() >= 64) values_.erase(values_.begin());
      values_.push_back(std::move(token));
      continue;
    }
    if (token.text == "BI") skipPicture(in, bytes);
    const auto step = steps().find(token.text);
    if (step != steps().end()) step->second(*this);
    values_.clear();
  }
  resources_ = before;
}

void Page::drawForm(const Object& form, const Matrix& place) {
  if (!form.is(Kind::stream) || open_.size() >= kDeepest) return;
  if (std::find(open_.begin(), open_.end(), &form) != open_.end()) return;
  Budget::take(file_.budget.work, 500);
  std::shared_ptr<const string>& kept = shared_.drawings[&form];
  std::shared_ptr<const string> bytes = kept;
  if (!bytes) {
    bytes = std::make_shared<const string>(file_.unpack(form));
    if (shared_.kept + bytes->size() <= kKeep) {
      kept = bytes;
      shared_.kept += bytes->size();
    }
  }
  const State before = now_;
  const Matrix text = text_, line = line_;
  const size_t floor = floor_;
  floor_ = saved_.size();
  open_.push_back(&form);
  Matrix turned;
  if (const std::vector<Object>& m = file_.at(form, "Matrix").list; m.size() == 6) {
    turned = {m[0].num(), m[1].num(), m[2].num(), m[3].num(), m[4].num(), m[5].num()};
  }
  now_.page = turned.then(place).then(now_.page);
  const Object& own = file_.at(form, "Resources");
  draw(*bytes, own.is(Kind::dict) ? own : *resources_);
  open_.pop_back();
  saved_.resize(floor_);
  floor_ = floor;
  now_ = before;
  text_ = text;
  line_ = line;
}

// What people wrote into a form's fields, and notes on the page, are small drawings beside the page's own.
void Page::drawNotes(const Object& page) {
  for (const Object& entry : file_.at(page, "Annots").list) {
    const Object& note = file_.follow(entry);
    constexpr int kHidden = 2;
    if (file_.at(note, "F").whole() & kHidden) continue;
    const Object* look = &file_.at(file_.at(note, "AP"), "N");
    if (look->is(Kind::dict)) look = &file_.at(*look, file_.at(note, "AS").text);  // one for every state it can have
    const auto corner = [&](const Object& box, size_t k) {
      return k < box.list.size() ? file_.follow(box.list[k]).num() : 0;
    };
    const Object &rect = file_.at(note, "Rect"), &box = file_.at(*look, "BBox");
    now_ = {};
    saved_.clear();
    Matrix place;
    place.e = std::min(corner(rect, 0), corner(rect, 2)) - corner(box, 0);
    place.f = std::min(corner(rect, 1), corner(rect, 3)) - corner(box, 1);
    drawForm(*look, place);
  }
}

// The data of a picture stands between the steps. Its end is a word that could also be part of the data.
void Page::skipPicture(Reader& in, string_view bytes) {
  for (Object token;;) {
    const Reader::Token kind = in.next(token);
    if (kind == Reader::Token::end) return;
    if (kind == Reader::Token::word && token.text == "ID") break;
  }
  const size_t from = in.at;
  for (size_t at = bytes.find("EI", from); at != string_view::npos; at = bytes.find("EI", at + 2)) {
    if (!isSpace(bytes[at - 1]) || (at + 2 < bytes.size() && !isSpace(bytes[at + 2]))) continue;
    const string_view behind = bytes.substr(at + 2, 16);
    const bool text = std::all_of(behind.begin(), behind.end(), [](char c) {
      return isSpace(c) || (c >= 0x20 && c < 0x7F);
    });
    if (!text) continue;
    Budget::take(file_.budget.work, at - from);
    in.at = at + 2;
    return;
  }
  in.at = bytes.size();
}

double Page::number(size_t fromEnd) const {
  return fromEnd < values_.size() ? values_[values_.size() - 1 - fromEnd].num() : 0;
}

// ---- the steps

const std::unordered_map<string_view, Page::Step>& Page::steps() {
  static const std::unordered_map<string_view, Step> all = {
      {"q", [](Page& p) {
         Budget::take(p.file_.budget.values, 1);
         p.saved_.push_back(p.now_);
       }},
      {"Q", [](Page& p) {
         if (p.saved_.size() <= p.floor_) return;
         p.now_ = p.saved_.back();
         p.saved_.pop_back();
       }},
      {"cm", [](Page& p) { p.now_.page = p.matrix().then(p.now_.page); }},
      {"Do", [](Page& p) {
         const Object& form = p.file_.at(p.file_.at(*p.resources_, "XObject"), p.last().text);
         if (form["Subtype"].named("Form")) p.drawForm(form, {});
       }},
      {"gs", [](Page& p) {
         const Object& font = p.file_.at(p.file_.at(p.file_.at(*p.resources_, "ExtGState"), p.last().text), "Font");
         if (font.list.size() == 2) p.setFont(p.file_.follow(font.list[0]), p.file_.follow(font.list[1]).num());
       }},
      {"BT", [](Page& p) { p.text_ = p.line_ = {}; }},
      {"Tf", [](Page& p) {
         const string name = p.values_.size() < 2 ? string() : p.values_[p.values_.size() - 2].text;
         p.setFont(p.file_.at(p.file_.at(*p.resources_, "Font"), name), p.number(0));
       }},
      {"Tc", [](Page& p) { p.now_.letterGap = p.number(0); }},
      {"Tw", [](Page& p) { p.now_.wordGap = p.number(0); }},
      {"Tz", [](Page& p) { p.now_.stretch = p.number(0) / 100; }},
      {"TL", [](Page& p) { p.now_.leading = p.number(0); }},
      {"Ts", [](Page& p) { p.now_.rise = p.number(0); }},
      {"Td", [](Page& p) { p.nextLine(p.number(1), p.number(0)); }},
      {"TD", [](Page& p) {
         p.now_.leading = -p.number(0);
         p.nextLine(p.number(1), p.number(0));
       }},
      {"Tm", [](Page& p) { p.text_ = p.line_ = p.matrix(); }},
      {"T*", [](Page& p) { p.nextLine(0, -p.now_.leading); }},
      {"Tj", [](Page& p) { p.show(p.last().text); }},
      {"TJ", [](Page& p) { p.showSpread(p.last()); }},
      {"'", [](Page& p) {
         p.nextLine(0, -p.now_.leading);
         p.show(p.last().text);
       }},
      {"\"", [](Page& p) {
         p.now_.wordGap = p.number(2);
         p.now_.letterGap = p.number(1);
         p.nextLine(0, -p.now_.leading);
         p.show(p.last().text);
       }},
      {"BMC", [](Page& p) { p.marks_.push_back(false); }},
      {"BDC", [](Page& p) { p.beginMarked(); }},
      {"EMC", [](Page& p) { p.endMarked(); }},
  };
  return all;
}

void Page::setFont(const Object& font, double size) {
  now_.size = size;
  now_.font = nullptr;
  if (!font.is(Kind::dict)) return;
  std::unique_ptr<Font>& kept = shared_.fonts[&font];
  if (!kept) kept = std::make_unique<Font>(file_, font);
  now_.font = kept.get();
}

void Page::nextLine(double x, double y) {
  line_ = Matrix{1, 0, 0, 1, x, y}.then(line_);
  text_ = line_;
}

void Page::move(double by) {
  const bool down = now_.font && now_.font->downward();
  text_ = Matrix{1, 0, 0, 1, down ? 0 : by * now_.stretch, down ? by : 0}.then(text_);
}

void Page::showSpread(const Object& list) {
  for (const Object& item : list.list) {
    if (item.is(Kind::number)) move(-item.number / 1000 * now_.size);
    if (item.is(Kind::text)) show(item.text);
  }
}

void Page::show(string_view bytes) {
  if (!now_.font) return;
  while (!bytes.empty()) {
    Budget::take(file_.budget.letters, 1);
    Letter letter = now_.font->take(bytes);
    const Matrix all = text_.then(now_.page);
    const bool down = now_.font->downward();
    Glyph g;
    g.text = std::move(letter.text);
    g.from = all.point(0, now_.rise);
    g.along = down ? all.way(0, -now_.size) : all.way(now_.size * now_.stretch, 0);
    g.up = down ? all.way(now_.size, 0) : all.way(0, now_.size);
    const double gap = now_.letterGap + (letter.blank ? now_.wordGap : 0);
    move(down ? gap - now_.size : letter.width * now_.size + gap);
    g.to = text_.then(now_.page).point(0, now_.rise);
    put(std::move(g));
  }
}

void Page::put(Glyph g) {
  const double em = length(g.along), height = length(g.up), own = now_.font->em();
  if (!(em > 1e-6 && em < 1e6 && height > 1e-6 && height < 1e6 && own > 1e-6 && own < 1e6)) return;
  if (!(length(g.from) < 1e9 && length(g.to) < 1e9)) return;
  g.along = {g.along.x / em, g.along.y / em};
  // Letters may lean; the line before is still straight above this one.
  const double side = g.along.x * g.up.y - g.along.y * g.up.x < 0 ? -1 : 1;
  g.up = {-g.along.y * side, g.along.x * side};
  g.em = em * own;
  g.height = height * own;
  if (!replacing_) {
    lines_.add(std::move(g));
    return;
  }
  if (replaced_.em == 0) {
    replaced_ = std::move(g);
  } else {
    replaced_.to = g.to;
  }
}

void Page::beginMarked() {
  const Object* about = &last();
  if (about->is(Kind::name)) about = &file_.at(file_.at(*resources_, "Properties"), about->text);
  const Object& text = file_.at(*about, "ActualText");
  const bool replaces = text.is(Kind::text) && !replacing_;
  marks_.push_back(replaces);
  if (!replaces) return;
  Budget::take(file_.budget.work, text.text.size());
  replacing_ = true;
  replacement_ = documentText(text.text);
  replaced_ = {};
}

void Page::endMarked() {
  if (marks_.empty()) return;
  const bool replaces = marks_.back();
  marks_.pop_back();
  if (!replaces) return;
  replacing_ = false;
  if (replaced_.em == 0) return;
  replaced_.text = replacement_;
  lines_.add(std::move(replaced_));
}

}  // namespace pdf
