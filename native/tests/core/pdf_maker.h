// Makes PDF files for the tests: the parts by hand, the numbers and places by themselves.
#pragma once
#include <windows.h>
#include <bcrypt.h>

#include <functional>
#include <string>
#include <string_view>
#include <vector>

namespace made {

using std::string;
using std::string_view;
using std::to_string;

inline string link(int id) { return to_string(id) + " 0 R"; }
inline string bigEndian(uint64_t n, int bytes) {
  string out;
  for (int k = bytes; k-- > 0;) out += static_cast<char>(n >> (8 * k));
  return out;
}
inline string stream(const string& data, const string& more = {}) {
  return "<</Length " + to_string(data.size()) + " " + more + ">>stream\r\n" + data + "\nendstream";
}
// What zlib writes when it packs nothing.
inline string flate(string_view data) {
  string out = "\x78\x01";
  for (size_t at = 0; at < data.size() || at == 0;) {
    const size_t n = std::min<size_t>(data.size() - at, 65535);
    out += at + n == data.size() ? '\x01' : '\x00';
    const auto size = static_cast<uint16_t>(n), turned = static_cast<uint16_t>(~size);
    out += {static_cast<char>(size), static_cast<char>(size >> 8), static_cast<char>(turned),
        static_cast<char>(turned >> 8)};
    out += data.substr(at, n);
    at += std::max<size_t>(n, 1);
  }
  return out + bigEndian(0, 4);  // the check at the end; nobody looks at it
}

class File {
 public:
  int add(const string& body) {
    values.push_back(body);
    return static_cast<int>(values.size());
  }
  void set(int id, const string& body) { values[id - 1] = body; }
  // A page with this drawing. fonts: "/F1 5 0 R ..."; without any there is Helvetica as F.
  void page(const string& drawing, const string& more = {}, const string& fonts = {}) {
    if (!helvetica_) helvetica_ = add("<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>");
    const int contents = add(stream(drawing));
    kids += " " + link(add("<</Type/Page/Parent 2 0 R/Contents " + link(contents) + "/Resources<</Font<</F "
        + link(helvetica_) + fonts + ">>" + resources + ">>" + more + ">>"));
  }
  string resources;  // of the pages that follow
  string kids;
  std::vector<string> values = {"<</Type/Catalog/Pages 2 0 R>>", ""};

  string body(std::vector<size_t>& places, const std::function<string(int, string)>& change = {}) {
    if (values[1].empty()) values[1] = "<</Type/Pages/Kids[" + kids + "]/Count 9>>";
    string out = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
    for (size_t k = 0; k < values.size(); k++) {
      places.push_back(out.size());
      const int id = static_cast<int>(k) + 1;
      out += to_string(id) + " 0 obj\n" + (change ? change(id, values[k]) : values[k]) + "\nendobj\n";
    }
    return out;
  }
  // more: into the trailer.
  string classic(const string& more = {}, const std::function<string(int, string)>& change = {}) {
    std::vector<size_t> places;
    string out = body(places, change);
    const size_t start = out.size();
    out += "xref\n0 " + to_string(places.size() + 1) + "\n0000000000 65535 f \n";
    for (const size_t place : places) {
      const string n = to_string(place);
      out += string(10 - n.size(), '0') + n + " 00000 n \n";
    }
    return out + "trailer\n<</Size " + to_string(places.size() + 1) + "/Root 1 0 R" + more + ">>\nstartxref\n"
        + to_string(start) + "\n%%EOF\n";
  }
  // Values without a stream are packed together, and the table of contents is a stream with predicted rows.
  string packed() {
    std::vector<size_t> unused;
    body(unused);
    string out = "%PDF-1.7\n", heads, bodies, rows;
    const int container = static_cast<int>(values.size()) + 1, contents = container + 1;
    int count = 0;
    std::vector<string> row(static_cast<size_t>(contents) + 1);
    row[0] = bigEndian(0, 1) + bigEndian(0, 4) + bigEndian(255, 1);
    for (size_t k = 0; k < values.size(); k++) {
      const string id = to_string(k + 1);
      if (values[k].find("endstream") == string::npos) {
        heads += id + " " + to_string(bodies.size()) + " ";
        bodies += values[k] + " ";
        row[k + 1] = bigEndian(2, 1) + bigEndian(container, 4) + bigEndian(count++, 1);
        continue;
      }
      row[k + 1] = bigEndian(1, 1) + bigEndian(out.size(), 4) + bigEndian(0, 1);
      out += id + " 0 obj\n" + values[k] + "\nendobj\n";
    }
    row[container] = bigEndian(1, 1) + bigEndian(out.size(), 4) + bigEndian(0, 1);
    out += to_string(container) + " 0 obj\n" + stream(flate(heads + bodies), "/Type/ObjStm/Filter/FlateDecode/N "
        + to_string(count) + "/First " + to_string(heads.size())) + "\nendobj\n";
    const size_t start = out.size();
    row[contents] = bigEndian(1, 1) + bigEndian(start, 4) + bigEndian(0, 1);
    string above(6, '\0');
    for (const string& now : row) {
      rows += '\x02';  // the difference to the row above
      for (size_t k = 0; k < now.size(); k++) rows += static_cast<char>(now[k] - above[k]);
      above = now;
    }
    out += to_string(contents) + " 0 obj\n" + stream(flate(rows), "/Type/XRef/Filter/FlateDecode/W[1 4 1]/Root 1 0 R/Size "
        + to_string(row.size()) + "/DecodeParms<</Predictor 12/Columns 6>>") + "\nendobj\n";
    return out + "startxref\n" + to_string(start) + "\n%%EOF\n";
  }

