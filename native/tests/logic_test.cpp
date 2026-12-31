// Compares core/logic.cpp with the answers of the Electron edition (vectors.mjs), and checks the plain helpers.
#include <windows.h>
#include <cstdio>
#include <fstream>
#include <iterator>
#include "logic.h"
#include "llama_router.h"
#include "../core/routing_rules.h"
using namespace app;
using std::string;
namespace {
int g_ok = 0, g_bad = 0;
void same(const string& what, const string& got, const string& want) {
  if (got == want) {
    g_ok++;
    return;
  }
  if (g_bad++ < 40)
    printf("FAIL %s\n  got  %s\n  want %s\n", what.substr(0, 300).c_str(), got.substr(0, 600).c_str(),
        want.substr(0, 600).c_str());
}

Json opt(double v) { return known(v) ? Json(v) : Json(); }
Json strings(const std::vector<string>& l) {
  Json a = Json::array();
  for (auto& s : l) a.push(s);
  return a;
}

Json tree(const Inlines& l) {
  static const char* names[] = {"text", "code", "strong", "em", "link"};
  Json a = Json::array();
  for (auto& i : l) {
    Json x = Json::array({Json(names[i.kind])});
    if (i.kind == Inline::strong || i.kind == Inline::em) x.push(tree(i.kids));
    else x.push(i.s);
    if (i.kind == Inline::link) x.push(i.href);
    a.push(x);
  }
  return a;
}

Json rowOf(const std::vector<Inlines>& r) {
  Json a = Json::array();
  for (auto& c : r) a.push(tree(c));
  return a;
}

Timings timingsOf(const Json& t) {
  auto n = [&](const char* k) { return t[k].number(app::kNone); };
  return {n("predictedPerSecond"), n("promptPerSecond"), n("predictedTokens"), n("promptTokens"), n("draftN"),
      n("draftAccepted"), n("cachedTokens")};
}

Json answer(const string& fn, const Json& in, const std::vector<Recipe>& all,
    const std::vector<PaletteItem>& items) {
  auto& a = in.items();
  auto find = [&](const string& id)->const Recipe & {
    for (auto& r : all) if (r.id == id) return r;
    static Recipe none;
    return none;
  };
  if (fn == "budget") {
    auto b = gpuBudget(a[0].number(), a[1].number());
    return Json::array({b->dedicatedGB, b->sharedGB, b->usableGB, b->budgetGB});
  }
  if (fn == "fit") {
    auto b = gpuBudget(a[0].number(), a[1].number());
    auto& r = find(a[2].string());
    auto f = recipeFit(r, b);
    static const char* s[] = {"full", "reduced", "too-big", "unknown"};
    return Json::array({Json(s[f.status]), f.context, opt(f.needGB), fitsThisPc(r, all, b)});
  }
  if (fn == "card") {
    auto& r = find(in.string());
    auto s = speedOf(r);
    return Json::array({Json(s.value), s.label, strings(tagsOf(r)), monogramOf(r), isThinking(r)});
  }
  if (fn == "speed") {
    Recipe r;
    r.highlight = in.string();
    auto s = speedOf(r);
    return Json::array({Json(s.value), s.label});
  }
  if (fn == "monogram") {
    Recipe r;
    r.title = in.string();
    return monogramOf(r);
  }
  if (fn == "providers") {
    Json l = Json::array({});
    for (const auto& p : routing_rules::kProviders) l.push(Json::array({Json(p.id), p.title, p.base, p.key}));
    return l;
  }
  if (fn == "address") return routing_rules::addressProblem(a[0].string(), a[1].boolean());
  if (fn == "checkReady") return routing_rules::checkReady(in);
  if (fn == "readReady") return routing_rules::readReady(in.string());
  if (fn == "advised") return routing_rules::advisedLeaveGB(in.number());
  if (fn == "gb") return fmtGB(in.number());
  if (fn == "bps") return fmtSpeed(in.number());
  if (fn == "eta") return fmtEta(in.number(app::kNone));
  if (fn == "newer") return catalogNewer(a[0], a[1]);
  if (fn == "catalog") {
    std::vector<Recipe> r;
    return readCatalog(in, r);
  }
  if (fn == "safeUrl") return safeHttpUrl(in.string());
  if (fn == "external") return externalOpenAllowed(in.string());
  if (fn == "redact") return redact(in.string());
  if (fn == "plan") {
    std::vector<Loaded> l;
    for (auto& x : in["loaded"].items()) l.push_back({x.items()[0].string(), x.items()[1].string()});
    return strings(planLoad(in["id"].string(), in["mode"].string(), l, in["max"].integer()));
  }
  auto lists = [&](const std::vector<string>& l) { return strings(l); };
  if (fn == "together") {
    std::vector<const Recipe*> l;
    for (auto& i : a[2].items()) l.push_back(&find(i.string()));
    auto t = togetherCombo(l, gpuBudget(a[0].number(), a[1].number()));
    return Json::array({lists(t.ids), opt(t.totalGB)});
  }
  if (fn == "builders") {
    Json o = Json::array();
    for (auto& b : recommendBuilders(all, gpuBudget(a[0].number(), a[1].number())))
      o.push(Json::array({Json(b.id), b.agent ? "agent" : "guided", b.score}));
    return o;
  }
  if (fn == "services") return lists(servicesLoaded(in));
  if (fn == "metrics") return opt(router_speed(in.string()));
  if (fn == "build") return engineBuild(in.string());
  if (fn == "groups") {
    std::vector<string> l;
    for (auto& i : a) l.push_back(i.string());
    Json o = Json::array();
    for (auto& g : groupCopilotModels(l)) o.push(Json::array({Json(g.label), lists(g.models)}));
    return o;
  }
  if (fn == "setting") {
    auto c = checkSetting(a[0].string(), a[1]);
    return c.ok ? Json::array({Json("ok"), c.value}): Json::array({Json("no"), c.error});
  }
  if (fn == "settingList") {
    Json o = Json::array();
    for (auto& s : kUserSettings) o.push(Json::array({Json(s.key), s.label, s.help, s.minBuild}));
    return o;
  }
  if (fn == "thinking") {
    auto t = thinkingOf(find(in.string()).thinking);
    static const char* m[] = {"none", "always", "switchable"};
    return Json::array({Json(m[t.mode]), lists(t.efforts), t.zeroLimit});
  }
  if (fn == "template") {
    auto t = thinkingOf({}, in);
    static const char* m[] = {"none", "always", "switchable"};
    return Json::array({Json(m[t.mode]), lists(t.efforts)});
  }
  if (fn == "recommended") {
    Json o = Json::array();
    for (auto& s : kUserSettings) o.push(recommendedLabel(find(in.string()).preset, s.key));
    return o;
  }
  if (fn == "contexts") {
    Json o = Json::array();
    for (int c : contextOptions(find(a[2].string()), gpuBudget(a[0].number(), a[1].number()))) o.push(c);
    return o;
  }
  if (fn == "title") return titleFromMessage(in.string(), false);
  if (fn == "hud") {
    auto h = hudText(timingsOf(in));
    return Json::array({Json(h.generation), h.prompt, h.tokens, h.drafts, h.cache, h.empty});
  }
  if (fn == "chat") {
    Chat c;
    return readChat(in, c) ? writeChat(c).dump(2) + "\n" : string();
  }
  if (fn == "export") {
    Chat c;
    readChat(in, c);
    return exportMarkdown(c);
  }
  if (fn == "body") {
    Chat c;
    readChat(in, c);
    return completionBody("m", c.settings, c.messages);
  }
  if (fn == "exportName") return exportFileName(in.string());
  if (fn == "nextSettings") {
    Recipe p, n;
    ChatSettings s{"p", a[0].items()[0].number(app::kNone), a[0].items()[1].number(app::kNone)};
    p.temperature = a[1].items()[0].number(app::kNone);
    p.maxTokens = a[1].items()[1].number(app::kNone);
    n.temperature = a[2].items()[0].number(app::kNone);
    n.maxTokens = a[2].items()[1].number(app::kNone);
    auto r = settingsForModel(s, &p, &n);
    return Json::array({opt(r.temperature), opt(r.maxTokens)});
  }
  if (fn == "markdown") {
    Json o = Json::array();
    for (auto& b : parseMarkdown(in.string())) {
      Json x;
      switch (b.kind) {
        case Block::heading:
          x = Json::array({Json("heading"), b.level, tree(b.inlines)});
          break;
        case Block::list:
          {
            Json l = Json::array();
            for (auto& i : b.items) l.push(tree(i));
            x = Json::array({Json("list"), b.ordered, l});
            break;
          }
        case Block::code:
          x = Json::array({Json("code"), b.language, b.body});
          break;
        case Block::table:
          {
            Json r = Json::array();
            for (auto& i : b.rows) r.push(rowOf(i));
            x = Json::array({Json("table"), r});
            break;
          }
        case Block::rule:
          x = Json::array({Json("hr")});
          break;
        default:
          x = Json::array({Json(b.kind == Block::quote ? "quote" : "paragraph"), tree(b.inlines)});
      }
      o.push(x);
    }
    return o;
  }
  if (fn == "highlight") {
    static const char* k[] = {"plain", "keyword", "string", "comment", "number"};
    Json o = Json::array();
    for (auto& t : highlight(a[1].string(), a[0].string())) o.push(Json::array({Json(k[t.kind]), t.s}));
    return o;
  }
  if (fn == "palette") {
    Json o = Json::array();
    for (auto& i : rankPalette(in.string(), items)) o.push(i.id);
    return o;
  }
  return "no such function";
}

}  // namespace

