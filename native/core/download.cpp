#include "download.h"

#include <algorithm>
#include <cmath>

#include "trust.h"

using std::string;
using std::wstring;

namespace download {

namespace {

bool gone(int status) { return status == 401 || status == 403 || status == 404 || status == 410; }
bool worthRetrying(const net::Answer& a) {
  if (a.refused) return false;
  return a.status == 0 || a.status == 200 || a.status == 206 || a.status == 408 || a.status == 425 || a.status == 429
      || a.status >= 500;
}

// Appends to the .part file. Nobody else can write to it meanwhile.
struct Part {
  const Job& job;
  wstring path;
  os::Handle file;
  double have = 0, total = 0, shown = 0;
  ULONGLONG shownAt = 0;
  string diskError;
  bool tooMuch = false;  // the server sends more than the file has: not the file we want

  bool open(bool append) {
    file.reset(CreateFileW(path.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr, append ? OPEN_ALWAYS : CREATE_ALWAYS,
        0, nullptr));
    if (file.get() == INVALID_HANDLE_VALUE) file.release();
    LARGE_INTEGER end{};
    if (!file || !SetFilePointerEx(file.get(), {}, &end, FILE_END)) return diskError = os::errorText(), false;
    have = shown = static_cast<double>(end.QuadPart);
    shownAt = GetTickCount64();
    return true;
  }
  bool write(const char* data, size_t size) {
    DWORD n = 0;
    if (!WriteFile(file.get(), data, static_cast<DWORD>(size), &n, nullptr) || n != size)
      return diskError = os::errorText(), false;
    have += static_cast<double>(size);
    if (total > 0 && have > total) return tooMuch = true, false;
    const ULONGLONG now = GetTickCount64();
    if (now - shownAt >= 300) {
      tell("downloading", (have - shown) * 1000 / static_cast<double>(now - shownAt));
      shown = have;
      shownAt = now;
    }
    return true;
  }
  void tell(const char* state, double speed = 0) const {
    if (job.tell) job.tell({state, have, total, speed});
  }
};

}  // namespace

End run(const Job& job, string& error) {
  error.clear();
  if (!trust::isSha256(job.sha256)) return error = job.name + ": there is no SHA-256 for it, so the file was not used.",
      End::failed;
  if (!os::makeFolders(os::parent(job.path))) return error = "The folder could not be made: " + os::errorText(),
      End::failed;
  Part part{job, job.path + L".part"};
  part.total = job.size;

  // The name and the size may match while the bytes are wrong (a copy the user placed, a file the publisher replaced).
  if (const auto size = static_cast<double>(os::fileSize(job.path)); size >= 0 && (job.size == 0 || size == job.size)) {
    if (trust::sameHash(trust::sha256File(job.path), job.sha256)) {
      part.have = part.total = size;
      part.tell("done");
      return End::done;
    }
    if (!os::removeFile(job.path)) return error = job.name + " could not be replaced: " + os::errorText(), End::failed;
  }
  if (job.size > 0 && static_cast<double>(os::fileSize(part.path)) > job.size) os::removeFile(part.path);

  int stuck = 0;
  for (bool complete = false; !complete;) {
    part.have = static_cast<double>(std::max(0ll, os::fileSize(part.path)));
    if (job.stop.wanted()) return End::stopped;
    if (job.size > 0 && part.have == job.size) break;
    const double before = part.have;
    bool restart = false;
    net::Request r;
    r.url = job.url;
    r.from = static_cast<long long>(part.have);
    r.stallMs = job.stallMs;
    r.cancel = job.stop;
    r.begun = [&](int status, double length) {
      if (status != 200 && status != 206) return;
      if (!part.open(status == 206)) return;
      if (job.size == 0 && std::isfinite(length)) part.total = part.have + length;
      part.tell("downloading");
    };
    r.chunk = [&](const char* data, size_t size) { return part.file && part.write(data, size); };
    const net::Answer a = net::send(r);
    part.file.reset();
    if (!part.diskError.empty()) return error = job.name + " could not be written: " + part.diskError, End::failed;
    if (job.stop.wanted()) return End::stopped;
    if (part.tooMuch) {
      os::removeFile(part.path);
      return error = job.name + ": the server sent more data than the file has, so it was not used.", End::failed;
    }
    if (a.status == 416) {
      restart = true;  // the server will not go on from here: the file behind the address changed
    } else if (gone(a.status)) {
      return error = job.name + ": the server answered HTTP " + std::to_string(a.status)
          + ". The publisher moved or removed this file.", End::failed;
    } else if (!worthRetrying(a)) {
      return error = job.name + ": "
          + (a.error.empty() ? "the server answered HTTP " + std::to_string(a.status) : a.error), End::failed;
    }
    part.have = static_cast<double>(std::max(0ll, os::fileSize(part.path)));
    if (restart || (part.total > 0 && part.have > part.total)) os::removeFile(part.path);
    complete = a.complete && (a.status == 200 || a.status == 206) && (part.total == 0 || part.have == part.total);
    if (complete) break;
    stuck = part.have > before ? 0 : stuck + 1;
    if (stuck >= job.tries) {
      const string last = !a.error.empty() ? a.error : "HTTP " + std::to_string(a.status);
      return error = job.name + ": no data arrived in " + std::to_string(stuck) + " tries in a row (last error: " + last
          + "). Check the internet connection, then download again to resume.", End::failed;
    }
    part.tell("downloading");
    if (!job.stop.sleep(job.waitMs(stuck))) return End::stopped;
  }

  // Held open from the check to the rename, so what was checked is what gets the final name.
  const os::Handle held(CreateFileW(part.path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr,
      OPEN_EXISTING, 0, nullptr));
  part.tell("verifying");
  const string got = trust::sha256File(part.path, [&](double) { return !job.stop.wanted(); });
  if (job.stop.wanted()) return End::stopped;
  if (!trust::sameHash(got, job.sha256)) {
    os::removeFile(part.path);  // a whole file that fails can never pass later
    return error = job.name
        + ": the download does not match its SHA-256, so it was deleted. If this happens again, the publisher replaced the file.",
        End::failed;
  }
  if (!os::move(part.path, job.path)) return error = job.name + " could not be put in place: " + os::errorText(),
      End::failed;
  part.have = part.total = static_cast<double>(os::fileSize(job.path));
  part.tell("done");
  return End::done;
}

}  // namespace download
