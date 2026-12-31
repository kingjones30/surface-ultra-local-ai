#include "crypt.h"

#include <windows.h>
#include <bcrypt.h>

#include <algorithm>

namespace pdf {

namespace {

UCHAR* data(std::string& s) { return reinterpret_cast<UCHAR*>(s.data()); }
UCHAR* data(std::string_view s) { return reinterpret_cast<UCHAR*>(const_cast<char*>(s.data())); }

std::string hash(BCRYPT_ALG_HANDLE kind, size_t size, std::string_view bytes) {
  std::string out(size, '\0');
  const NTSTATUS status = BCryptHash(kind, nullptr, 0, data(bytes), static_cast<ULONG>(bytes.size()), data(out),
      static_cast<ULONG>(size));
  if (status != 0) out.clear();
  return out;
}
std::string md5(std::string_view bytes) { return hash(BCRYPT_MD5_ALG_HANDLE, 16, bytes); }
std::string sha256(std::string_view bytes) { return hash(BCRYPT_SHA256_ALG_HANDLE, 32, bytes); }

class Key {
 public:
  Key(BCRYPT_ALG_HANDLE kind, std::string_view secret) {
    if (BCryptGenerateSymmetricKey(kind, &key_, nullptr, 0, data(secret), static_cast<ULONG>(secret.size()), 0) != 0) {
      key_ = nullptr;
    }
  }
  ~Key() {
    if (key_) BCryptDestroyKey(key_);
  }
  Key(const Key&) = delete;
  Key& operator=(const Key&) = delete;
  // start: AES' first block; empty for RC4. Empty when it did not work.
  std::string run(std::string_view bytes, std::string start, bool encrypt) const {
    std::string out(bytes.size(), '\0');
    ULONG done = 0;
    if (!key_ || bytes.empty()) return {};
    const auto run = encrypt ? BCryptEncrypt : BCryptDecrypt;
    const NTSTATUS status = run(key_, data(bytes), static_cast<ULONG>(bytes.size()), nullptr,
        start.empty() ? nullptr : data(start), static_cast<ULONG>(start.size()), data(out),
        static_cast<ULONG>(out.size()), &done, 0);
    out.resize(status == 0 ? done : 0);
    return out;
  }

