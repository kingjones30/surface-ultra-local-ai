// The ways a PDF file packs its data. Pictures stay packed: there are no letters in them.
#include <algorithm>
#include <cstdlib>

#include "../archive.h"
#include "file.h"

namespace pdf {

using std::string;
using std::string_view;

namespace {

string fromHex(string_view in) {
  string out;
  int high = -1;
  for (const char c : in) {
    if (c == '>') break;
    const int digit = hexDigit(c);
    if (digit < 0) continue;
    if (high >= 0) out += static_cast<char>(high * 16 + digit);
    high = high < 0 ? digit : -1;
  }
  if (high >= 0) out += static_cast<char>(high * 16);
  return out;
}

string from85(string_view in) {
  string out;
  uint32_t value = 0;
  int have = 0;
  const auto put = [&](int bytes) {
    for (int k = 0; k < bytes; k++) out += static_cast<char>(value >> (24 - 8 * k));
    value = 0;
    have = 0;
  };
  if (in.starts_with("<~")) in.remove_prefix(2);
  for (const char c : in) {
    if (c == '~') break;
    if (c == 'z' && have == 0) out.append(4, '\0');
    if (c < '!' || c > 'u') continue;
    value = value * 85 + static_cast<uint32_t>(c - '!');
    if (++have == 5) put(4);
  }
  if (have > 1) {
    const int bytes = have - 1;
    for (; have < 5; have++) value = value * 85 + 84;
    put(bytes);
  }
  return out;
}

string fromRuns(string_view in, size_t most) {
  string out;
  for (size_t k = 0; k < in.size();) {
    const int n = static_cast<unsigned char>(in[k++]);
    if (n == 128 || k >= in.size()) break;
    if (n < 128) {
      out += in.substr(k, n + 1);
      k += n + 1;
    } else {
      out.append(257 - n, in[k++]);
    }
    if (out.size() > most) throw TooMuch();
  }
  return out;
}

string fromLzw(string_view in, bool early, size_t most) {
  struct Entry {
    size_t at = 0, size = 0;  // each entry is a piece of what is already out
  };
  constexpr int kClear = 256, kEnd = 257;
  std::vector<Entry> table;
  string out;
  uint32_t held = 0;
  int have = 0, width = 9;
  Entry last;
  for (const char c : in) {
    held = held << 8 | static_cast<unsigned char>(c);
    have += 8;
    if (have < width) continue;
    have -= width;
    const int code = static_cast<int>(held >> have & ((1u << width) - 1));
    if (code == kEnd) break;
    if (code == kClear) {
      table.clear();
      width = 9;
      last = {};
      continue;
    }
    const Entry now{out.size(), 0};
    size_t size = 1;
    if (code < kClear) {
      out += static_cast<char>(code);
    } else {
      const size_t k = static_cast<size_t>(code) - 258;
      if (k > table.size() || (k == table.size() && !last.size)) break;
      // The entry that is just being made: the last piece and its own first letter, which stands right behind it.
      const Entry from = k < table.size() ? table[k] : Entry{last.at, last.size + 1};
      size = from.size;
      if (size > most - std::min(most, out.size())) throw TooMuch();
      for (size_t i = 0; i < size; i++) out += out[from.at + i];
    }
    if (last.size && table.size() < 4096 - 258) table.push_back({last.at, last.size + 1});
    last = {now.at, size};
    const size_t next = table.size() + 258 + (early ? 1 : 0);
    width = next >= 2048 ? 12 : next >= 1024 ? 11 : next >= 512 ? 10 : 9;
  }
  return out;
}

// Rows that hold only the difference to what stands before or above.
string unpredict(string in, int kind, int colors, int bits, int columns) {
  if (kind < 2 || colors < 1 || colors > 32 || bits < 1 || bits > 16 || columns < 1 || columns > 1'000'000) return in;
  const size_t pixel = std::max<size_t>(1, static_cast<size_t>(colors) * bits / 8);
  const size_t row = (static_cast<size_t>(colors) * bits * columns + 7) / 8;
  if (kind == 2) {
    if (bits != 8) return in;
    for (size_t from = 0; from < in.size(); from += row) {
      const size_t end = std::min(from + row, in.size());
      for (size_t k = from + pixel; k < end; k++) in[k] = static_cast<char>(in[k] + in[k - pixel]);
    }
    return in;
  }
  string out;
  out.reserve(in.size());
  for (size_t from = 0; from < in.size(); from += row + 1) {
    const int how = in[from];
    const size_t start = out.size(), size = std::min(row, in.size() - from - 1);
    for (size_t k = 0; k < size; k++) {
      const auto at = [&](size_t i) { return static_cast<int>(static_cast<unsigned char>(out[i])); };
      const int left = k >= pixel ? at(start + k - pixel) : 0;
      const int up = start ? at(start + k - row) : 0;
      const int corner = start && k >= pixel ? at(start + k - row - pixel) : 0;
      int add = 0;
      if (how == 1) add = left;
      if (how == 2) add = up;
      if (how == 3) add = (left + up) / 2;
      if (how == 4) {
        const int a = std::abs(up - corner), b = std::abs(left - corner), c = std::abs(left + up - 2 * corner);
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out += static_cast<char>(in[from + 1 + k] + add);
    }
  }
  return out;
}

}  // namespace

bool unfilter(File& file, const Object& stream, string bytes, string& out) {
  const auto list = [&](std::string_view key, std::string_view brief) {
    const Object& value = file.at(stream, stream[key].is(Object::Kind::null) ? brief : key);
    return value.is(Object::Kind::list) ? value.list : std::vector<Object>{value};
  };
  const std::vector<Object> filters = list("Filter", "F"), settings = list("DecodeParms", "DP");
  if (filters.size() > 16) return false;
  out = std::move(bytes);
  for (size_t k = 0; k < filters.size(); k++) {
    const string name = file.follow(filters[k]).text;
    const Object& how = k < settings.size() ? file.follow(settings[k]) : kNull;
    const auto number = [&](std::string_view key, int otherwise) { return file.at(how, key).whole(otherwise); };
    const auto most = static_cast<size_t>(file.budget.unpacked);
    string next;
    if (name.empty() || name == "Crypt") continue;
    if (name == "FlateDecode" || name == "Fl") {
      if (!archive::inflateZlib(out, next, most) && next.empty()) archive::inflate(out, next, most);
      if (next.size() + 65'535 > most) throw TooMuch();  // it stopped at the limit; one step adds at most that much
    } else if (name == "LZWDecode" || name == "LZW") {
      next = fromLzw(out, number("EarlyChange", 1) != 0, most);
    } else if (name == "ASCII85Decode" || name == "A85") {
      next = from85(out);
    } else if (name == "ASCIIHexDecode" || name == "AHx") {
      next = fromHex(out);
    } else if (name == "RunLengthDecode" || name == "RL") {
      next = fromRuns(out, most);
    } else {
      out.clear();
      return false;
    }
    Budget::take(file.budget.unpacked, next.size());
    out = unpredict(std::move(next), number("Predictor", 1), number("Colors", 1), number("BitsPerComponent", 8),
        number("Columns", 1));
  }
  return true;
}

}  // namespace pdf
