// Everything that reads data from outside, fed with broken data by the million, while the compiler's address checker
// watches every byte that is read or written. One program; the environment variable FUZZ picks what it reads.
// tools/fuzz.sh builds it and runs all targets side by side.
#include <winsock2.h>

#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <thread>

#include "build/mcp.h"
#include "archive.h"
#include "docs_text.h"
#include "egress.h"
#include "json.h"
#include "pattern.h"
#include "pdf/pdf.h"
#include "library_rules.h"
#include "logic.h"
#include "loopback.h"
#include "net.h"
#include "os.h"
#include "paths.h"
#include "routing_rules.h"
#include "updates.h"

using std::string;
using std::string_view;

namespace {

// A rule that must hold whatever comes in.
void must(bool ok, const char* rule) {
  if (ok) return;
  fprintf(stderr, "BROKEN RULE: %s\n", rule);
  abort();
}

void json(string_view s) {
  Json j;
  if (!Json::parse(s, j)) return;
  const string once = j.dump();
  Json again;
  must(Json::parse(once, again), "what is written can be read");
  must(again.dump() == once, "reading and writing change nothing");
}

void zip(string_view s) {
  constexpr size_t kMost = 1 << 20;
  string out, error;
  archive::inflate(s, out, kMost);
  must(out.size() <= kMost, "unpacked data stays below its limit");
  archive::inflateZlib(s, out, kMost);
  archive::Zip z;
  const auto read = [s](uint64_t at, size_t n) {
    return at < s.size() ? string(s.substr(static_cast<size_t>(at), n)) : string();
  };
  if (!z.open(read, s.size(), error)) return;
  int count = 0;
  for (const archive::Entry& e : z.entries()) {
    if (++count > 20) break;
    if (archive::nameAllowed(e.name)) {
      const std::wstring to = os::fullPath(os::join(L"C:\\target\\folder", os::wide(e.name)));
      must(paths::inside(L"C:\\target\\folder", to) || e.name.ends_with("/"), "an allowed name stays in its folder");
    }
    z.extract(e, out, kMost, error);
    must(out.size() <= kMost, "a file stays below its limit");
  }
}

void files(string_view s) {  // chats, recipes, the update feed: files and answers that are JSON
  Json j;
  if (!Json::parse(s, j)) return;
  app::Chat chat;
  if (app::readChat(j, chat)) {
    app::Chat again;
    must(app::readChat(app::writeChat(chat), again), "a chat that was read can be written and read");
    app::summaryOf(chat);
    app::exportMarkdown(chat);
    app::exportFileName(chat.title);
  }
  std::vector<app::Recipe> recipes;
  if (app::readCatalog(j, recipes)) {
    const auto budget = app::gpuBudget(65536, 128);
    for (const app::Recipe& r : recipes) {
      app::speedNumber(r);
      app::tagsOf(r);
      app::monogramOf(r);
      app::recipeFit(r, budget);
      app::contextOptions(r, budget);
    }
    app::recommendBuilders(recipes, budget);
  }
  app::catalogNewer(j, Json::object({{"catalogVersion", 1}}));
  app::thinkingOf(j);
  app::servicesLoaded(j);
  updates::Offer offer;
  if (updates::readFeed(s, offer)) must(paths::safeSaveAs(offer.file), "an offered file has a plain name");
  core::library::validateCustomRecipe(j, {"a"});
  core::library::parseCustomDocument(j);
}

void text(string_view s) {  // what a model writes, what a log says, what a person types
  for (const app::Block& b : app::parseMarkdown(s)) (void)b;
  app::highlight(s, "cpp");
  app::highlight(s, "python");
  const string clean = app::redact(s);
  must(app::redact(clean) == clean, "a cleaned line stays clean");
  app::jsNumber(s);
  app::parseDate(s);
  app::unbase64(s);
  app::imageType(s);
  app::cutUnits(s, 7);
  app::oneSpace(s);
  app::engineBuild(s);
  os::utf8(os::wide(s));
  updates::compare(s, "1.2.3-a.1");
  const string name = app::exportFileName(s);
  must(name.find_first_of("\\/:*?\"<>|") == string::npos, "an exported chat has a plain file name");
}

// A document: its first byte picks the kind. The pages of a PDF are read by Windows and only in the reader process.
void document(string_view data) {
  if (data.empty()) return;
  static const char* const kinds[] = {"docx", "html", "md", "txt"};
  std::vector<docs_text::Part> parts;
  string error;
  const string_view kind = kinds[static_cast<unsigned char>(data[0]) % 4], bytes = data.substr(1);
  if (!docs_text::textOf(kind, bytes, parts, error)) must(!error.empty(), "a document that cannot be read says why");
  size_t all = 0;
  for (const auto& p : parts) all += p.text.size();
  must(kind == "docx" || all <= bytes.size() * 3 + 16, "text does not grow: a wrong byte becomes three at most");
}

void pdfFile(string_view s) {
  std::vector<string> pages;
  string error;
  const bool ok = pdf::read(s, pages, error, 20'000'000);
  must(ok == error.empty() && ok == !pages.empty(), "a PDF has pages, or a reason why not");
  for (const string& page : pages) {
    must(docs_text::encodeUtf8(docs_text::decodeUtf8(page)) == page, "a page is proper text");
  }
}

void routes(string_view s) {  // the Router page: its files, what its server answers, an address that would get a key
  const string text(s);
  for (const bool plain : {false, true}) {
    net::Url u;
    if (!routing_rules::addressProblem(s, plain).empty()) continue;
    must(net::parse(s, u) && (u.secure || routing_rules::isLocal(u.host) || (plain && routing_rules::isHome(u.host))),
        "a key goes out encrypted, stays on this PC, or in a home network the user allowed");
  }
  routing_rules::hostOf(s);
  routing_rules::originOf(s);
  routing_rules::readyNow(text);
  routing_rules::autoDecisions(text, 20);
  routing_rules::autoEnabled(text);
  routing_rules::autoPort(text, text);
  routing_rules::spentOf(true, text, "2026-12-31");
  const Json ready = routing_rules::readReady(text);
  must(routing_rules::checkReady(ready).dump() == ready.dump(), "settings that were read make sense");
  const routing_rules::Outside out = routing_rules::readOutside(true, text);
  must(!out.broken || !out.settings["on"].boolean(), "a file that cannot be read lets nothing out");
  const routing_rules::Checked again = routing_rules::checkOutside(out.settings);
  must(again.error.empty() && again.settings.dump() == out.settings.dump(), "rules that were read stay the same");
}

void address(string_view s) {
  net::Url u;
  if (net::parse(s, u) && net::downloadAllowed(s)) {
    const string host = "." + u.host;
    const bool site = host.ends_with(".github.com") || host.ends_with(".githubusercontent.com")
        || host.ends_with(".huggingface.co") || host.ends_with(".hf.co");
    must(u.secure ? site : u.host == "127.0.0.1", "downloads come from the known hosts only");
  }
  const string to = net::redirect("https://huggingface.co/a/b", s);
  // Where it may lead is checked by net::send before every hop. Here: never back to plain, a path stays at its host.
  must(to.empty() || app::lower(to.substr(0, 8)) == "https://", "a redirect is never to plain http");
  net::Url next;
  if (!s.empty() && !s.starts_with("//") && app::lower(s.substr(0, 8)) != "https://" && net::parse(to, next))
    must(next.host == "huggingface.co" && next.port == 443, "a redirect by path stays at its host");
  const string open = app::safeHttpUrl(s);
  must(open.empty() || open.starts_with("http://") || open.starts_with("https://"), "only web addresses open");
  app::externalOpenAllowed(s);
  must(net::encode(s).find_first_of(string_view("/?#&= \r\n\0", 9)) == string::npos, "an encoded part stays one part");
  const std::wstring path = os::wide(s);
  if (paths::safeSaveAs(s))
    must(paths::inside(L"C:\\models", os::fullPath(os::join(L"C:\\models", path))),
        "a safe file name stays in its folder");
}

// The engine and the services answer over loopback. This server sends the data as its whole answer.
class Server {
 public:
  Server() {
    WSADATA d;
    WSAStartup(MAKEWORD(2, 2), &d);
    listener_ = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    bind(listener_, reinterpret_cast<sockaddr*>(&a), sizeof a);
    listen(listener_, 8);
    int size = sizeof a;
    getsockname(listener_, reinterpret_cast<sockaddr*>(&a), &size);
    port = ntohs(a.sin_port);
    std::thread([this] {
      while (const SOCKET c = accept(listener_, nullptr, nullptr)) {
        if (c == INVALID_SOCKET) break;
        char request[2048];
        recv(c, request, sizeof request, 0);
        {
          std::lock_guard lock(m);
          send(c, answer.data(), static_cast<int>(answer.size()), 0);
        }
        shutdown(c, SD_SEND);
        while (recv(c, request, sizeof request, 0) > 0) {
        }
        closesocket(c);
      }
    }).detach();
  }
  int port = 0;
  std::mutex m;
  string answer;