 private:
  BCRYPT_KEY_HANDLE key_ = nullptr;
};

std::string rc4(std::string_view secret, std::string_view bytes) {
  return Key(BCRYPT_RC4_ALG_HANDLE, secret).run(bytes, {}, false);
}

// The first block is the start value; the last one says how much of it is filling.
std::string aes(std::string_view secret, std::string_view bytes) {
  if (bytes.size() < 32) return {};
  const std::string_view body = bytes.substr(16, (bytes.size() - 16) / 16 * 16);
  std::string out = Key(BCRYPT_AES_CBC_ALG_HANDLE, secret).run(body, std::string(bytes.substr(0, 16)), false);
  const size_t filling = out.empty() ? 0 : static_cast<unsigned char>(out.back());
  if (filling >= 1 && filling <= 16) out.resize(out.size() - filling);
  return out;
}

// ISO 32000-2, algorithm 2.B, for the empty password and the user's key.
std::string hardHash(std::string_view salt) {
  std::string k = sha256(salt);
  for (int round = 1;; round++) {
    if (k.size() < 32) return {};
    std::string much;
    much.reserve(k.size() * 64);
    for (int i = 0; i < 64; i++) much += k;
    const std::string_view all(k);
    const std::string e = Key(BCRYPT_AES_CBC_ALG_HANDLE, all.substr(0, 16)).run(much, k.substr(16, 16), true);
    if (e.empty()) return {};
    int sum = 0;
    for (int i = 0; i < 16; i++) sum += static_cast<unsigned char>(e[i]);
    k = sum % 3 == 0   ? sha256(e)
        : sum % 3 == 1 ? hash(BCRYPT_SHA384_ALG_HANDLE, 48, e)
                       : hash(BCRYPT_SHA512_ALG_HANDLE, 64, e);
    if (round >= 64 && static_cast<unsigned char>(e.back()) <= round - 32) return k.substr(0, 32);
  }
}

}  // namespace

Crypt::Method Crypt::method(const Object& settings, std::string_view use, size_t& keySize) {
  const Object& filter = settings[use];
  if (!filter.is(Object::Kind::name) || filter.text == "Identity") return Method::none;
  const Object& how = settings["CF"][filter.text];
  const std::string& name = how["CFM"].text;
  if (name == "AESV3") return Method::aes256;
  if (name == "AESV2") return Method::aes128;
  if (name != "V2") return Method::none;
  const int size = how["Length"].whole(16);  // some write bits, some bytes
  keySize = static_cast<size_t>(std::clamp(size >= 40 ? size / 8 : size, 5, 16));
  return Method::rc4;
}

bool Crypt::open(const Object& settings, std::string_view fileId, std::string& error) {
  const int version = settings["V"].whole(), revision = settings["R"].whole();
  size_t keySize = version == 1 ? 5 : static_cast<size_t>(std::clamp(settings["Length"].whole(40) / 8, 5, 16));
  texts_ = streams_ = Method::rc4;
  if (version >= 4) {
    keySize = 16;
    texts_ = method(settings, "StrF", keySize);
    streams_ = method(settings, "StmF", keySize);
  }
  const bool known = settings["Filter"].named("Standard") && version >= 1 && version <= 5 && version != 3;
  if (!known || revision < 2 || revision > 6 || (version == 5) != (revision >= 5)) {
    error = "This PDF is protected in a way that this app can't read.";
    return false;
  }
  on_ = revision >= 5 ? newKey(settings, revision) : oldKey(settings, fileId, revision, keySize);
  if (!on_) error = "This PDF is protected by a password.";
  return on_;
}

// Algorithm 2, for the empty password, checked with algorithms 4 and 5.
bool Crypt::oldKey(const Object& settings, std::string_view fileId, int revision, size_t keySize) {
  constexpr std::string_view filling(
      "\x28\xBF\x4E\x5E\x4E\x75\x8A\x41\x64\x00\x4E\x56\xFF\xFA\x01\x08"
      "\x2E\x2E\x00\xB6\xD0\x68\x3E\x80\x2F\x0C\xA9\xFE\x64\x53\x69\x7A", 32);
  const std::string &owner = settings["O"].text, &user = settings["U"].text;
  if (owner.size() < 32 || user.size() < 32) return false;
  std::string in(filling);
  in += owner.substr(0, 32);
  const double said = std::clamp(settings["P"].num(), -4294967296.0, 4294967296.0);  // written with or without a sign
  const auto rights = static_cast<uint32_t>(static_cast<int64_t>(said));
  for (int k = 0; k < 4; k++) in += static_cast<char>(rights >> (8 * k));
  in += fileId;
  const Object& about = settings["EncryptMetadata"];
  if (revision >= 4 && about.is(Object::Kind::boolean) && about.number == 0) in += "\xFF\xFF\xFF\xFF";
  key_ = md5(in).substr(0, keySize);
  if (revision == 2) return rc4(key_, filling) == user.substr(0, 32);
  for (int k = 0; k < 50; k++) key_ = md5(key_).substr(0, keySize);
  std::string check = md5(std::string(filling) + std::string(fileId));
  for (int k = 0; k < 20; k++) {
    std::string turned = key_;
    for (char& c : turned) c = static_cast<char>(c ^ k);
    check = rc4(turned, check);
  }
  return !check.empty() && check == user.substr(0, 16);
}

// Algorithm 2.A: the user's entry is a hash, the salt it was made with, and the salt for the key.
bool Crypt::newKey(const Object& settings, int revision) {
  const std::string &user = settings["U"].text, &locked = settings["UE"].text;
  if (user.size() < 48 || locked.size() < 32) return false;
  const auto made = [&](std::string_view salt) { return revision == 5 ? sha256(salt) : hardHash(salt); };
  const std::string_view all(user);
  const std::string check = made(all.substr(32, 8));
  if (check.empty() || check != all.substr(0, 32)) return false;
  key_ = Key(BCRYPT_AES_CBC_ALG_HANDLE, made(all.substr(40, 8)))
             .run(std::string_view(locked).substr(0, 32), std::string(16, '\0'), false);
  return key_.size() == 32;
}

std::string Crypt::plain(std::string_view bytes, int id, int gen, bool stream) const {
  const Method how = stream ? streams_ : texts_;
  if (how == Method::none) return std::string(bytes);
  if (how == Method::aes256) return aes(key_, bytes);
  std::string in = key_;
  for (int k = 0; k < 3; k++) in += static_cast<char>(id >> (8 * k));
  for (int k = 0; k < 2; k++) in += static_cast<char>(gen >> (8 * k));
  if (how == Method::aes128) in += "sAlT";
  const std::string key = md5(in).substr(0, std::min<size_t>(key_.size() + 5, 16));
  return how == Method::aes128 ? aes(key, bytes) : rc4(key, bytes);
}

}  // namespace pdf
