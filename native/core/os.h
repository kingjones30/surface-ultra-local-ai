// Windows for the parts of the app that have no window: text, files, folders, time, randomness, background work.
#pragma once
#include <windows.h>
#include <shtypes.h>

#include <atomic>
#include <functional>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace os {

// What went wrong, in words for the person at the PC. Thrown inside a call and caught where the call was made.
struct Failure : std::runtime_error {
  using std::runtime_error::runtime_error;
};

// Closes a handle when it goes out of scope.
class Handle {
 public:
  Handle() = default;
  explicit Handle(HANDLE h) : h_(h == INVALID_HANDLE_VALUE ? nullptr : h) {}
  Handle(Handle&& other) noexcept : h_(other.release()) {}
  Handle& operator=(Handle&& other) noexcept {
    if (this != &other) reset(other.release());
    return *this;
  }
  ~Handle() { reset(); }
  HANDLE get() const { return h_; }
  explicit operator bool() const { return h_ != nullptr; }
  HANDLE release() { return std::exchange(h_, nullptr); }
  void reset(HANDLE h = nullptr) {
    if (h_) CloseHandle(h_);
    h_ = h;
  }

 private:
  HANDLE h_ = nullptr;
};

// ---- text
std::string utf8(std::wstring_view s);
std::wstring wide(std::string_view s);
bool sameText(std::wstring_view a, std::wstring_view b);  // as Windows compares file names
std::string errorText(DWORD code = GetLastError());        // Windows' own words for an error, one line

// ---- surroundings
std::wstring env(const wchar_t* name);
std::wstring folder(REFKNOWNFOLDERID id);
std::wstring expand(const std::wstring& s);  // %NAME% parts
std::wstring systemRoot();                   // C:\Windows, from Windows itself and not from the environment
std::wstring programFile();                  // this program
std::wstring parent(const std::wstring& path);
std::wstring fileName(const std::wstring& path);
std::wstring join(const std::wstring& a, std::wstring_view b);
std::wstring longPath(const std::wstring& path);  // without short names such as RUNNER~1
bool samePlace(const std::wstring& a, const std::wstring& b);  // also when one of them has short names
std::wstring fullPath(const std::wstring& path);  // absolute, with . and .. resolved; empty when it is not a path

// ---- files
struct FileInfo {
  bool there = false, folder = false, link = false;
  long long size = 0;
  unsigned long long changed = 0;  // FILETIME
};
FileInfo info(const std::wstring& path);  // of the link itself, when it is one
bool isFile(const std::wstring& path);
bool isFolder(const std::wstring& path);
long long fileSize(const std::wstring& path);          // -1: not there
unsigned long long changed(const std::wstring& path);  // 0: not there
double unixMs(unsigned long long filetime);

constexpr long long kReadMost = 1ll << 30;
bool readFile(const std::wstring& path, std::string& out, long long most = kReadMost);
// Whole or not at all, even if the power fails: a temporary file, forced to the disk, then a rename.
bool writeFile(const std::wstring& path, std::string_view data);
// For a copy that is compared with its original before every use: it does not wait for the disk (about 50 ms a file).
bool writeCopy(const std::wstring& path, std::string_view data);
bool toDisk(const std::vector<std::wstring>& paths);  // waits until these files are on the disk, for all at once
extern bool waitForDisk;  // only tests turn this off: they write thousands of files
bool makeFolders(const std::wstring& path);
bool removeFile(const std::wstring& path);
bool removeTree(const std::wstring& path);  // never follows a link: the link itself goes, what it points to stays
bool move(const std::wstring& from, const std::wstring& to);  // replaces
struct Entry {
  std::wstring name;
  FileInfo info;
};
std::vector<Entry> list(const std::wstring& dir);              // without . and ..; empty when it cannot be read
std::vector<std::wstring> filesUnder(const std::wstring& dir);  // relative paths; links are not followed
double freeBytes(const std::wstring& path);                    // on the drive of this path; NaN when unknown

// ---- time and randomness
double nowMs();                               // milliseconds since 1970
std::string isoTime(double ms);               // 2026-12-30T12:00:00.000Z
void randomBytes(void* out, size_t size);
std::string newId();                          // a random version 4 UUID

// ---- background work
using Task = std::function<void()>;
void work(Task t);  // runs on one of a few background threads

// A flag that is shared by the one who waits and the one who may want it to stop.
class Cancel {
 public:
  Cancel() : flag_(std::make_shared<std::atomic_bool>(false)) {}
  void now() const { *flag_ = true; }
  bool wanted() const { return *flag_; }
  bool sleep(int ms) const;  // false when it was cancelled meanwhile

 private:
  std::shared_ptr<std::atomic_bool> flag_;
};

}  // namespace os
