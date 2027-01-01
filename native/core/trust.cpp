#include "trust.h"

#include <algorithm>
#include <windows.h>
#include <bcrypt.h>
#include <softpub.h>
#include <wincrypt.h>
#include <wintrust.h>

#include <vector>

#include "logic.h"
#include "os.h"

using std::string;

namespace trust {

// Should Windows ever refuse, there is no fingerprint, and nothing without one is trusted.
Sha256::Sha256() {
  if (BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &hash_, nullptr, 0, nullptr, 0, 0) != 0) hash_ = nullptr;
}
Sha256::~Sha256() {
  if (hash_) BCryptDestroyHash(hash_);
}

void Sha256::add(const void* data, size_t size) {
  auto* p = static_cast<UCHAR*>(const_cast<void*>(data));
  while (hash_ && size) {
    const ULONG n = static_cast<ULONG>(std::min(size, size_t{1} << 30));
    if (BCryptHashData(hash_, p, n, 0) != 0) {
      BCryptDestroyHash(hash_);
      hash_ = nullptr;
      return;
    }
    p += n;
    size -= n;
  }
}

string Sha256::hex() {
  UCHAR out[32]{};
  if (!hash_ || BCryptFinishHash(hash_, out, sizeof out, 0) != 0) return {};
  static const char digits[] = "0123456789abcdef";
  string text;
  for (const UCHAR b : out) {
    text += digits[b >> 4];
    text += digits[b & 15];
  }
  return text;
}

string sha256(std::string_view data) {
  Sha256 h;
  h.add(data.data(), data.size());
  return h.hex();
}

string sha256File(const std::wstring& path, const std::function<bool(double)>& step) {
  constexpr DWORD share = FILE_SHARE_READ | FILE_SHARE_DELETE;
  const os::Handle file(CreateFileW(path.c_str(), GENERIC_READ, share, nullptr, OPEN_EXISTING,
      FILE_FLAG_SEQUENTIAL_SCAN, nullptr));
  if (!file) return {};
  LARGE_INTEGER size{};
  if (!GetFileSizeEx(file.get(), &size)) return {};
  Sha256 h;
  std::vector<char> block(static_cast<size_t>(std::clamp(size.QuadPart, 1LL << 12, 4LL << 20)));
  double done = 0;
  for (;;) {
    DWORD n = 0;
    if (!ReadFile(file.get(), block.data(), static_cast<DWORD>(block.size()), &n, nullptr)) return {};
    if (!n) return h.hex();
    h.add(block.data(), n);
    done += n;
    if (step && !step(done)) return {};
  }
}

bool isSha256(std::string_view text) {
  if (text.size() != 64) return false;
  for (const char c : text) {
    if (!isxdigit(static_cast<unsigned char>(c))) return false;
  }
  return true;
}

bool sameHash(std::string_view a, std::string_view b) { return isSha256(a) && app::lower(a) == app::lower(b); }

Signature signatureOf(const std::wstring& path) {
  WINTRUST_FILE_INFO file{sizeof file, path.c_str(), nullptr, nullptr};
  WINTRUST_DATA data{sizeof data};
  data.dwUIChoice = WTD_UI_NONE;
  data.fdwRevocationChecks = WTD_REVOKE_WHOLECHAIN;
  data.dwUnionChoice = WTD_CHOICE_FILE;
  data.pFile = &file;
  data.dwStateAction = WTD_STATEACTION_VERIFY;
  data.dwProvFlags = WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT | WTD_DISABLE_MD2_MD4;
  GUID policy = WINTRUST_ACTION_GENERIC_VERIFY_V2;
  const HWND none = static_cast<HWND>(INVALID_HANDLE_VALUE);
  LONG result = WinVerifyTrust(none, &policy, &data);

  Signature out;
  if (result == TRUST_E_NOSIGNATURE || result == TRUST_E_SUBJECT_FORM_UNKNOWN || result == TRUST_E_PROVIDER_UNKNOWN) {
    out.state = Signature::unsignedFile;
  } else if (result == ERROR_SUCCESS) {
    // The name is read from the very chain that was just verified, not from the file a second time.
    auto* provider = WTHelperProvDataFromStateData(data.hWVTStateData);
    auto* signer = provider ? WTHelperGetProvSignerFromChain(provider, 0, FALSE, 0) : nullptr;
    auto* cert = signer ? WTHelperGetProvCertFromChain(signer, 0) : nullptr;
    wchar_t name[256]{};
    char* common = const_cast<char*>(szOID_COMMON_NAME);
    if (cert && CertGetNameStringW(cert->pCert, CERT_NAME_ATTR_TYPE, 0, common, name, 256) > 1) {
      out.state = Signature::valid;
      out.publisher = os::utf8(name);
    }
  }
  data.dwStateAction = WTD_STATEACTION_CLOSE;
  WinVerifyTrust(none, &policy, &data);
  return out;
}

static string dpapi(std::string_view in, bool protect) {
  DATA_BLOB from{static_cast<DWORD>(in.size()), reinterpret_cast<BYTE*>(const_cast<char*>(in.data()))}, to{};
  constexpr DWORD kQuiet = CRYPTPROTECT_UI_FORBIDDEN;
  const BOOL ok = protect ? CryptProtectData(&from, L"Super Ultra", nullptr, nullptr, nullptr, kQuiet, &to)
                          : CryptUnprotectData(&from, nullptr, nullptr, nullptr, nullptr, kQuiet, &to);
  if (!ok) return {};
  string out(reinterpret_cast<char*>(to.pbData), to.cbData);
  SecureZeroMemory(to.pbData, to.cbData);
  LocalFree(to.pbData);
  return out;
}
string protect(std::string_view secret) { return dpapi(secret, true); }
string unprotect(std::string_view data) { return dpapi(data, false); }

}  // namespace trust
