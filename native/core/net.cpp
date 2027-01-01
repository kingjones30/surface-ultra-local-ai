#include "net.h"

#include <algorithm>
#include <winhttp.h>

#include <limits>
#include <mutex>

#include "logic.h"

using std::string;
using std::string_view;
using std::wstring;

namespace net {

// ---- addresses

bool parse(string_view text, Url& out) {
  if (text.size() > 8192) return false;
  for (const char c : text) {
    if (static_cast<unsigned char>(c) <= 32 || c == '\\' || c == 127) return false;
  }
  const string head = app::lower(text.substr(0, 8));
  out.secure = head.starts_with("https://");
  if (!out.secure && !head.starts_with("http://")) return false;
  text.remove_prefix(out.secure ? 8 : 7);
  const size_t end = std::min(text.find_first_of("/?#"), text.size());
  string_view host = text.substr(0, end);
  if (host.find('@') != string_view::npos) return false;
  out.port = out.secure ? 443 : 80;
  if (const size_t colon = host.find(':'); colon != string_view::npos) {
    const string_view port = host.substr(colon + 1);
    int value = 0;
    if (std::from_chars(port.data(), port.data() + port.size(), value).ptr != port.data() + port.size()) return false;
    if (value < 1 || value > 65535) return false;
    out.port = value;
    host = host.substr(0, colon);
  }
  out.host = app::lower(host);
  if (out.host.empty() || out.host.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789.-") != string::npos)
    return false;
  string_view rest = text.substr(end);
  rest = rest.substr(0, rest.find('#'));
  out.path = rest.empty() || rest[0] != '/' ? "/" + string(rest) : string(rest);
  return true;
}

bool downloadAllowed(string_view url) {
  Url u;
  if (!parse(url, u)) return false;
  if (!u.secure) return u.host == "127.0.0.1";
  for (const string_view site : {"huggingface.co", "hf.co", "githubusercontent.com", "github.com"}) {
    if (u.host == site) return true;
    if (u.host.size() > site.size() && u.host.ends_with(site) && u.host[u.host.size() - site.size() - 1] == '.')
      return true;
  }
  return false;
}

string redirect(string_view from, string_view location) {
  Url base;
  if (!parse(from, base) || location.empty()) return {};
  const string head = app::lower(location.substr(0, 8));
  if (head.starts_with("https://") || (head.starts_with("http://") && !base.secure))
    return string(location);  // never back to plain
  if (location.starts_with("//")) return (base.secure ? "https:" : "http:") + string(location);
  const string root = (base.secure ? "https://" : "http://") + base.host
      + (base.port == (base.secure ? 443 : 80) ? string() : ":" + std::to_string(base.port));
  if (location[0] == '/') return root + string(location);
  if (location.find(':') < location.find_first_of("/?#")) return {};  // another scheme
  const string path = base.path.substr(0, base.path.find('?'));
  return root + path.substr(0, path.rfind('/') + 1) + string(location);
}

string encode(string_view text) {
  static const char hex[] = "0123456789ABCDEF";
  string out;
  for (const unsigned char c : text) {
    if (c && (isalnum(c) || strchr("-_.!~*'()", c))) {
      out += static_cast<char>(c);
    } else {
      out += '%';
      out += hex[c >> 4];
      out += hex[c & 15];
    }
  }
  return out;
}

// ---- one exchange

namespace {

// WinHTTP reports from its own threads. The handle is closed only after its last report, so none arrives too late.
struct Exchange {
  std::mutex m;
  HANDLE told = CreateEventW(nullptr, FALSE, FALSE, nullptr), closed = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  DWORD event = 0, bytes = 0, error = 0;
  HINTERNET connection = nullptr, request = nullptr;

  ~Exchange() {
    if (request) {
      WinHttpCloseHandle(request);
      WaitForSingleObject(closed, 10000);
    }
    if (connection) WinHttpCloseHandle(connection);
    CloseHandle(told);
    CloseHandle(closed);
  }

  static void CALLBACK report(HINTERNET, DWORD_PTR context, DWORD status, void* data, DWORD size) {
    auto* x = reinterpret_cast<Exchange*>(context);
    if (!x) return;
    if (status == WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING) {
      SetEvent(x->closed);
      return;
    }
    std::lock_guard lock(x->m);
    if (status == WINHTTP_CALLBACK_STATUS_REQUEST_ERROR) x->error = static_cast<WINHTTP_ASYNC_RESULT*>(data)->dwError;
    x->event = status;
    x->bytes = size;
    SetEvent(x->told);
  }

  // Waits for the answer to the last call. False: an error, silence for too long, or a cancel.
  bool wait(const Request& r, Answer& a) {
    for (const ULONGLONG began = GetTickCount64();;) {
      if (WaitForSingleObject(told, 100) == WAIT_OBJECT_0) {
        std::lock_guard lock(m);
        if (!error) return true;
        a.error = words(error);
        return false;
      }
      if (r.cancel.wanted()) return a.cancelled = true, false;
      if (GetTickCount64() - began > static_cast<ULONGLONG>(r.stallMs)) {
        a.stalled = true;
        a.error = "No data for " + std::to_string(r.stallMs / 1000) + " s";
        return false;
      }
    }
  }

  static string words(DWORD code) {
    switch (code) {
      case ERROR_WINHTTP_NAME_NOT_RESOLVED: return "the address was not found. Check the internet connection";
      case ERROR_WINHTTP_CANNOT_CONNECT: return "no connection to the server";
      case ERROR_WINHTTP_CONNECTION_ERROR: return "the connection broke";
      case ERROR_WINHTTP_TIMEOUT: return "the server did not answer in time";
      case ERROR_WINHTTP_SECURE_FAILURE: return "the server's certificate was not accepted";
      default: return "network error " + std::to_string(code);
    }
  }
};

HINTERNET session() {
  static const HINTERNET shared = [] {
    const HINTERNET h = WinHttpOpen(L"Super-Ultra", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, nullptr, nullptr,
        WINHTTP_FLAG_ASYNC);
    DWORD protocols = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3;
    WinHttpSetOption(h, WINHTTP_OPTION_SECURE_PROTOCOLS, &protocols, sizeof protocols);
    DWORD http2 = WINHTTP_PROTOCOL_FLAG_HTTP2;
    WinHttpSetOption(h, WINHTTP_OPTION_ENABLE_HTTP_PROTOCOL, &http2, sizeof http2);
    return h;
  }();
  return shared;
}

string header(HINTERNET request, DWORD what) {
  wchar_t text[4096];
  DWORD size = sizeof text;
  if (!WinHttpQueryHeaders(request, what, WINHTTP_HEADER_NAME_BY_INDEX, text, &size, WINHTTP_NO_HEADER_INDEX))
    return {};
  return os::utf8({text, size / sizeof(wchar_t)});
}

// One request without redirects. location: where the server sends us instead.
Answer once(const Request& r, const Url& u, string& location) {
  Answer a;
  Exchange x;
  x.connection = WinHttpConnect(session(), os::wide(u.host).c_str(), static_cast<INTERNET_PORT>(u.port), 0);
  if (x.connection) {
    x.request = WinHttpOpenRequest(x.connection, os::wide(r.method).c_str(), os::wide(u.path).c_str(), nullptr,
        WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES,
        WINHTTP_FLAG_ESCAPE_DISABLE | (u.secure ? WINHTTP_FLAG_SECURE : 0));
  }
  if (!x.request) {
    a.error = Exchange::words(GetLastError());
    return a;
  }
  DWORD off = WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_AUTHENTICATION;
  WinHttpSetOption(x.request, WINHTTP_OPTION_DISABLE_FEATURE, &off, sizeof off);
  DWORD_PTR context = reinterpret_cast<DWORD_PTR>(&x);
  WinHttpSetOption(x.request, WINHTTP_OPTION_CONTEXT_VALUE, &context, sizeof context);
  WinHttpSetStatusCallback(x.request, Exchange::report,
                           WINHTTP_CALLBACK_FLAG_ALL_COMPLETIONS | WINHTTP_CALLBACK_FLAG_HANDLES, 0);

  wstring headers;
  for (const auto& [name, value] : r.headers) headers += os::wide(name + ": " + value + "\r\n");
  if (r.from > 0) headers += L"Range: bytes=" + std::to_wstring(r.from) + L"-\r\n";
  const DWORD size = static_cast<DWORD>(r.body.size());
  void* body = size ? const_cast<char*>(r.body.data()) : nullptr;
  if (!WinHttpSendRequest(x.request, headers.empty() ? nullptr : headers.c_str(), static_cast<DWORD>(-1), body, size,
      size, context)) {
    a.error = Exchange::words(GetLastError());
    return a;
  }
  if (!x.wait(r, a)) return a;
  if (!WinHttpReceiveResponse(x.request, nullptr)) {
    a.error = Exchange::words(GetLastError());
    return a;
  }
  if (!x.wait(r, a)) return a;

  a.status = atoi(header(x.request, WINHTTP_QUERY_STATUS_CODE).c_str());
  if (a.status >= 300 && a.status < 400) {
    location = header(x.request, WINHTTP_QUERY_LOCATION);
    if (!location.empty()) return a;
  }
  const string length = header(x.request, WINHTTP_QUERY_CONTENT_LENGTH);
  const bool good = a.status == 200 || a.status == 206;
  if (r.begun)
    r.begun(a.status, length.empty() ? std::numeric_limits<double>::quiet_NaN() : strtod(length.c_str(), nullptr));
  std::vector<char> block(1 << 18);
  for (;;) {
    if (r.cancel.wanted()) return a.cancelled = true, a;
    if (!WinHttpReadData(x.request, block.data(), static_cast<DWORD>(block.size()), nullptr)) {
      a.error = Exchange::words(GetLastError());
      return a;
    }
    if (!x.wait(r, a)) return a;
    const size_t n = x.bytes;
    if (!n) break;
    if (r.chunk && good) {
      if (!r.chunk(block.data(), n)) return a.cancelled = true, a;
    } else if (a.body.size() + n > r.most) {
      a.error = "the answer is too large";
      return a;
    } else {
      a.body.append(block.data(), n);
    }
  }
  a.complete = true;
  return a;
}

}  // namespace

Answer send(const Request& request) {
  string url = request.url;
  for (int hops = 0; hops <= 6; hops++) {
    Url u;
    if (!request.allowed(url) || !parse(url, u)) {
      Answer a;
      a.refused = true;
      a.error = "That download address is not allowed.";
      return a;
    }
    string location;
    Answer a = once(request, u, location);
    if (location.empty()) return a;
    url = redirect(url, location);
  }
  Answer a;
  a.refused = true;
  a.error = "Too many redirects";
  return a;
}

}  // namespace net
