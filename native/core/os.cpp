#include "os.h"

#include <algorithm>
#include <bcrypt.h>
#include <shlobj.h>

#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <deque>
#include <limits>
#include <mutex>
#include <thread>

using std::string;
using std::wstring;

namespace os {

// ---- text

string utf8(std::wstring_view s) {
  const int size = static_cast<int>(s.size());
  const int n = WideCharToMultiByte(CP_UTF8, 0, s.data(), size, nullptr, 0, nullptr, nullptr);
  string out(n, 0);
  WideCharToMultiByte(CP_UTF8, 0, s.data(), size, out.data(), n, nullptr, nullptr);
  return out;
}

wstring wide(std::string_view s) {
  const int size = static_cast<int>(s.size());
  const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), size, nullptr, 0);
  wstring out(n, 0);
  MultiByteToWideChar(CP_UTF8, 0, s.data(), size, out.data(), n);
  return out;
}

bool sameText(std::wstring_view a, std::wstring_view b) {
  return CompareStringOrdinal(a.data(), static_cast<int>(a.size()), b.data(), static_cast<int>(b.size()),
      TRUE) == CSTR_EQUAL;
}

wstring longPath(const wstring& path) {
  wstring out(GetLongPathNameW(path.c_str(), nullptr, 0), L'\0');
  const DWORD got = GetLongPathNameW(path.c_str(), out.data(), static_cast<DWORD>(out.size()));
  if (got == 0 || got >= out.size()) return path;
  out.resize(got);
  return out;
}
bool samePlace(const wstring& a, const wstring& b) {
  return sameText(a, b) || sameText(longPath(a), longPath(b));
}

string errorText(DWORD code) {
  wchar_t* text = nullptr;
  const DWORD flags = FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS;
  const DWORD n = FormatMessageW(flags, nullptr, code, 0, reinterpret_cast<wchar_t*>(&text), 0, nullptr);
  wstring s = n ? wstring(text, n) : L"Windows error " + std::to_wstring(code);
  LocalFree(text);
  while (!s.empty() && (s.back() == L'\n' || s.back() == L'\r' || s.back() == L' ')) s.pop_back();
  return utf8(s);
}

// ---- surroundings

wstring env(const wchar_t* name) {
  const DWORD n = GetEnvironmentVariableW(name, nullptr, 0);
  if (!n) return {};
  wstring out(n, 0);
  out.resize(GetEnvironmentVariableW(name, out.data(), n));
  return out;
}

wstring folder(REFKNOWNFOLDERID id) {
  PWSTR path = nullptr;
  wstring out;
  if (SUCCEEDED(SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, nullptr, &path))) out = path;
  CoTaskMemFree(path);
  return out;
}

wstring expand(const wstring& s) {
  DWORD n = ExpandEnvironmentStringsW(s.c_str(), nullptr, 0);
  wstring out(n, 0);
  n = ExpandEnvironmentStringsW(s.c_str(), out.data(), n);
  out.resize(n ? n - 1 : 0);
  return out;
}

wstring systemRoot() {
  wchar_t path[MAX_PATH];
  const UINT n = GetSystemWindowsDirectoryW(path, MAX_PATH);
  return n && n < MAX_PATH ? wstring(path, n) : wstring(L"C:\\Windows");
}

wstring programFile() {
  wstring out(MAX_PATH, 0);
  for (;;) {
    const DWORD n = GetModuleFileNameW(nullptr, out.data(), static_cast<DWORD>(out.size()));
    if (n < out.size()) {
      out.resize(n);
      return out;
    }
    out.resize(out.size() * 2);
  }
}

wstring parent(const wstring& path) {
  const auto cut = path.find_last_of(L"\\/");
  if (cut == wstring::npos) return {};
  return cut == 2 && path[1] == L':' ? path.substr(0, 3) : path.substr(0, cut);
}

wstring fileName(const wstring& path) {
  const auto cut = path.find_last_of(L"\\/");
  return cut == wstring::npos ? path : path.substr(cut + 1);
}

wstring join(const wstring& a, std::wstring_view b) {
  if (a.empty()) return wstring(b);
  return a + (a.back() == L'\\' || a.back() == L'/' ? L"" : L"\\") + wstring(b);
}

wstring fullPath(const wstring& path) {
  if (path.empty()) return {};
  DWORD n = GetFullPathNameW(path.c_str(), 0, nullptr, nullptr);
  wstring out(n, 0);
  n = GetFullPathNameW(path.c_str(), n, out.data(), nullptr);
  out.resize(n);
  while (out.size() > 3 && out.back() == L'\\') out.pop_back();
  return out;
}

// ---- files

static unsigned long long join64(DWORD high, DWORD low) { return static_cast<unsigned long long>(high) << 32 | low; }

