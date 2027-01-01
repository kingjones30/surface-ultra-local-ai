// A small JSON value: parse, read without exceptions, write. UTF-8 in and out; objects keep their order.
#pragma once
#include <charconv>
#include <cmath>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>
class Json {
 public:
  enum Kind{Null, Bool, Number, String, Array, Object};
  using Member = std::pair<std::string, Json>;
  Json() = default;
  Json(bool v) : kind_(Bool), num_(v) {}
  Json(double v) : kind_(Number), num_(v) {}
  Json(int v) : kind_(Number), num_(v) {}
  Json(long long v) : kind_(Number), num_(static_cast<double>(v)) {}
  Json(std::string v) : kind_(String), str_(std::move(v)) {}
  Json(std::string_view v) : kind_(String), str_(v) {}
  Json(const char* v) : kind_(String), str_(v) {}
  static Json array(std::vector<Json> v = {}) {
    Json j;
    j.kind_ = Array;
    j.arr_ = std::move(v);
    return j;
  }
  static Json object(std::vector<Member> v = {}) {
    Json j;
    j.kind_ = Object;
    j.obj_ = std::move(v);
    return j;
  }
  Kind kind() const { return kind_; }
  bool is(Kind k) const { return kind_ == k; }
  explicit operator bool() const { return kind_ != Null; }
  // Reading never fails: a missing or wrong value gives the fallback, or a Null value.
  bool boolean(bool fallback = false) const { return kind_ == Bool ? num_ != 0 : fallback; }
  double number(double fallback = 0) const { return kind_ == Number ? num_ : fallback; }
  int integer(int fallback = 0) const {
    return kind_ == Number && num_ >= -2147483648.0 && num_ <= 2147483647.0 ? static_cast<int>(num_)
        : fallback;
  }
  // A part of a value that is about to go away is handed out as a copy, so that
  // `for (auto& x : ask("y")["z"].items())` is safe.
  const std::string& string() const & {
    static const std::string none;
    return kind_ == String ? str_ : none;
  }
  std::string string() && { return kind_ == String ? std::move(str_) : std::string(); }
  std::string string(const char* fallback) const { return kind_ == String ? str_ : fallback; }
  const std::vector<Json>& items() const & { return arr_; }
  std::vector<Json>& items() & { return arr_; }
  std::vector<Json> items() && { return std::move(arr_); }
  const std::vector<Member>& members() const & { return obj_; }
  std::vector<Member> members() && { return std::move(obj_); }
  Json operator[](std::string_view key) && {
    for (auto& m : obj_) if (m.first == key) return std::move(m.second);
    return Json();
  }
  const Json& operator[](std::string_view key) const & {
    static const Json none;
    for (auto& m : obj_) if (m.first == key) return m.second;
    return none;
  }
  // One of a list. Without these, `[0]` would be read as a name: a null pointer that crashes the program.
  Json operator[](size_t n) && { return n < arr_.size() ? std::move(arr_[n]) : Json(); }
  const Json& operator[](size_t n) const & {
    static const Json none;
    return n < arr_.size() ? arr_[n] : none;
  }
  Json& set(std::string_view key, Json v) {
    if (kind_ != Object) { *this = object(); }
    for (auto& m : obj_) if (m.first == key) {
      m.second = std::move(v);
      return *this;
    }
    obj_.emplace_back(std::string(key), std::move(v));
    return *this;
  }
  Json& push(Json v) {
    if (kind_ != Array) * this = array();
    arr_.push_back(std::move(v));
    return *this;
  }
  // indent < 0: one line.
  std::string dump(int indent = -1) const {
    std::string o;
    write(o, indent, 0);
    return o;
  }
  static bool parse(std::string_view text, Json& out) {
    if (text.substr(0, 3) == "\xEF\xBB\xBF") text.remove_prefix(3);
    Reader r{text};
    r.space();
    if (!r.value(out, 0)) {
      out = Json();
      return false;
    }
    r.space();
    if (r.at != text.size()) {
      out = Json();
      return false;
    }
    return true;
  }
 private:
  Kind kind_ = Null;
  double num_ = 0;
  std::string str_;
  std::vector<Json> arr_;
  std::vector<Member> obj_;
  static void quote(std::string& o, std::string_view s) {
    o += '"';
    for (unsigned char c : s) switch (c) {
      case '"':
        o += "\\\"";
        break;
      case '\\':
        o += "\\\\";
        break;
      case '\n':
        o += "\\n";
        break;
      case '\r':
        o += "\\r";
        break;
      case '\t':
        o += "\\t";
        break;
      default:
        if (c < 0x20) {
          static const char hex[] = "0123456789abcdef";
          o += "\\u00";
          o += hex[c >> 4];
          o += hex[c & 15];
        } else o += static_cast<char>(c);
    }
    o += '"';
  }
  void write(std::string& o, int indent, int depth) const {
    auto line = [&](int d) {
      if (indent >= 0) {
        o += '\n';
        o.append(static_cast<size_t>(indent) * d, ' ');
      }
    };
    switch (kind_) {
      case Null:
        o += "null";
        break;
      case Bool:
        o += num_ != 0 ? "true" : "false";
        break;
      case Number:
        {
          if (!std::isfinite(num_)) {
            o += "null";
            break;
          }
          char b[32];
          auto r = std::to_chars(b, b + sizeof b, num_);
          if (num_ == std::floor(num_) && std::fabs(num_) < 1e15)
            r = std::to_chars(b, b + sizeof b, static_cast<long long>(num_));
          o.append(b, r.ptr);
          break;
        }
      case String:
        quote(o, str_);
        break;
      case Array:
        o += '[';
        for (size_t i = 0; i < arr_.size(); i++) {
          if (i) o += ',';
          line(depth + 1);
          arr_[i].write(o, indent, depth + 1);
        }
        if (!arr_.empty()) line(depth);
        o += ']';
        break;
      case Object:
        o += '{';
        for (size_t i = 0; i < obj_.size(); i++) {
          if (i) o += ',';
          line(depth + 1);
          quote(o, obj_[i].first);
          o += indent >= 0 ? ": " : ":";
          obj_[i].second.write(o, indent, depth + 1);
        }
        if (!obj_.empty()) line(depth);
        o += '}';
        break;
    }
  }
  struct Reader {
    std::string_view t;
    size_t at = 0;
    void space() {
      while (at < t.size() && (t[at] == ' ' || t[at] == '\n' || t[at] == '\r' || t[at] == '\t')) at++;
    }
    bool word(std::string_view w) {
      if (t.substr(at, w.size()) != w) return false;
      at += w.size();
      return true;
    }
    bool hex(unsigned& v) {
      if (at + 4 > t.size()) return false;
      auto r = std::from_chars(t.data() + at, t.data() + at + 4, v, 16);
      if (r.ptr != t.data() + at + 4) return false;
      at += 4;
      return true;
    }
    static void utf8(std::string& o, unsigned c) {
      if (c < 0x80) o += static_cast<char>(c);
      else if (c < 0x800) {
        o += static_cast<char>(0xC0 | c >> 6);
        o += static_cast<char>(0x80 | (c & 63));
      } else if (c < 0x10000) {
        o += static_cast<char>(0xE0 | c >> 12);
        o += static_cast<char>(0x80 | (c >> 6 & 63));
        o += static_cast<char>(0x80 | (c & 63));
      } else {
        o += static_cast<char>(0xF0 | c >> 18);
        o += static_cast<char>(0x80 | (c >> 12 & 63));
        o += static_cast<char>(0x80 | (c >> 6 & 63));
        o += static_cast<char>(0x80 | (c & 63));
      }
    }
    bool text(std::string& o) {
      at++;  // the opening quote
      while (at < t.size()) {
        size_t from = at;
        while (at < t.size() && t[at] != '"' && t[at] != '\\' && static_cast<unsigned char>(t[at]) >= 0x20)
          at++;
        o.append(t.substr(from, at - from));
        if (at >= t.size()) return false;
        if (t[at] == '"') {
          at++;
          return true;
        }
        if (t[at] != '\\' || at + 1 >= t.size()) return false;
        char c = t[at + 1];
        at += 2;
        switch (c) {
          case '"':
          case '\\':
          case '/':
            o += c;
            break;
          case 'n':
            o += '\n';
            break;
          case 't':
            o += '\t';
            break;
          case 'r':
            o += '\r';
            break;
          case 'b':
            o += '\b';
            break;
          case 'f':
            o += '\f';
            break;
          case 'u':
            {
              unsigned v, low;
              if (!hex(v)) return false;
              if (v >= 0xD800 && v < 0xDC00) {
                size_t keep = at;
                if (word("\\u") && hex(low) && low >= 0xDC00 && low < 0xE000) v = 0x10000
                    +((v - 0xD800) << 10) + (low - 0xDC00);
                else {
                  at = keep;
                  v = 0xFFFD;
                }
              } else if (v >= 0xDC00 && v < 0xE000) v = 0xFFFD;
              utf8(o, v);
              break;
            }
          default:
            return false;
        }
      }
      return false;
    }
    bool value(Json& o, int depth) {
      if (at >= t.size() || depth > 200) return false;
      switch (t[at]) {
        case 'n':
          o = Json();
          return word("null");
        case 't':
          o = Json(true);
          return word("true");
        case 'f':
          o = Json(false);
          return word("false");
        case '"':
          o.kind_ = String;
          o.str_.clear();
          return text(o.str_);
        case '[':
          o = array();
          at++;
          space();
          if (at < t.size() && t[at] == ']') {
            at++;
            return true;
          }
          for (;;) {
            space();
            o.arr_.emplace_back();
            if (!value(o.arr_.back(), depth + 1)) return false;
            space();
            if (at >= t.size()) return false;
            char c = t[at++];
            if (c == ']') return true;
            if (c != ',') return false;
          }
        case '{':
          {
            o = object();
            at++;
            space();
            if (at < t.size() && t[at] == '}') {
              at++;
              return true;
            }
            for (std::unordered_map<std::string, size_t> places;;) {
              space();
              if (at >= t.size() || t[at] != '"') return false;
              std::string k;
              if (!text(k)) return false;
              space();
              if (at >= t.size() || t[at++] != ':') return false;
              space();
              Json v;
              if (!value(v, depth + 1)) return false;
              // The last of two equal names counts. From some size on they are looked up, so a huge object
              // stays fast.
              if (o.obj_.size() == 32) for (size_t i = 0; i < 32; i++) places.emplace(o.obj_[i].first, i);
              if (o.obj_.size() < 32) o.set(k, std::move(v));
              else if (auto[seen, fresh] = places.emplace(k, o.obj_.size()); fresh) o.obj_.emplace_back(k,
                  std::move(v));
              else o.obj_[seen->second].second = std::move(v);
              space();
              if (at >= t.size()) return false;
              char c = t[at++];
              if (c == '}') return true;
              if (c != ',') return false;
            }
          }
        default:
          {
            double v;
            const char* b = t.data() + at;
            if (*b != '-' && (*b < '0' || *b > '9')) return false;
            auto r = std::from_chars(b, t.data() + t.size(), v);
            if (r.ec != std::errc()) return false;
            at = static_cast<size_t>(r.ptr - t.data());
            o = Json(v);
            return true;
          }
      }
    }
  };
};
