// Fingerprints, signatures and secrets, all done by Windows.
#pragma once
#include <functional>
#include <memory>
#include <string>
#include <string_view>

namespace trust {

class Sha256 {  // of data that arrives in pieces
 public:
  Sha256();
  ~Sha256();
  Sha256(const Sha256&) = delete;
  Sha256& operator=(const Sha256&) = delete;
  void add(const void* data, size_t size);
  std::string hex();  // once, at the end

 private:
  void* hash_ = nullptr;
};
std::string sha256(std::string_view data);
// Empty: the file could not be read, or `step` returned false. step gets the bytes read so far.
std::string sha256File(const std::wstring& path, const std::function<bool(double)>& step = {});
bool isSha256(std::string_view text);
bool sameHash(std::string_view a, std::string_view b);  // ignores capitals; never true for an empty one

// Who signed a program, as Windows verifies it (whole chain, revocation, and that the file is unchanged).
struct Signature {
  enum State { valid, unsignedFile, bad } state = bad;
  std::string publisher;  // the signer's common name, only when valid
};
Signature signatureOf(const std::wstring& file);

// Secrets for this Windows user only. Empty: Windows could not do it.
std::string protect(std::string_view secret);
std::string unprotect(std::string_view data);

}  // namespace trust