FileInfo info(const wstring& path) {
  WIN32_FILE_ATTRIBUTE_DATA d;
  FileInfo out;
  if (!GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &d)) return out;
  out.there = true;
  out.folder = d.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY;
  out.link = d.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT;
  out.size = static_cast<long long>(join64(d.nFileSizeHigh, d.nFileSizeLow));
  out.changed = join64(d.ftLastWriteTime.dwHighDateTime, d.ftLastWriteTime.dwLowDateTime);
  // A cloud placeholder (OneDrive) and a deduplicated file also carry a reparse point, but they lead nowhere else.
  if (out.link) {
    WIN32_FIND_DATAW f;
    const HANDLE find = FindFirstFileW(path.c_str(), &f);
    if (find != INVALID_HANDLE_VALUE) {
      FindClose(find);
      out.link = IsReparseTagNameSurrogate(f.dwReserved0);
    }
  }
  return out;
}

bool isFile(const wstring& path) {
  const FileInfo i = info(path);
  return i.there && !i.folder;
}

bool isFolder(const wstring& path) { return info(path).folder; }

long long fileSize(const wstring& path) {
  const FileInfo i = info(path);
  return i.there && !i.folder ? i.size : -1;
}

unsigned long long changed(const wstring& path) { return info(path).changed; }

double unixMs(unsigned long long filetime) { return static_cast<double>(filetime / 10000) - 11644473600000.0; }

bool readFile(const wstring& path, string& out, long long most) {
  out.clear();
  constexpr DWORD share = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
  const Handle file(CreateFileW(path.c_str(), GENERIC_READ, share, nullptr, OPEN_EXISTING, 0, nullptr));
  if (!file) return false;
  // The size belongs to this handle, so a file that grows or is replaced meanwhile is read only up to it.
  LARGE_INTEGER size{};
  if (GetFileType(file.get()) != FILE_TYPE_DISK || !GetFileSizeEx(file.get(), &size) || size.QuadPart > most)
    return false;
  out.resize(static_cast<size_t>(size.QuadPart));
  size_t have = 0;
  while (have < out.size()) {
    DWORD n = 0;
    const DWORD want = static_cast<DWORD>(std::min(out.size() - have, size_t{1} << 26));
    if (!ReadFile(file.get(), out.data() + have, want, &n, nullptr)) {
      out.clear();
      return false;
    }
    if (!n) break;
    have += n;
  }
  out.resize(have);
  return true;
}

bool waitForDisk = true;

static bool writeWhole(const wstring& path, std::string_view data, bool toDisk) {
  const Handle file(CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, 0, nullptr));
  if (!file) return false;
  while (!data.empty()) {
    DWORD n = 0;
    const DWORD want = static_cast<DWORD>(std::min(data.size(), size_t{1} << 26));
    if (!WriteFile(file.get(), data.data(), want, &n, nullptr) || !n) return false;
    data.remove_prefix(n);
  }
  return !toDisk || FlushFileBuffers(file.get());
}

bool writeFile(const wstring& path, std::string_view data) {
  const wstring temp = path + L".writing";
  if (writeWhole(temp, data, waitForDisk) && move(temp, path)) return true;
  const DWORD why = GetLastError();
  DeleteFileW(temp.c_str());
  SetLastError(why);
  return false;
}

bool writeCopy(const wstring& path, std::string_view data) {
  const wstring temp = path + L".writing";
  if (writeWhole(temp, data, false) && MoveFileExW(temp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING)) return true;
  const DWORD why = GetLastError();
  DeleteFileW(temp.c_str());
  SetLastError(why);
  return false;
}

bool toDisk(const std::vector<wstring>& paths) {
  std::atomic<size_t> next{0};
  std::atomic<DWORD> failed{0};
  const auto work = [&] {
    for (size_t i; (i = next++) < paths.size();) {
      const Handle file(CreateFileW(paths[i].c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0,
          nullptr));
      if (!file || !FlushFileBuffers(file.get())) failed = GetLastError();
    }
  };
  std::vector<std::thread> threads;
  for (size_t i = 0; waitForDisk && i < std::min(paths.size(), size_t{16}); i++) threads.emplace_back(work);
  for (std::thread& t : threads) t.join();
  SetLastError(failed);
  return !failed;
}

bool makeFolders(const wstring& path) {
  if (isFolder(path)) return true;
  const wstring up = parent(path);
  if (!up.empty() && up != path && !makeFolders(up)) return false;
  return CreateDirectoryW(path.c_str(), nullptr) || GetLastError() == ERROR_ALREADY_EXISTS;
}

bool removeFile(const wstring& path) {
  if (DeleteFileW(path.c_str())) return true;
  const DWORD why = GetLastError();
  return why == ERROR_FILE_NOT_FOUND || why == ERROR_PATH_NOT_FOUND;
}

bool removeTree(const wstring& path) {
  const FileInfo at = info(path);
  if (!at.there) return true;
  if (!at.folder) return removeFile(path);
  if (!at.link) {
    for (const Entry& e : list(path)) removeTree(join(path, e.name));
  }
  return RemoveDirectoryW(path.c_str());
}

bool move(const wstring& from, const wstring& to) {
  return MoveFileExW(from.c_str(), to.c_str(), MOVEFILE_REPLACE_EXISTING | (waitForDisk ? MOVEFILE_WRITE_THROUGH : 0));
}

