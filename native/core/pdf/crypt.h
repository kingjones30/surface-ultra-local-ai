// Many papers and forms are "protected" only against changes: they are encrypted, but open without a password. This
// opens those. With a real password it says so.
#pragma once
#include <string>
#include <string_view>

#include "object.h"

namespace pdf {

class Crypt {
 public:
  // settings: the file's /Encrypt entry. False: `error` says why.
  bool open(const Object& settings, std::string_view fileId, std::string& error);
  bool on() const { return on_; }
  std::string plain(std::string_view bytes, int id, int gen, bool stream) const;

 private:
  enum class Method { none, rc4, aes128, aes256 };
  static Method method(const Object& settings, std::string_view use, size_t& keySize);
  bool oldKey(const Object& settings, std::string_view fileId, int revision, size_t keySize);
  bool newKey(const Object& settings, int revision);

  bool on_ = false;
  Method texts_ = Method::none, streams_ = Method::none;
  std::string key_;
};

}  // namespace pdf
