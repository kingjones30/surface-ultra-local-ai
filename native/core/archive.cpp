#include "archive.h"

#include <algorithm>
#include <set>

#include <array>

#include "logic.h"
#include "os.h"
#include "paths.h"

using std::string;
using std::string_view;

namespace archive {

// ---- DEFLATE

namespace {

struct Bits {
  string_view data;
  size_t at = 0;
  uint32_t held = 0;
  int count = 0;
  bool bad = false;

  uint32_t take(int n) {
    while (count < n) {
      if (at >= data.size()) return bad = true, 0;
      held |= static_cast<uint32_t>(static_cast<unsigned char>(data[at++])) << count;
      count += 8;
    }
    const uint32_t v = held & ((1u << n) - 1);
    held >>= n;
    count -= n;
    return v;
  }
};

// A canonical Huffman code: how many codes there are of each length, and the symbols in order.
struct Code {
  std::array<uint16_t, 16> count{};
  std::array<uint16_t, 288> symbol{};

  // False: more codes than fit. An incomplete code is allowed; reading a missing one fails.
  bool build(const uint8_t* lengths, int n) {
    count.fill(0);
    for (int i = 0; i < n; i++) count[lengths[i]]++;
    count[0] = 0;
    int left = 1;
    for (int len = 1; len < 16; len++) {
      left = left * 2 - count[len];
      if (left < 0) return false;
    }
    std::array<uint16_t, 16> at{};
    for (int len = 1; len < 15; len++) at[len + 1] = static_cast<uint16_t>(at[len] + count[len]);
    for (int i = 0; i < n; i++) {
      if (lengths[i]) symbol[at[lengths[i]]++] = static_cast<uint16_t>(i);
    }
    return true;
  }

