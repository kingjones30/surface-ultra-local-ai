#include "object.h"

#include <algorithm>
#include <cmath>

namespace pdf {

const Object kNull;

namespace {
constexpr int kDeepest = 60;  // lists in lists
bool isDigit(char c) { return c >= '0' && c <= '9'; }
}  // namespace

bool isSpace(char c) { return c == ' ' || c == '\n' || c == '\r' || c == '\t' || c == '\f' || c == '\0'; }
bool isDelimiter(char c) { return std::string_view("()<>[]{}/%").find(c) != std::string_view::npos; }

int hexDigit(char c) {
  if (isDigit(c)) return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
}

const Object& Object::operator[](std::string_view key) const {
  const auto at = std::lower_bound(dict.begin(), dict.end(), key,
      [](const auto& entry, std::string_view k) { return entry.first < k; });
  return at != dict.end() && at->first == key ? at->second : kNull;
}

int Object::whole(int otherwise) const {
  return kind == Kind::number && std::abs(number) < 2e9 ? static_cast<int>(number) : otherwise;
}

void Reader::skipSpace() {
  while (at < bytes_.size()) {
    if (isSpace(bytes_[at])) {
      at++;
    } else if (bytes_[at] == '%') {
      while (at < bytes_.size() && bytes_[at] != '\n' && bytes_[at] != '\r') at++;
    } else {
      return;
    }
  }
}

bool Reader::word(std::string_view expected) {
  Object got;
  return next(got) == Token::word && got.text == expected;
}

Reader::Token Reader::next(Object& out, int depth) {
  out = Object();
  const size_t blanks = at;
  skipSpace();
  Budget::take(budget_.work, at - blanks);
  if (at >= bytes_.size()) return Token::end;
  const size_t before = at;
  const char c = bytes_[at];
  Token token = Token::value;
  if (c == '/') {
    out.kind = Object::Kind::name;
    name(out.text);
  } else if (c == '(') {
    out.kind = Object::Kind::text;
    text(out.text);
  } else if (c == '<' && bytes_.compare(at, 2, "<<") == 0) {
    dict(out, depth);
  } else if (c == '<') {
    out.kind = Object::Kind::text;
    hex(out.text);
  } else if (c == '[') {
    list(out, depth);
  } else if (number(out.number)) {
    out.kind = Object::Kind::number;
    if (isDigit(c)) link(out);
  } else if (isDelimiter(c)) {
    out.text = bytes_.compare(at, 2, ">>") == 0 ? ">>" : std::string(1, c);
    at += out.text.size();
    token = Token::word;
  } else {
    const size_t from = at;
    while (at < bytes_.size() && !isSpace(bytes_[at]) && !isDelimiter(bytes_[at])) at++;
    out.text = bytes_.substr(from, at - from);
    token = Token::word;
    if (out.text == "true" || out.text == "false" || out.text == "null") {
      out.number = out.text == "true";
      out.kind = out.text == "null" ? Object::Kind::null : Object::Kind::boolean;
      out.text.clear();
      token = Token::value;
    }
  }
  const bool counted = out.is(Object::Kind::list) || out.is(Object::Kind::dict);  // by what is in them
  Budget::take(budget_.work, counted ? 10 : at - before + 10);
  return token;
}

void Reader::list(Object& out, int depth) {
  out.kind = Object::Kind::list;
  at++;
  if (depth >= kDeepest) return;
  for (Object item;;) {
    const size_t before = at;
    const Token token = next(item, depth + 1);
    if (token == Token::end) return;
    if (token == Token::word) {
      if (item.text != "]") at = before;  // the list was never closed
      return;
    }
    Budget::take(budget_.values, 1);
    out.list.push_back(std::move(item));
  }
}

void Reader::dict(Object& out, int depth) {
  out.kind = Object::Kind::dict;
  at += 2;
  if (depth >= kDeepest) return;
  for (Object key, value;;) {
    size_t before = at;
    Token token = next(key, depth + 1);
    if (token == Token::end || (token == Token::word && key.text == ">>")) break;
    if (token == Token::word && (key.text == "endobj" || key.text == "stream")) {
      at = before;
      break;
    }
    if (!key.is(Object::Kind::name)) continue;
    before = at;
    token = next(value, depth + 1);
    if (token == Token::end) break;
    if (token == Token::word) {
      at = before;
      continue;
    }
    Budget::take(budget_.values, 1);
    out.dict.emplace_back(std::move(key.text), std::move(value));
  }
  std::stable_sort(out.dict.begin(), out.dict.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
}

void Reader::name(std::string& out) {
  for (at++; at < bytes_.size() && !isSpace(bytes_[at]) && !isDelimiter(bytes_[at]); at++) {
    if (bytes_[at] == '#' && at + 2 < bytes_.size()) {
      const int high = hexDigit(bytes_[at + 1]), low = hexDigit(bytes_[at + 2]);
      if (high >= 0 && low >= 0) {
        out += static_cast<char>(high * 16 + low);
        at += 2;
        continue;
      }
    }
    out += bytes_[at];
  }
}

void Reader::text(std::string& out) {
  int open = 1;  // brackets inside a string need no backslash when they come in pairs
  for (at++; at < bytes_.size(); at++) {
    char c = bytes_[at];
    if (c == '(') open++;
    if (c == ')' && --open == 0) {
      at++;
      return;
    }
    if (c != '\\' || at + 1 >= bytes_.size()) {
      out += c;
      continue;
    }
    c = bytes_[++at];
    if (c >= '0' && c <= '7') {
      int code = c - '0';
      for (int k = 0; k < 2 && at + 1 < bytes_.size() && bytes_[at + 1] >= '0' && bytes_[at + 1] <= '7'; k++) {
        code = code * 8 + (bytes_[++at] - '0');
      }
      out += static_cast<char>(code);
    } else if (c == '\r' || c == '\n') {  // the line goes on
      if (c == '\r' && at + 1 < bytes_.size() && bytes_[at + 1] == '\n') at++;
    } else {
      constexpr std::string_view from = "nrtbf", to = "\n\r\t\b\f";
      const size_t k = from.find(c);
      out += k == std::string_view::npos ? c : to[k];
    }
  }
}

void Reader::hex(std::string& out) {
  int high = -1;
  for (at++; at < bytes_.size() && bytes_[at] != '>'; at++) {
    const int digit = hexDigit(bytes_[at]);
    if (digit < 0) continue;
    if (high < 0) {
      high = digit;
      continue;
    }
    out += static_cast<char>(high * 16 + digit);
    high = -1;
  }
  if (high >= 0) out += static_cast<char>(high * 16);
  if (at < bytes_.size()) at++;
}

bool Reader::number(double& out) {
  size_t k = at;
  bool minus = false, any = false;
  for (; k < bytes_.size() && (bytes_[k] == '-' || bytes_[k] == '+'); k++) minus = minus || bytes_[k] == '-';
  double value = 0, unit = 1;
  for (bool fraction = false; k < bytes_.size(); k++) {
    if (bytes_[k] == '.' && !fraction) {
      fraction = true;
      continue;
    }
    if (!isDigit(bytes_[k])) break;
    any = true;
    if (fraction) unit /= 10;
    value = fraction ? value + (bytes_[k] - '0') * unit : value * 10 + (bytes_[k] - '0');
  }
  if (!any || !std::isfinite(value)) return false;
  out = minus ? -value : value;
  at = k;
  return true;
}

// "12 0 R": this value stands somewhere else in the file.
bool Reader::link(Object& out) {
  size_t k = at;
  const auto spaces = [&] {
    const size_t from = k;
    while (k < bytes_.size() && k - from < 20 && isSpace(bytes_[k])) k++;
    return k > from;
  };
  if (out.number < 1 || out.number > 1e8 || out.number != std::floor(out.number) || !spaces()) return false;
  int gen = 0;
  const size_t digits = k;
  while (k < bytes_.size() && k - digits < 5 && isDigit(bytes_[k])) gen = gen * 10 + (bytes_[k++] - '0');
  if (k == digits || !spaces() || k >= bytes_.size() || bytes_[k] != 'R') return false;
  if (k + 1 < bytes_.size() && !isSpace(bytes_[k + 1]) && !isDelimiter(bytes_[k + 1])) return false;
  out.kind = Object::Kind::link;
  out.id = static_cast<int>(out.number);
  out.gen = gen;
  at = k + 1;
  return true;
}

}  // namespace pdf