 private:
  int helvetica_ = 0;
};

// ---- protected files, written after ISO 32000-2, 7.6

inline string hash(BCRYPT_ALG_HANDLE kind, size_t size, string bytes) {
  string out(size, '\0');
  const NTSTATUS status = BCryptHash(kind, nullptr, 0, reinterpret_cast<UCHAR*>(bytes.data()),
      static_cast<ULONG>(bytes.size()), reinterpret_cast<UCHAR*>(out.data()), static_cast<ULONG>(size));
  return status == 0 ? out : string();
}
inline string lock(BCRYPT_ALG_HANDLE kind, string secret, string bytes, string start = {}) {
  BCRYPT_KEY_HANDLE key = nullptr;
  string out(bytes.size(), '\0');
  ULONG done = 0;
  if (BCryptGenerateSymmetricKey(kind, &key, nullptr, 0, reinterpret_cast<UCHAR*>(secret.data()),
          static_cast<ULONG>(secret.size()), 0) != 0) {
    return {};
  }
  const NTSTATUS status = BCryptEncrypt(key, reinterpret_cast<UCHAR*>(bytes.data()), static_cast<ULONG>(bytes.size()),
      nullptr, start.empty() ? nullptr : reinterpret_cast<UCHAR*>(start.data()), static_cast<ULONG>(start.size()),
      reinterpret_cast<UCHAR*>(out.data()), static_cast<ULONG>(out.size()), &done, 0);
  BCryptDestroyKey(key);
  return status == 0 ? out : string();
}
inline string hex(string_view bytes) {
  string out = "<";
  for (const char c : bytes) {
    out += "0123456789ABCDEF"[static_cast<unsigned char>(c) >> 4];
    out += "0123456789ABCDEF"[c & 15];
  }
  return out + ">";
}

struct Lock {
  int version = 1, revision = 2;
  size_t keySize = 5;
  const char* method = "";  // V2, AESV2, AESV3
  bool about = true;        // the file's description is protected too
  string password;
};
inline string harder(const string& password, const string& salt) {
  string k = hash(BCRYPT_SHA256_ALG_HANDLE, 32, password + salt);
  for (int round = 0;; round++) {
    string much, e;
    for (int i = 0; i < 64; i++) much += password + k;
    e = lock(BCRYPT_AES_CBC_ALG_HANDLE, k.substr(0, 16), much, k.substr(16, 16));
    int sum = 0;
    for (int i = 0; i < 16; i++) sum += static_cast<unsigned char>(e[i]);
    const BCRYPT_ALG_HANDLE kinds[] = {BCRYPT_SHA256_ALG_HANDLE, BCRYPT_SHA384_ALG_HANDLE, BCRYPT_SHA512_ALG_HANDLE};
    k = hash(kinds[sum % 3], 32 + 16 * static_cast<size_t>(sum % 3), e);
    if (round >= 63 && static_cast<unsigned char>(e.back()) <= round + 1 - 32) return k.substr(0, 32);
  }
}
// The whole file with every stream locked. The drawing is all that matters here; texts beside it stay as they are.
inline string locked(File& file, const Lock& how) {
  const string fileId = "0123456789abcdef", owner(how.revision >= 5 ? 48 : 32, 'o');
  const string filling("\x28\xBF\x4E\x5E\x4E\x75\x8A\x41\x64\x00\x4E\x56\xFF\xFA\x01\x08\x2E\x2E\x00\xB6\xD0\x68\x3E\x80"
                       "\x2F\x0C\xA9\xFE\x64\x53\x69\x7A", 32);
  const auto md5 = [](const string& s) { return hash(BCRYPT_MD5_ALG_HANDLE, 16, s); };
  string key, user, more;
  if (how.revision >= 5) {
    key = "an entirely random key, 32 bytes";
    const auto made = [&](const string& salt) {
      return how.revision == 5 ? hash(BCRYPT_SHA256_ALG_HANDLE, 32, how.password + salt) : harder(how.password, salt);
    };
    user = made("saltsalt") + "saltsaltkeysalt!";
    more = "/OE" + hex(string(32, 'e')) + "/Perms" + hex(string(16, 'p')) + "/UE"
        + hex(lock(BCRYPT_AES_CBC_ALG_HANDLE, made("keysalt!"), key, string(16, '\0')));
  } else {
    const string padded = (how.password + filling).substr(0, 32);
    key = md5(padded + owner + string("\xFC\xFF\xFF\xFF", 4) + fileId + (how.about ? "" : "\xFF\xFF\xFF\xFF"))
              .substr(0, how.keySize);
    if (how.revision == 2) {
      user = lock(BCRYPT_RC4_ALG_HANDLE, key, filling);
    } else {
      for (int k = 0; k < 50; k++) key = md5(key).substr(0, how.keySize);
      user = md5(filling + fileId);
      for (int k = 0; k < 20; k++) {
        string turned = key;
        for (char& c : turned) c = static_cast<char>(c ^ k);
        user = lock(BCRYPT_RC4_ALG_HANDLE, turned, user);
      }
      user += string(16, '\0');
    }
  }
  if (*how.method) {
    more += string("/StmF/StdCF/StrF/StdCF/CF<</StdCF<</AuthEvent/DocOpen/CFM/") + how.method + "/Length "
        + to_string(how.keySize) + ">>>>";
  }
  const string settings = "/ID[" + hex(fileId) + hex(fileId) + "]/Encrypt<</Filter/Standard/V " + to_string(how.version)
      + "/R " + to_string(how.revision) + "/Length " + to_string(how.keySize * 8) + "/P -4/O" + hex(owner) + "/U"
      + hex(user) + more + (how.about ? "" : "/EncryptMetadata false") + ">>";
  return file.classic(settings, [&](int id, string value) {
    const size_t from = value.find("stream\r\n"), end = value.rfind("\nendstream");
    if (from == string::npos) return value;
    string data = value.substr(from + 8, end - from - 8);
    const string method = how.method;
    string own = key;
    if (how.revision < 5) {
      own += {static_cast<char>(id), static_cast<char>(id >> 8), 0, 0, 0};
      own = md5(own + (method == "AESV2" ? "sAlT" : "")).substr(0, std::min<size_t>(key.size() + 5, 16));
    }
    if (method.starts_with("AES")) {
      const size_t rest = 16 - data.size() % 16;
      data += string(rest, static_cast<char>(rest));
      const string start = "sixteen letters!";
      data = start + lock(BCRYPT_AES_CBC_ALG_HANDLE, own, data, start);
    } else {
      data = lock(BCRYPT_RC4_ALG_HANDLE, own, data);
    }
    return stream(data);
  });
}

}  // namespace made
