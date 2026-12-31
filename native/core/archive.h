// Compressed data and zip files, read without trusting anything they say about themselves.
#pragma once
#include <cstdint>
#include <functional>
#include <string>
#include <string_view>
#include <vector>

namespace archive {

// Decompresses raw DEFLATE data (RFC 1951). False: damaged, or the result would be larger than `most`; out is what came
// before that.
bool inflate(std::string_view data, std::string& out, size_t most);
bool inflateZlib(std::string_view data, std::string& out, size_t most);  // with the two-byte header (RFC 1950)
uint32_t crc32(std::string_view data, uint32_t start = 0);

struct Entry {
  std::string name;
  int method = 0;
  unsigned flags = 0;
  uint32_t packed = 0, size = 0, crc = 0, offset = 0, attributes = 0;
};
bool nameAllowed(std::string_view name);  // stays inside the folder it is unpacked to

// Reads the list and the files of a zip through `read(offset, size)`, which returns fewer bytes at the end.
class Zip {
 public:
  using Read = std::function<std::string(uint64_t offset, size_t size)>;
  bool open(Read read, uint64_t size, std::string& error);
  const std::vector<Entry>& entries() const { return entries_; }
  const Entry* find(std::string_view name) const;
  bool extract(const Entry& e, std::string& out, size_t most, std::string& error) const;

 private:
  Read read_;
  std::vector<Entry> entries_;
};

// Unpacks a whole zip, up to `most` bytes. Every name and size is checked before the first file is written; links and
// encrypted files are refused.
bool unpack(const std::wstring& zip, const std::wstring& dir, std::string& error,
    uint64_t most = uint64_t{4} << 30);

}  // namespace archive
