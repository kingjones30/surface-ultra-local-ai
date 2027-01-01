// How the app starts other programs.
// - Windows' own tools run by their full path. A bare name would be searched in the current folder first, so a
//   powershell.exe in a Downloads folder could run instead.
// - A child gets no token, key or password from the app's environment, and no handle except its own output.
// - Every child belongs to a Windows job, so stopping it also stops what it started, by identity and never by name.
#pragma once
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "os.h"

namespace process {

std::wstring tool(std::wstring_view name);              // powershell, cmd, taskkill, nvidia-smi, explorer, winget
std::wstring findOnPath(std::wstring_view name);  // only absolute PATH entries, only .com and .exe; empty: not there
bool secretName(std::string_view name);                 // an environment variable that looks like a credential
std::wstring quote(const std::vector<std::wstring>& command);  // as CommandLineToArgvW reads it back

struct Options {
  std::wstring dir;                                     // empty: the app's own folder
  std::map<std::wstring, std::wstring> set;             // added to the environment
  std::vector<std::wstring> keep;                       // secret-looking names that this child needs
  std::string input;                                    // written to its input, then closed
  std::function<void(std::string_view)> line;           // each line it prints, output and errors together
  std::function<void(std::string_view)> text;           // instead of line: the raw text of its output
  bool leaveChildren = false;                           // what it started may go on after it ended (the engine)
  bool window = false;                                  // it may show one (an installer)
  bool raw = false;                                     // errors are not collected with the output
  os::Cancel cancel;                                    // ends it at once
  std::function<bool()> stop;                           // true: it may finish what it is doing, for patienceMs
  int patienceMs = 20000;
};
struct Result {
  bool started = false, timedOut = false, cancelled = false;
  int code = -1;
  std::string output, error;                            // error: why it did not start
  bool ok() const { return started && !timedOut && !cancelled && code == 0; }
};
// Runs a program to its end. timeoutMs 0: no limit. On a timeout or a cancel the whole tree is ended.
Result run(const std::vector<std::wstring>& command, int timeoutMs, const Options& options = {});
bool open(const std::wstring& program, std::string& error);  // starts it and does not wait
// Hands an address to the browser: http and https, and one page of Windows' own settings.
bool openLink(const std::string& address, std::string& error);
unsigned long listener(int port);  // the process that listens on this port of the PC; 0: none

// One job per key ("build", "script:Setup-NPU.ps1"), so the same work never runs twice and can be stopped from
// another page. Everything still running is ended when the app quits.
class Tracked {
 public:
  bool begin(const std::string& key, const os::Cancel& cancel);  // false: already running
  void end(const std::string& key);
  bool running(const std::string& key) const;
  bool stop(const std::string& key);
  void stopAll();
  bool settle(int ms) const;  // waits until all of them have ended

 private:
  struct State;
  std::shared_ptr<State> state_ = make();
  static std::shared_ptr<State> make();
};

}  // namespace process