  int read(Bits& in) const {
    int code = 0, first = 0, index = 0;
    for (int len = 1; len < 16; len++) {
      code |= static_cast<int>(in.take(1));
      if (in.bad) return -1;
      if (code - count[len] < first) return symbol[index + (code - first)];
      index += count[len];
      first = (first + count[len]) << 1;
      code <<= 1;
    }
    return -1;
  }
};

constexpr uint16_t kLengthBase[] = {3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99,
    115, 131, 163, 195, 227, 258};
constexpr uint8_t kLengthExtra[] = {0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5,
    0};
constexpr uint16_t kFarBase[] = {1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025,
    1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577};
constexpr uint8_t kFarExtra[] = {0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12,
    12, 13, 13};

bool block(Bits& in, const Code& literals, const Code& distances, string& out, size_t most) {
  for (;;) {
    const int s = literals.read(in);
    if (s < 0) return false;
    if (s == 256) return true;
    if (s < 256) {
      if (out.size() >= most) return false;
      out += static_cast<char>(s);
      continue;
    }
    if (s > 285) return false;
    const size_t length = kLengthBase[s - 257] + in.take(kLengthExtra[s - 257]);
    const int d = distances.read(in);
    if (d < 0 || d > 29) return false;
    const size_t back = kFarBase[d] + in.take(kFarExtra[d]);
    if (in.bad || back > out.size() || length > most - out.size()) return false;
    for (size_t i = 0; i < length; i++) out += out[out.size() - back];  // may overlap itself on purpose
  }
}

bool readCodes(Bits& in, Code& literals, Code& distances) {
  static constexpr uint8_t order[] = {16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15};
  const int nl = static_cast<int>(in.take(5)) + 257, nd = static_cast<int>(in.take(5)) + 1;
  const int nc = static_cast<int>(in.take(4)) + 4;
  if (in.bad || nl > 286 || nd > 30) return false;
  std::array<uint8_t, 320> lengths{};
  for (int i = 0; i < nc; i++) lengths[order[i]] = static_cast<uint8_t>(in.take(3));
  Code meta;
  if (in.bad || !meta.build(lengths.data(), 19)) return false;
  lengths.fill(0);
  for (int i = 0; i < nl + nd;) {
    const int s = meta.read(in);
    if (s < 0) return false;
    if (s < 16) {
      lengths[i++] = static_cast<uint8_t>(s);
      continue;
    }
    if (s == 16 && i == 0) return false;
    const uint8_t value = s == 16 ? lengths[i - 1] : 0;
    int times = s == 16 ? 3 + static_cast<int>(in.take(2)) : s == 17 ? 3 + static_cast<int>(in.take(3)) : 11
        + static_cast<int>(in.take(7));
    if (in.bad || i + times > nl + nd) return false;
    while (times--) lengths[i++] = value;
  }
  return lengths[256] && literals.build(lengths.data(), nl) && distances.build(lengths.data() + nl, nd);
}

}  // namespace

bool inflate(string_view data, string& out, size_t most) {
  out.clear();
  Bits in{data};
  for (bool last = false; !last;) {
    last = in.take(1);
    const uint32_t kind = in.take(2);
    if (in.bad || kind == 3) return false;
    if (kind == 0) {
      in.held = 0;
      in.count = 0;
      if (in.at + 4 > data.size()) return false;
      const auto byte = [&](size_t i) { return static_cast<size_t>(static_cast<unsigned char>(data[in.at + i])); };
      const size_t length = byte(0) | byte(1) << 8;
      if (length != ((byte(2) | byte(3) << 8) ^ 0xFFFF)) return false;
      in.at += 4;
      const size_t have = std::min(length, data.size() - in.at);
      if (have > most - out.size()) return false;
      out.append(data.substr(in.at, have));
      in.at += have;
      if (have < length) return false;
      continue;
    }
    Code literals, distances;
    if (kind == 1) {
      std::array<uint8_t, 288> lengths;
      for (int i = 0; i < 288; i++) lengths[i] = static_cast<uint8_t>(i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8);
      literals.build(lengths.data(), 288);
      lengths.fill(5);
      distances.build(lengths.data(), 30);
    } else if (!readCodes(in, literals, distances)) {
      return false;
    }
    if (!block(in, literals, distances, out, most)) return false;
  }
  return true;
}

bool inflateZlib(string_view data, string& out, size_t most) {
  out.clear();
  if (data.size() < 2 || (data[0] & 15) != 8 || (data[1] & 32)) return false;
  return inflate(data.substr(2), out, most);
}

uint32_t crc32(string_view data, uint32_t start) {
  static const auto table = [] {
    std::array<uint32_t, 256> t{};
    uint32_t i = 0;
    for (uint32_t& entry : t) {
      uint32_t c = i++;
      for (int k = 0; k < 8; k++) c = c >> 1 ^ (c & 1 ? 0xEDB88320u : 0);
      entry = c;
    }
    return t;
  }();
  uint32_t c = ~start;
  for (const unsigned char b : data) c = table[(c ^ b) & 255] ^ c >> 8;
  return ~c;
}

// ---- zip

static uint32_t read16(string_view s, size_t at) {
  return static_cast<unsigned char>(s[at]) | static_cast<uint32_t>(static_cast<unsigned char>(s[at + 1])) << 8;
}
static uint32_t read32(string_view s, size_t at) { return read16(s, at) | read16(s, at + 2) << 16; }

bool nameAllowed(string_view name) {
  if (name.empty() || name.size() > 260 || name.find_first_of(string_view("\0:\\<>\"|?*", 9)) != string_view::npos)
    return false;
  for (const char c : name) { if (static_cast<unsigned char>(c) < 32) return false; }
  if (name.back() == '/') name.remove_suffix(1);
  for (size_t from = 0; from <= name.size();) {
    const size_t end = std::min(name.find('/', from), name.size());
    const string_view part = name.substr(from, end - from);
    // The same rules as for a file name anywhere else: no device, and nothing that Windows would silently rename.
    if (part.empty() || part.back() == '.' || part.back() == ' ' || paths::isDeviceName(part)) return false;
    from = end + 1;
  }
  return true;
}

bool Zip::open(Read read, uint64_t size, string& error) {
  read_ = std::move(read);
  entries_.clear();
  const size_t tailSize = static_cast<size_t>(std::min(size, uint64_t{66000}));
  const string tail = read_(size - tailSize, tailSize);
  size_t end = string::npos;
  for (size_t i = tail.size() >= 22 ? tail.size() - 22 + 1 : 0; i-- > 0;) {
    if (read32(tail, i) == 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end == string::npos) return error = "The archive is not a zip file.", false;
  const uint32_t count = read16(tail, end + 10), listSize = read32(tail, end + 12), listAt = read32(tail, end + 16);
  if (count == 0xFFFF || listAt == 0xFFFFFFFF) return error = "This zip layout is not supported.", false;
  error = "The archive directory is damaged.";
  if (uint64_t{listAt} + listSize > size || listSize > (64u << 20)) return false;
  const string list = read_(listAt, listSize);
  if (list.size() != listSize) return false;
  size_t at = 0;
  for (uint32_t i = 0; i < count; i++) {
    if (at + 46 > list.size() || read32(list, at) != 0x02014b50) return false;
    Entry e;
    e.flags = read16(list, at + 8);
    e.method = static_cast<int>(read16(list, at + 10));
    e.crc = read32(list, at + 16);
    e.packed = read32(list, at + 20);
    e.size = read32(list, at + 24);
    e.attributes = read32(list, at + 38);
    e.offset = read32(list, at + 42);
    const size_t nameSize = read16(list, at + 28), more = read16(list, at + 30) + read16(list, at + 32);
    if (at + 46 + nameSize > list.size()) return false;
    e.name = list.substr(at + 46, nameSize);
    entries_.push_back(std::move(e));
    at += 46 + nameSize + more;
  }
  error.clear();
  return true;
}

const Entry* Zip::find(string_view name) const {
  for (const Entry& e : entries_) {
    if (e.name == name) return &e;
  }
  return nullptr;
}

bool Zip::extract(const Entry& e, string& out, size_t most, string& error) const {
  out.clear();
  if (e.flags & 1) return error = "An encrypted zip entry was refused.", false;
  if (e.method != 0 && e.method != 8) return error = "A zip entry uses an unsupported method ("
      + std::to_string(e.method) + ").", false;
  if (e.size > most) return error = "The zip entry " + e.name + " is too large.", false;
  const string local = read_(e.offset, 30);
  error = "The archive is damaged.";
  if (local.size() != 30 || read32(local, 0) != 0x04034b50) return false;
  string packed = read_(uint64_t{e.offset} + 30 + read16(local, 26) + read16(local, 28), e.packed);
  if (packed.size() != e.packed) return false;
  if (e.method == 0) {
    out = std::move(packed);
  } else if (!inflate(packed, out, e.size)) {
    return false;
  }
  if (out.size() != e.size || crc32(out) != e.crc) return error = "The zip entry " + e.name + " is damaged.", false;
  error.clear();
  return true;
}

bool unpack(const std::wstring& zip, const std::wstring& dir, string& error, uint64_t most) {
  const os::Handle file(CreateFileW(zip.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr));
  LARGE_INTEGER size{};
  if (!file || !GetFileSizeEx(file.get(), &size)) return error = "The archive could not be opened: " + os::errorText(),
      false;
  const auto read = [&](uint64_t offset, size_t want) {
    string out(want, 0);
    size_t have = 0;
    while (have < want) {
      OVERLAPPED at{};
      at.Offset = static_cast<DWORD>(offset + have);
      at.OffsetHigh = static_cast<DWORD>((offset + have) >> 32);
      DWORD n = 0;
      if (!ReadFile(file.get(), out.data() + have, static_cast<DWORD>(std::min(want - have, size_t{1}
      << 26)), &n, &at) || !n) break;
      have += n;
    }
    out.resize(have);
    return out;
  };
  Zip z;
  if (!z.open(read, static_cast<uint64_t>(size.QuadPart), error)) return false;
  std::set<string> names;
  uint64_t total = 0;  // as the entries say; no entry unpacks to more than it says
  for (const Entry& e : z.entries()) {
    if (!names.insert(app::lower(e.name)).second) return error = "Refusing a zip with two entries of one name: "
        + e.name, false;
    if (!nameAllowed(e.name)) return error = "Refusing a zip entry that escapes the folder: " + e.name, false;
    if ((e.attributes >> 16 & 0170000) == 0120000) return error = "Refusing a zip link: " + e.name, false;
    total += e.size;
    if (total > most) return error = "Refusing a zip that unpacks to more than is allowed.", false;
  }
  if (static_cast<double>(total) > os::freeBytes(os::parent(zip))) return error = "Not enough free space.", false;
  for (const Entry& e : z.entries()) {
    std::wstring to = os::wide(e.name);
    for (wchar_t& c : to) {
      if (c == L'/') c = L'\\';
    }
    to = os::join(dir, to);
    if (e.name.back() == '/') {
      if (!os::makeFolders(to.substr(0, to.size() - 1))) return error = os::errorText(), false;
      continue;
    }
    string data;
    if (!z.extract(e, data, size_t{2} << 30, error)) return false;
    if (!os::makeFolders(os::parent(to)) || !os::writeFile(to, data)) return error = e.name + ": " + os::errorText(),
        false;
  }
  return true;
}

}  // namespace archive