int main(int argc, char **argv) {
  SetConsoleOutputCP(CP_UTF8);
  if (argc < 2) {
    puts("logic_test vectors.json");
    return 2;
  }
  std::ifstream f(argv[1], std::ios::binary);
  string text((std::istreambuf_iterator<char>(f)), {});
  Json v;
  if (!Json::parse(text, v)) {
    puts("vectors.json could not be read");
    return 2;
  }
  std::vector<Recipe> all;
  same("the shipped catalog reads", readCatalog(v, all) ? "yes" : "no", "yes");
  std::vector<PaletteItem> items;
  for (auto& i : v["items"].items())
    items.push_back({i["id"].string(), i["title"].string(), i["hint"].string(), true});
  for (auto& c : v["cases"].items())
    same(c["fn"].string() + " " + c["in"].dump(), answer(c["fn"].string(), c["in"], all, items).dump(),
        c["out"].dump());
  same("vectors were compared", v["cases"].items().size() > 500 ? "yes" : "no", "yes");
  // helpers without an original
  string bytes;
  for (int i = 0; i < 256; i++) bytes += static_cast<char>(i);
  for (size_t n : {0, 1, 2, 3, 255, 256})
    same("base64 there and back", unbase64(base64(bytes.substr(0, n))), bytes.substr(0, n));
  same("base64", base64("Super"), "U3VwZXI=");
  same("new ids are chat ids", isChatId(newId()) ? "yes" : "no", "yes");
  same("time reads back", known(parseDate(nowIso())) ? "yes" : "no", "yes");
  same("date", number(parseDate("2026-12-27T08:30:15.250Z")), "1798360215250");
  same("picture types", imageType("\x89PNG\r\n\x1A\n....") + imageType("GIF89a") + imageType("<svg>")
      + imageType("MZ"), "image/pngimage/gif");
  for (auto n : {"../x", "a\\b", "c:x", "", ".x", "x.", "a..b"})
    same(string("unsafe file name ") + n, safeFileName(n) ? "yes" : "no", "no");
  same("a backslash in an address is refused", externalOpenAllowed("https://github.com\\@evil.com") ? "yes"
      : "no", "no");
  // Stricter than the original, whose address reader turns these into 127.0.0.1 or another host: 127.0.0.1 in
  // disguise, a Cyrillic letter that looks like an a, a file.
  for (auto s : {"http://2130706433/v1", "http://0x7f000001/v1", "http://[::1]:5/v1", "file:///c:/x",
      "https://\xD0\xB0pi.openai.com/v1"})
    for (bool plain : {false, true})
      same(string("no key goes to ") + s, routing_rules::addressProblem(s, plain).empty() ? "allowed" : "refused",
          "refused");
  // damaged and hostile text must not crash the reader
  for (auto s : {"\xFF\xFE**", "[](", "[a](http://", "|\n|-", "```", "> ```\n", "**`*", "\xE2\x80"}) {
    parseMarkdown(s);
    highlight(s, "js");
    titleFromMessage(s, false);
    g_ok++;
  }
  printf("logic: %d passed, %d failed\n", g_ok, g_bad);
  return g_bad ? 1 : 0;
}