std::vector<Entry> list(const wstring& dir) {
  std::vector<Entry> out;
  WIN32_FIND_DATAW f;
  const HANDLE find = FindFirstFileExW(join(dir, L"*").c_str(), FindExInfoBasic, &f, FindExSearchNameMatch, nullptr, 0);
  if (find == INVALID_HANDLE_VALUE) return out;
  do {
    const std::wstring_view name = f.cFileName;
    if (name == L"." || name == L"..") continue;
    Entry e;
    e.name = name;
    e.info.there = true;
    e.info.folder = f.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY;
    e.info.link = (f.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) && IsReparseTagNameSurrogate(f.dwReserved0);
    e.info.size = static_cast<long long>(join64(f.nFileSizeHigh, f.nFileSizeLow));
    e.info.changed = join64(f.ftLastWriteTime.dwHighDateTime, f.ftLastWriteTime.dwLowDateTime);
    out.push_back(std::move(e));
  } while (FindNextFileW(find, &f));
  FindClose(find);
  return out;
}

std::vector<wstring> filesUnder(const wstring& dir) {
  std::vector<wstring> out;
  for (const Entry& e : list(dir)) {
    if (e.info.link) continue;
    if (!e.info.folder) {
      out.push_back(e.name);
      continue;
    }
    for (const wstring& below : filesUnder(join(dir, e.name))) out.push_back(join(e.name, below));
  }
  return out;
}

double freeBytes(const wstring& path) {
  // The folder may not exist yet: the nearest one above it that does is on the same drive.
  for (wstring at = fullPath(path); !at.empty();) {
    ULARGE_INTEGER free{};
    if (GetDiskFreeSpaceExW(at.c_str(), &free, nullptr, nullptr)) return static_cast<double>(free.QuadPart);
    const wstring up = parent(at);
    if (up == at) break;
    at = up;
  }
  return std::numeric_limits<double>::quiet_NaN();
}

// ---- time and randomness

double nowMs() {
  FILETIME now;
  GetSystemTimePreciseAsFileTime(&now);
  return unixMs(join64(now.dwHighDateTime, now.dwLowDateTime));
}

string isoTime(double ms) {
  const auto ticks = static_cast<unsigned long long>((ms + 11644473600000.0) * 10000);
  const FILETIME f{static_cast<DWORD>(ticks), static_cast<DWORD>(ticks >> 32)};
  SYSTEMTIME t;
  if (!FileTimeToSystemTime(&f, &t)) return {};
  char text[40];
  snprintf(text, sizeof text, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute,
           t.wSecond, t.wMilliseconds);
  return text;
}

void randomBytes(void* out, size_t size) {
  const auto status = BCryptGenRandom(nullptr, static_cast<BYTE *>(out), static_cast<ULONG>(size),
      BCRYPT_USE_SYSTEM_PREFERRED_RNG);
  if (status != 0) __fastfail(FAST_FAIL_FATAL_APP_EXIT);  // never continue with guessable values
}

string newId() {
  unsigned char b[16];
  randomBytes(b, sizeof b);
  b[6] = static_cast<unsigned char>((b[6] & 15) | 0x40);
  b[8] = static_cast<unsigned char>((b[8] & 63) | 0x80);
  string out;
  for (int i = 0; i < 16; i++) {
    if (i == 4 || i == 6 || i == 8 || i == 10) out += '-';
    static const char hex[] = "0123456789abcdef";
    out += hex[b[i] >> 4];
    out += hex[b[i] & 15];
  }
  return out;
}

// ---- background work

void work(Task t) {
  // Threads wait for more work, so the 1 s checks do not start a thread each time. The pool is never destroyed: the
  // process may end while one of them still waits for the engine.
  struct Pool {
    std::mutex m;
    std::condition_variable more;
    std::deque<Task> tasks;
    size_t idle = 0;
  };
  static auto* pool = new Pool;
  std::lock_guard lock(pool->m);
  pool->tasks.push_back(std::move(t));
  if (pool->idle >= pool->tasks.size()) {
    pool->more.notify_one();
    return;
  }
  std::thread([] {
    static_cast<void>(CoInitializeEx(nullptr, COINIT_MULTITHREADED));  // a task that needs it finds out by itself
    std::unique_lock lock(pool->m);
    for (;;) {
      pool->idle++;
      const bool got = pool->more.wait_for(lock, std::chrono::seconds(30), [] { return !pool->tasks.empty(); });
      pool->idle--;
      if (!got) return;
      Task task = std::move(pool->tasks.front());
      pool->tasks.pop_front();
      lock.unlock();
      task();
      task = nullptr;
      lock.lock();
    }
  }).detach();
}

bool Cancel::sleep(int ms) const {
  for (const ULONGLONG until = GetTickCount64() + ms; GetTickCount64() < until;) {
    if (wanted()) return false;
    Sleep(std::min(50, ms));
  }
  return !wanted();
}

}  // namespace os
