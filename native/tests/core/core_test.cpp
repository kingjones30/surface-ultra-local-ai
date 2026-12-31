// The core's foundations against broken and hostile input. core_test FOLDER [section]; FOLDER\cases is made by
// archive_cases.mjs, FOLDER\engine.exe is fake_engine.
#include "test.h"
#include <shellapi.h>
#include <random>
#include "archive.h"
#include "download.h"
#include "logic.h"
#include "net.h"
#include "paths.h"
#include "programs.h"
#include "trust.h"
#include "updates.h"
using std::string;
using std::wstring;
using namespace test;
namespace {
void files() {
  const wstring dir = fresh(L"files"), file = os::join(dir, L"a.txt");
  string back;
  check(os::writeFile(file, "one") && os::writeFile(file, "two") && os::readFile(file, back) && back == "two",
      "writing replaces");
  check(os::list(dir).size() == 1, "no temporary file is left");
  check(!os::readFile(file, back, 2), "a file above the limit is not read");
  const os::Handle open(CreateFileW(file.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0,
      nullptr));
  check(!os::writeFile(file, "three") && os::readFile(file, back) && back == "two"
      && os::list(dir).size() == 1, "a file in use stays as it was");
  // A junction inside a tree: removing the tree leaves what it points to.
  const wstring outside = fresh(L"outside"), tree = os::join(dir, L"tree");
  os::writeFile(os::join(outside, L"keep.txt"), "keep");

  os::waitForDisk = true;
  std::vector<wstring> many;
  bool written = true;
  for (int n = 0; n < 40; n++) {
    many.push_back(os::join(outside, L"many" + std::to_wstring(n)));
    written = written && os::writeCopy(many.back(), std::to_string(n));
  }
  check(written && os::toDisk(many) && os::toDisk({}), "many files are waited for at once");
  many.push_back(os::join(outside, L"none"));
  check(!os::toDisk(many) && !os::isFile(many.back()), "a file that is not there is noticed, and not made");
  os::waitForDisk = false;

  os::makeFolders(os::join(tree, L"sub"));
  os::writeFile(os::join(tree, L"sub\\x.txt"), "x");
  process::run({process::tool(L"cmd"), L"/c", L"mklink", L"/J", os::join(tree, L"door"), outside}, 10000);
  check(os::info(os::join(tree, L"door")).link, "the junction was made");
  check(os::filesUnder(tree).size() == 1, "a listing does not follow a junction");
  const paths::Checked through = paths::realFileInside(tree, os::join(tree, L"door\\keep.txt"));
  check(!through.ok, "a file behind a junction is not inside");
  check(paths::realFileInside(tree, os::join(tree, L"sub\\x.txt")).ok, "a real file is inside");
  check(!paths::realFileInside(tree, os::join(tree, L"sub\\..\\..\\a.txt")).ok,
      "a parent path is not inside");
  check(!paths::deletable(os::utf8(os::join(tree, L"door\\keep.txt")), tree, {}, {}).ok,
      "nothing is deleted through a junction");
  check(!paths::deletable(os::utf8(os::join(outside, L"keep.txt")), tree, {}, {}).ok,
      "nothing outside is deleted");
  check(paths::deletable(os::utf8(os::join(outside, L"keep.txt")), tree, {os::join(outside, L"keep.txt")},
      {}).ok,
      "a known file outside may be deleted");
  check(os::removeTree(tree) && !os::isFolder(tree) && os::isFile(os::join(outside, L"keep.txt")),
      "removing a tree leaves what a junction points to");
}

void values() {
  Json list;
  check(Json::parse(R"({"paths": ["C:\\one", "two"], "text": "x"})", list), "a value is read");
  const Json& paths = list["paths"];
  check(paths[0].string() == "C:\\one" && paths[1].string() == "two", "[0] is the first of a list, not a name");
  check(!paths[2] && !list["text"][0] && !list[0], "beyond the end, and of what is no list, there is nothing");
  check(Json(paths)[0].string() == "C:\\one", "a value that is about to go away hands out a copy");
}

void pathRules() {
  for (const char* p : {"\\\\?\\C:\\x", "\\\\.\\C:", "\\\\server\\share\\x", "//server/share", "C:\\con",
      "C:\\a\\nul.txt", "C:\\a\\COM1", "C:\\x:stream", "C:\\a\\lpt9.gguf", "C:\\a\nb", "relative\\x",
      "C:relative", ""}) {
    check(!paths::rejected(p).empty() || !paths::folderProblem(p, {}).empty(),
        string("a path that must be refused: ") + p);
  }
  check(!paths::rejected(string("C:\\a\0b", 6)).empty(), "a path with a zero in it");
  check(paths::rejected("D:\\models\\Größe 1").empty(), "an ordinary path");
  for (const char* n : {"a/b", "a\\b", "..", ".", "", "a:b", "nul", "aux.gguf", "C:x", "a\x01", "a."})
    check(!paths::safeSaveAs(n), string("not one plain file name: ") + n);
  check(paths::safeSaveAs("Model-Q4_K_M.gguf"), "a plain file name");
  check(paths::inside(L"C:\\m", L"c:\\M\\x") && !paths::inside(L"C:\\m", L"C:\\mm\\x")
      && !paths::inside(L"C:\\m", L"C:\\m\\..\\x"), "inside is not a matter of the first letters");
  const paths::Limits limits{{L"C:\\Program Files\\Super Ultra"}};
  check(!paths::folderProblem("C:\\Program Files\\Super Ultra\\x", limits).empty()
      && !paths::folderProblem(os::utf8(os::systemRoot()) + "\\Temp", limits).empty(),
      "no folder in Windows or in the program");
}

void programs() {
  std::mt19937 random(7);
  bool all = true;
  for (int round = 0; round < 3000; round++) {
    std::vector<wstring> command = {L"x.exe"};
    for (int i = 0; i < 4; i++) {
      wstring a;
      for (int n = random() % 9; n > 0; n--) a += L"\\\\\"\" \tab%&|^é"[random() % 13];
      command.push_back(a);
    }
    int count = 0;
    wchar_t **back = CommandLineToArgvW(process::quote(command).c_str(), &count);
    bool ok = count == static_cast<int>(command.size());
    for (int i = 0; ok && i < count; i++) ok = command[i] == back[i];
    LocalFree(back);
    all = all && ok;
  }
  check(all, "3,000 command lines are read back as they were meant");
  for (const char* n : {"HF_TOKEN", "GITHUB_PAT", "AZURE_CLIENT_SECRET", "MY_API_KEY", "db-password",
      "OPENAI_APIKEY", "MYKEY", "GH_BEARER", "SESSION_COOKIE", "AWS_SECRET_ACCESS_KEY", "SSH_AUTH_SOCK", "NPM_CREDENTIALS"}) {
    check(process::secretName(n), string("a secret's name: ") + n);
  }
  for (const char* n : {"PATH", "TEMP", "COMPUTERNAME", "PROCESSOR_ARCHITECTURE", "SURFACE_ULTRA_ROUTERPORT",
      "KEYBOARD"})
    check(!process::secretName(n), string("not a secret's name: ") + n);
  for (const char* n : {"ghp_", "gho_", "ghu_", "ghs_", "ghr_"}) {
    const string token = string(n) + "Abcdefghij0123456789";
    check(app::redact("signed in with " + token + " today").find(token) == string::npos,
        string("a GitHub token never reaches the log: ") + n);
  }
  SetEnvironmentVariableW(L"HF_TOKEN", L"leak-me");
  SetEnvironmentVariableW(L"KEEP_TOKEN", L"wanted");
  process::Options o;
  o.set = {{L"ADDED", L"yes"}};
  o.keep = {L"KEEP_TOKEN"};
  process::Result r = process::run({process::tool(L"cmd"), L"/c", L"set"}, 20000, o);
  check(r.ok() && r.output.find("leak-me") == string::npos && r.output.find("ADDED=yes") != string::npos
      && r.output.find("KEEP_TOKEN=wanted") != string::npos,
      "a program gets no secret, except one that it needs");
  // A program with a Windows tool's name in the current folder must not run.
  const wstring dir = fresh(L"planted");
  CopyFileW(os::join(g_work, L"engine.exe").c_str(), os::join(dir, L"powershell.exe").c_str(), FALSE);
  CopyFileW(os::join(g_work, L"engine.exe").c_str(), os::join(dir, L"copilot.exe").c_str(), FALSE);
  SetCurrentDirectoryW(dir.c_str());
  check(paths::inside(os::systemRoot(), process::tool(L"powershell"))
      && paths::inside(os::systemRoot(), process::tool(L"cmd")), "Windows' tools run by their full path");
  const wstring before = os::env(L"PATH");
  SetEnvironmentVariableW(L"PATH", (L".;;relative;\"" + dir + L"\\\";" + before).c_str());
  check(os::sameText(process::findOnPath(L"copilot"), os::join(dir, L"copilot.exe")),
      "an absolute PATH entry is found, a relative one is not used");
  SetEnvironmentVariableW(L"PATH", (L".;relative;" + os::systemRoot()).c_str());
  check(process::findOnPath(L"copilot").empty(), "the current folder is not searched");
  SetEnvironmentVariableW(L"PATH", before.c_str());
  SetCurrentDirectoryW(g_work.c_str());
  // A tree: the shell starts another program; stopping ends both.
  const ULONGLONG began = GetTickCount64();
  r = process::run({process::tool(L"cmd"), L"/c", L"ping -n 60 127.0.0.1"}, 1500);
  check(r.started && r.timedOut && GetTickCount64() - began < 10000,
      "a program that takes too long is ended with what it started");
  o = {};
  std::thread later([stop = o.cancel] {
    Sleep(500);
    stop.now();
  });
  r = process::run({process::tool(L"cmd"), L"/c", L"ping -n 60 127.0.0.1"}, 0, o);
  later.join();
  check(r.cancelled && !r.ok(), "a program can be stopped");
  o = {};
  o.stop = [] { return true; };
  r = process::run({process::tool(L"cmd"), L"/c", L"ping -n 2 127.0.0.1 >nul & exit 5"}, 0, o);
  check(!r.cancelled && r.code == 5, "one that is asked to stop may finish what it is doing");
  o.patienceMs = 700;
  r = process::run({process::tool(L"cmd"), L"/c", L"ping -n 60 127.0.0.1"}, 0, o);
  check(r.cancelled, "but not for ever");
  o = {};
  o.input = string(300000, 'x') + "\r\nlast\r\n";
  r = process::run({os::join(os::systemRoot(), L"System32\\findstr.exe"), L"/n", L"last"}, 20000, o);
  check(r.ok() && r.output.find("2:last") != string::npos, "a long input arrives whole");
  check(!process::run({os::join(dir, L"none.exe")}, 1000).started,
      "a missing program is an answer, not a crash");
  // Windows lets programs of one Store package share a job, which refused all but the first of ours.
  if (const wstring winget = process::tool(L"winget");
      GetFileAttributesW(winget.c_str()) != INVALID_FILE_ATTRIBUTES) {
    std::atomic<int> started{0};
    std::vector<std::thread> many;
    for (int i = 0; i < 6; i++) many.emplace_back([&] {
      started += process::run({winget, L"--version"}, 30000).started;
    });
    for (auto& t : many) t.join();
    check(started == 6, "six Store programs at once all start");
  }
}

void addresses() {
  net::Url u;
  check(net::parse("https://huggingface.co/a/b?c=1#frag", u) && u.secure && u.host == "huggingface.co"
      && u.path == "/a/b?c=1" && u.port == 443, "an address in its parts");
  for (const char* a : {"https://user@huggingface.co/", "https://huggingface.co:x/", "ftp://github.com/",
      "https:///x", "https://git hub.com/", "https://", "", "https://github.com\\@evil.com/",
      "https://github.com:99999/"}) {
    check(!net::parse(a, u) || !net::downloadAllowed(a), string("an address that must be refused: ") + a);
  }
  for (const char* a : {"http://huggingface.co/x", "https://evil.com/huggingface.co",
      "https://huggingface.co.evil.com/x", "https://nothuggingface.co/x", "http://127.0.0.1.evil.com/",
      "http://10.0.0.1/", "file:///C:/x", "https://127.0.0.1@evil.com/"}) {
    check(!net::downloadAllowed(a), string("not a place to download from: ") + a);
  }
  for (const char* a : {"https://github.com/x", "https://objects.githubusercontent.com/x",
      "https://cdn-lfs.hf.co/x", "https://HuggingFace.co/x", "http://127.0.0.1:9961/x"})
    check(net::downloadAllowed(a), string("a place to download from: ") + a);
  same(net::redirect("https://github.com/a/b", "/c?d"), "https://github.com/c?d",
      "a redirect on the same server");
  check(net::redirect("https://github.com/a", "http://github.com/a").empty()
      && net::redirect("https://github.com/a", "http://127.0.0.1/").empty(),
      "a redirect cannot drop the encryption");
  same(net::encode("a b/ü&=%"), "a%20b%2F%C3%BC%26%3D%25", "a part of an address");
}

void links() {
  // Nothing is opened here: each of these must be refused before Windows hears of it.
  for (const char* text : {"", "calc.exe", "C:\\Windows\\System32\\calc.exe", "file:///C:/Windows/System32/calc.exe",
           "javascript:alert(1)", "ms-settings:privacy", "windowsdefender://threat", "search-ms:query=x", "https://",
           "https://user:pass@example.com/", "https://exa mple.com/", "\\\\server\\share\\x.exe"}) {
    string error;
    check(!process::openLink(text, error) && error == "That address is not allowed.",
        string("a link that is refused: ") + text);
  }
}

void archives() {
  const wstring cases = os::join(g_work, L"cases");
  int seen = 0;
  for (const os::Entry& e : os::list(cases)) {
    const bool raw = e.name.ends_with(L".raw"), zlib = e.name.ends_with(L".zlib");
    if (!raw && !zlib) continue;
    string packed, want, got;
    os::readFile(os::join(cases, e.name), packed);
    os::readFile(os::join(cases, e.name.substr(0, e.name.find(L'.')) + L".want"), want);
    const auto unpack = zlib ? archive::inflateZlib : archive::inflate;
    seen++;
    check(unpack(packed, got, want.size()) && got == want, "unpacking " + os::utf8(e.name));
    if (want.empty()) continue;
    check(!unpack(packed, got, want.size() - 1), "a result above the limit is refused: " + os::utf8(e.name));
    check(!unpack(std::string_view(packed).substr(0, packed.size() / 2), got, want.size()),
        "half a file is refused: " + os::utf8(e.name));
  }
  check(seen == 36, "all samples were there");
  // Damage at every place of a small stream must never crash or grow without limit.
  string packed, got;
  os::readFile(os::join(cases, L"text.best.raw"), packed);
  std::mt19937 random(3);
  for (int i = 0; i < 20000; i++) {
    string broken = packed;
    for (int n = 1 + random() % 4; n > 0; n--) broken[random() % broken.size()] = static_cast<char>(random());
    archive::inflate(broken, got, 100000);
    if (got.size() > 100000) return check(false, "damaged data grew above the limit");
  }
  check(true, "20,000 damaged streams");
  string error;
  const wstring dir = fresh(L"unpacked"), inner = os::join(dir, L"a\\b");
  check(archive::unpack(os::join(cases, L"good.zip"), inner, error)
      && os::fileSize(os::join(inner, L"llama-server.exe")) == 300000
      && os::isFile(os::join(inner, L"sub\\Größe.txt")), "a good zip: " + error);
  const wstring tight = fresh(L"unpacked-small");
  check(!archive::unpack(os::join(cases, L"good.zip"), tight, error, 300000) && os::filesUnder(tight).empty(),
      "a zip above the limit is refused before anything is written: " + error);
  for (const os::Entry& e : os::list(cases)) {
    if (!e.name.starts_with(L"bad-")) continue;
    const wstring to = fresh(L"unpacked-bad"), target = os::join(to, L"a\\b");
    error.clear();
    const bool ok = archive::unpack(os::join(cases, e.name), target, error);
    check(!ok && !error.empty(), "refused: " + os::utf8(e.name));
    check(os::filesUnder(to).empty(), "nothing was written: " + os::utf8(e.name));
  }
}

void fingerprints() {
  same(trust::sha256(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "SHA-256 of nothing");
  same(trust::sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      "SHA-256 of abc");
  const wstring file = os::join(fresh(L"trust"), L"x");
  os::writeFile(file, string(5 << 20, 'z'));
  string whole;
  os::readFile(file, whole);
  same(trust::sha256File(file), trust::sha256(whole), "a file in pieces");
  check(trust::sha256File(file, [](double) { return false; }).empty(), "hashing can be stopped");
  check(!trust::sameHash("", "") && trust::sameHash(string(64, 'A'), string(64, 'a'))
      && !trust::isSha256("abc") && !trust::isSha256(string(64, 'g')), "comparing fingerprints");
  const string secret = "a sign-in \xC3\xBC", kept = trust::protect(secret);
  check(!kept.empty() && kept.find("sign-in") == string::npos && trust::unprotect(kept) == secret,
      "a secret comes back for this user");
  string broken = kept;
  broken[broken.size() / 2] ^= 1;
  check(trust::unprotect(broken).empty() && trust::unprotect("rubbish").empty(), "a damaged secret does not");
  check(trust::signatureOf(os::join(g_work, L"engine.exe")).state == trust::Signature::unsignedFile,
      "an unsigned program is known as such");
  const trust::Signature windows = trust::signatureOf(os::join(os::systemRoot(), L"explorer.exe"));
  check(windows.state == trust::Signature::valid && windows.publisher == "Microsoft Windows",
      "Windows' own signature, publisher: " + windows.publisher);
  // One changed byte breaks a signature.
  const wstring changed = os::join(g_work, L"trust\\changed.exe");
  string program;
  os::readFile(os::join(os::systemRoot(), L"explorer.exe"), program);
  program[program.size() / 3] ^= 1;
  os::writeFile(changed, program);
  check(trust::signatureOf(changed).state != trust::Signature::valid, "a changed program is not trusted");
  check(!updates::refuse(changed, "1.0.0", "2.0.0").empty()
      && !updates::refuse(os::join(os::systemRoot(), L"explorer.exe"), "1.0.0", "2.0.0").empty(),
      "an update from somebody else is refused");
}

void versions() {
  const char* order[] = {"1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2",
      "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "1.0.1-nightly.20261224.7", "1.0.1-nightly.20261225.1", "1.0.1",
      "1.0.10", "1.2.0", "2.0.0"};
  bool all = true;
  for (int i = 0; i < 14; i++) {
    for (int k = 0; k < 14; k++) all = all
        && updates::compare(order[i], order[k]) == (i < k ? -1 : i > k ? 1 : 0);
  }
  check(all, "versions in semver order");
  check(updates::compare("v1.2.3", "1.2.3+build.5") == 0, "a v and build notes do not count");
  for (const char* v : {"", "1", "1.2", "1.2.x", "01.2.3", "1.2.3-", "1.2.3-a..b", "1.2.3.4", "latest",
      "1.2.3-a b"})
    check(!updates::compare(v, "1.0.0"), string("not a version: ") + v);
  updates::Offer o;
  const string hash(64, 'a');
  const auto feed = [&](const char* version, const char* file, const string& sha, const char* size) {
    return updates::readFeed(string("{\"version\":\"") + version + "\",\"file\":\"" + file
        +"\",\"sha256\":\"" + sha + "\",\"size\":" + size + "}", o);
  };
  check(feed("1.2.3", "SuperUltra-Native-Setup-1.2.3.exe", hash, "5000000"), "a good update list");
  check(!feed("1.2.3", "../x.exe", hash, "5") && !feed("1.2.3", "x.msi", hash, "5")
      && !feed("1.2.3", "https://evil.com/x.exe", hash, "5") && !feed("one", "x.exe", hash, "5")
      && !feed("1.2.3", "x.exe", "abc", "5") && !feed("1.2.3", "x.exe", hash, "-1")
      && !feed("1.2.3", "x.exe", hash, "1e30") && !updates::readFeed("<html>", o)
      && !updates::readFeed("[]", o), "a bad update list");
  const string repo = "https://github.com/one/two", list = "/native-update.json";
  check(updates::feedOf(repo, true, "stable") == repo + "/releases/download/native-beta" + list
      && updates::feedOf(repo, true, "nightly") == updates::feedOf(repo, true, "stable"), "a beta asks the beta's release");
  check(updates::feedOf(repo, false, "stable") == repo + "/releases/latest/download" + list
      && updates::feedOf(repo, false, "nightly") == repo + "/releases/download/native-nightly" + list, "others their own");
  check(updates::compare("2.0.0-beta.2", "2.0.0-beta.1") == 1 && updates::compare("2.0.0-beta.10", "2.0.0-beta.9") == 1
      && updates::compare("2.0.0", "2.0.0-beta.10") == 1, "each beta is newer, and the finished version newer still");
}

// ---- downloads from a server that misbehaves
void downloads() {
  string data(3 << 20, 0);
  std::mt19937 random(1);
  for (char& c : data) c = static_cast<char>(random());
  const string hash = trust::sha256(data);
  std::atomic<int> count{0};
  std::mutex m;
  std::vector<string> ranges;
  const auto from = [&](const Asked& a) {
    const string r = a.header("Range");
    std::lock_guard lock(m);
    ranges.push_back(r);
    return r.empty() ? size_t{0}
    : static_cast<size_t>(strtoull(r.c_str() + 6, nullptr, 10));
  };
  const auto part = [&](size_t start) {
    if (!start) return Server::page(data);
    return Server::page(data.substr(start), "206 Partial Content", "Content-Range: bytes "
        +std::to_string(start) + "-" + std::to_string(data.size() - 1) + "/" + std::to_string(data.size())
        +"\r\n");
  };
  Server elsewhere([&](const Asked &, SOCKET k) { Server::send(k, Server::page(data)); });
  Server server([&](const Asked& a, SOCKET k) {
    const int n = ++count;
    const size_t start = from(a);
    if (a.path == "/good") return Server::send(k, part(start));
    if (a.path == "/moved")
      return Server::send(k, Server::page("", "302 Found", "Location: " + elsewhere.url("/x") + "\r\n"));
    if (a.path == "/away")
      return Server::send(k, Server::page("", "302 Found", "Location: https://example.com/x\r\n"));
    if (a.path == "/round") return Server::send(k, Server::page("", "302 Found", "Location: /round\r\n"));
    if (a.path == "/cut") return Server::send(k, n < 4 ? part(start).substr(0, 900000) : part(start));
    if (a.path == "/busy")
      return Server::send(k, n < 3 ? Server::page("later", "503 Service Unavailable") : part(start));
    if (a.path == "/norange") return Server::send(k, Server::page(data));
    if (a.path == "/gone") return Server::send(k, Server::page("no", "404 Not Found"));
    if (a.path == "/wrong") return Server::send(k, Server::page(string(data.size(), 'x')));
    if (a.path == "/web") return Server::send(k, Server::page("<html>sign in</html>"));
    if (a.path == "/endless") {
      Server::send(k, "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n");
      for (int i = 0; i < 40; i++) Server::send(k, string(1 << 20, 'x'));
      return;
    }
    if (a.path == "/silent") {
      Server::send(k, n < 2 ? part(start).substr(0, 700000) : part(start));
      if (n < 2) Sleep(2500);
      return;
    }
    if (a.path == "/slow") {
      const string all = part(start);
      for (size_t at = 0; at < all.size(); at += 100000) {
        Server::send(k, all.substr(at, 100000));
        Sleep(20);
      }
    }
  });
  const wstring dir = fresh(L"downloads");
  int number = 0;
  const auto job = [&](const string& path) {
    count = 0;
    ranges.clear();
    download::Job j;
    j.url = server.url(path);
    j.sha256 = hash;
    j.name = "The file";
    j.size = static_cast<double>(data.size());
    j.path = os::join(dir, L"f" + std::to_wstring(number++));
    j.stallMs = 1000;
    j.tries = 3;
    j.waitMs = [](int) { return 10; };
    return j;
  };
  const auto get = [&](const string& path, bool ok, const string& what, const string& said = {}) {
    const download::Job j = job(path);
    string error, got;
    const download::End end = download::run(j, error);
    if (ok) {
      os::readFile(j.path, got);
      check(end == download::End::done && got == data && !os::isFile(j.path + L".part"), what + " " + error);
    } else {
      check(end == download::End::failed && !os::isFile(j.path)
          && app::lower(error).find(said) != string::npos, what + " said: " + error);
    }
  };
  get("/good", true, "a plain download");
  get("/moved", true, "a redirect that is allowed");
  get("/away", false, "a redirect to another place");
  get("/round", false, "a redirect in a circle");
  get("/cut", true, "a connection that breaks three times");
  check(ranges.size() == 4 && ranges[1].size() > 11
      && atoi(ranges[3].c_str() + 6) > atoi(ranges[1].c_str() + 6), "it went on where it was");
  get("/busy", true, "a busy server");
  get("/gone", false, "a file that is gone");
  check(count == 1, "a file that is gone is asked for once");
  get("/wrong", false, "other bytes than expected", "sha-256");
  get("/web", false, "a web page instead of the file");
  get("/endless", false, "a server that never ends", "more data");
  check(count == 1, "and it is asked only once");
  get("/silent", true, "a server that goes quiet");
  // What was there before: a part, a wrong part, a complete file.
  download::Job j = job("/norange");
  string error, got;
  os::writeFile(j.path + L".part", data.substr(0, 500000));
  check(download::run(j, error) == download::End::done && os::readFile(j.path, got) && got == data,
      "a server that cannot go on from the middle " + error);
  j = job("/good");
  os::writeFile(j.path + L".part", string(500000, 'q'));
  download::run(j, error);
  check(!os::isFile(j.path) || (os::readFile(j.path, got) && got == data),
      "a damaged part never becomes the file");
  check(download::run(j, error) == download::End::done && os::readFile(j.path, got) && got == data,
      "and the next try is clean " + error);
  j = job("/good");
  os::writeFile(j.path, data);
  check(download::run(j, error) == download::End::done && count == 0,
      "a complete file is checked and not downloaded again");
  j = job("/good");
  j.sha256 = "";
  check(download::run(j, error) == download::End::failed && count == 0,
      "without a fingerprint nothing is downloaded");
  j = job("/slow");
  j.tell = [&](const download::Progress& p) { if (p.received > 500000) j.stop.now(); };
  check(download::run(j, error) == download::End::stopped && os::fileSize(j.path + L".part") > 300000
      && !os::isFile(j.path), "a pause keeps what is there");
  j.stop = {};
  j.tell = {};
  check(download::run(j, error) == download::End::done && ranges.back().starts_with("bytes="),
      "and it goes on later " + error);
}

}  // namespace

void patterns();  // pattern_test.cpp

int wmain(int argc, wchar_t **argv) {
  WSADATA d;
  if (WSAStartup(MAKEWORD(2, 2), &d) != 0) return puts("no network"), 2;
  if (argc < 2) return puts("core_test FOLDER [section]"), 2;
  g_work = os::fullPath(argv[1]);
  const wstring only = argc > 2 ? argv[2] : L"";
  const std::pair<const wchar_t*, void (*)()> sections[] = {
      {L"files", files},      {L"paths", pathRules},      {L"programs", programs},   {L"links", links},
      {L"values", values},    {L"patterns", patterns},    {L"net", addresses},        {L"archive", archives},    {L"trust", fingerprints},
      {L"updates", versions}, {L"download", downloads}};
  for (const auto& [name, run] : sections) {
    if (only.empty() || only == name) run();
  }
  printf("core %s: %d passed, %d failed\n", os::utf8(only).c_str(), good, bad);
  return bad != 0;
}
