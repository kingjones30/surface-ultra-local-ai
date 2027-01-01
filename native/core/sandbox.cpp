#include "sandbox.h"

#include <shellapi.h>

#include <thread>

#include "container.h"

using std::string;
using std::wstring;

namespace sandbox {

namespace {

constexpr wchar_t kSwitch[] = L"--reader";
constexpr container::Kind kKind = {L"SuperUltra.Reader", L"Super Ultra reader",
                                   L"Reads documents and pictures for Super Ultra"};
constexpr size_t kMemory = size_t{1536} << 20;

Result no(const string& why) { return {false, {}, why}; }

}  // namespace

Result run(const string& name, std::string_view input, int timeoutMs, size_t most, const os::Cancel& cancel) {
  const string failed = "The protected reader could not start: ";
  container::Pipe in = container::pipe(true), out = container::pipe(false);
  const os::Handle limits = container::job(1, kMemory);
  if (!in.read || !out.read || !limits) return no(failed + os::errorText());
  container::Program program;
  program.exe = os::programFile();
  program.commandLine = L"\"" + program.exe + L"\" " + kSwitch + L" " + os::wide(name);
  program.folder = os::systemRoot();
  program.environment = container::forWindows();
  program.input = in.read.get();
  program.output = out.write.get();
  program.job = limits.get();
  const os::Handle process = container::start(kKind, program);
  if (!process) return no(failed + os::errorText());
  in.read.reset();
  out.write.reset();

  string answer;
  bool whole = false;
  std::thread writer([&] {
    container::sendAll(in.write.get(), input);
    in.write.reset();
  });
  std::thread reader([&] {
    whole = container::readAll(out.read.get(), answer, most + 1);
    if (!whole) TerminateJobObject(limits.get(), 1);
  });
  const ULONGLONG until = GetTickCount64() + timeoutMs;
  bool late = false;
  while (WaitForSingleObject(process.get(), 50) == WAIT_TIMEOUT) {
    late = GetTickCount64() > until;
    if (late || cancel.wanted()) break;
  }
  TerminateJobObject(limits.get(), 1);
  WaitForSingleObject(process.get(), 5000);
  DWORD code = 1;
  GetExitCodeProcess(process.get(), &code);
  writer.join();
  reader.join();
  if (cancel.wanted()) return no("Stopped.");
  if (late) return no("Reading this file took too long, so it was stopped.");
  if (!whole) return no("This file holds more than the app reads.");
  // The first byte says whether it is an answer or a message. A process that died in the middle sent neither.
  if (code != 0 || answer.empty() || (answer[0] != '+' && answer[0] != '-'))
    return no("This file could not be read. It may be damaged.");
  if (answer[0] == '-') return no(answer.substr(1, 300));
  return {true, answer.substr(1), {}};
}

void forget() { container::forget(kKind); }

bool reader(const Jobs& jobs, int& exitCode) {
  if (__argc != 3 || wcscmp(__wargv[1], kSwitch) != 0) return false;
  exitCode = 1;
  const auto job = jobs.find(os::utf8(__wargv[2]));
  if (job == jobs.end()) return true;
  string input, output;
  if (!container::readAll(GetStdHandle(STD_INPUT_HANDLE), input, size_t{512} << 20)) return true;
  const bool ok = job->second(input, output);
  output.insert(output.begin(), ok ? '+' : '-');
  if (container::sendAll(GetStdHandle(STD_OUTPUT_HANDLE), output)) exitCode = 0;
  return true;
}

}  // namespace sandbox