 private:
  SOCKET listener_;
};
void answer(string_view s) {
  static Server& server = *new Server;
  {
    std::lock_guard lock(server.m);
    server.answer = s;
  }
  HttpOptions o;
  o.timeout_ms = 2000;
  const HttpAnswer a = loopback_http("GET", server.port, "/x", {}, o);
  must(a.body.size() <= kMostAnswer, "an answer has a limit");
}

void mcp(string_view s) {  // what Copilot's program sends to the builder's tools
  using namespace core::deploy;
  long long ran = 0;
  ToolTalk talk([&](const string& name, const Json& args) {
    must(checkToolCall(name, args).empty(), "a call runs only after its check");
    ran++;
    return ToolOutcome{true, "C:\\Users\\someone\\x " + args.dump()};
  });
  const ToolTalk::Reply reply = talk.answer("POST", s);
  must(reply.status == 200 || reply.status == 202, "every message is answered");
  must((reply.status == 202) == reply.body.empty(), "a notification has no answer");
  Json answer;
  must(reply.body.empty() || Json::parse(reply.body, answer), "an answer is JSON");
  must(reply.body.empty() || answer["jsonrpc"].string() == "2.0", "an answer is a JSON-RPC message");
  must(ran <= 1, "one message runs one tool");
  must(ran == 0 || !answer["result"].is(Json::Null), "a tool that ran has a result");
}

void wayOut(string_view s) {  // the first lines a contained program says to the only way out
  const egress::Head h = egress::readHead(s);
  if (h.kind == egress::Head::partial) must(s.size() < 16 << 10, "a head has a limit");
  if (h.kind == egress::Head::partial || h.kind == egress::Head::bad) return;
  must(h.length >= 18 && h.length <= s.size() && s.substr(h.length - 4, 4) == "\r\n\r\n", "a head ends with an empty line");
  must(h.fields.find('\0') == string::npos && h.fields.find("\r\n\r\n") == string::npos, "nothing hides behind the fields");
  if (h.kind == egress::Head::tunnel) {
    must(!h.host.empty() && !egress::isPublic(h.host) && h.host.find_first_of(":/@% ") == string::npos, "a tunnel has a name");
    return;
  }
  const string bare = h.path.substr(0, h.path.find('?'));
  must(!h.name.empty() && h.name.find_first_of("/.%") == string::npos, "a request has a plain name");
  must(!h.path.empty() && h.path[0] == '/' && h.path.find_first_of(" \r\n") == string::npos, "and a path");
  must(bare.find("..") == string::npos || bare.find("/.") == string::npos, "that leads nowhere else");
  must(bare.find_first_of("%\\") == string::npos, "in plain letters");
}

void pattern(string_view s) {  // the first line is a pattern, the rest a text
  const size_t line = std::min(s.find('\n'), s.size());
  const string_view in = s.substr(std::min(line + 1, s.size()));
  try {
    const Pattern p(s.substr(0, line));
    if (const auto m = p.find(in)) must(m->begin <= m->end && m->end <= in.size(), "a match lies in the text");
    if (const auto m = p.whole(in)) must(m->begin == 0 && m->end == in.size() && p.in(in), "the whole is a match, too");
    must(p.replaceAll(in, "").size() <= in.size(), "taking out makes nothing longer");
  } catch (const std::invalid_argument&) {
  }
}

const std::map<string, void (*)(string_view)> kTargets = {{"json", json}, {"zip", zip}, {"files", files},
    {"text", text}, {"document", document}, {"address", address}, {"routes", routes}, {"answer", answer}, {"mcp", mcp}, {"egress", wayOut},
    {"pattern", pattern}, {"pdf", pdfFile}};

}  // namespace

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
  static const auto target = [] {
    const auto t = kTargets.find(os::utf8(os::env(L"FUZZ")));
    if (t == kTargets.end()) {
      fputs("Set FUZZ to json, zip, files, text, document, address, answer, mcp, egress or pattern.\n", stderr);
      exit(2);
    }
    return t->second;
  }();
  target({reinterpret_cast<const char*>(data), size});
  return 0;
}
