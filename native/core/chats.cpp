// The chats on this PC, one file each: list, read, write, rename and delete.
#include <algorithm>
#include <set>

#include "core.h"
#include "logic.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {

namespace chats {

namespace {

// The same files on disk: only an id we minted, plus .json, in the chats folder.
wstring chatsDir(const Core& c) { return os::join(c.places.local, L"chats"); }

bool safeStem(const string& stem) {
  if (stem.empty() || stem.size() > 80) return false;
  for (const char c : stem) {
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-') continue;
    return false;
  }
  return true;
}

bool isAbsolutePath(const wstring& path) {
  if (path.size() >= 3 && ((path[0] >= L'a' && path[0] <= L'z') || (path[0] >= L'A' && path[0] <= L'Z')) &&
      path[1] == L':' && (path[2] == L'\\' || path[2] == L'/'))
    return true;
  return path.size() >= 2 && path[0] == L'\\' && path[1] == L'\\';
}

bool exportFormat(const string& format, const string& path, string& kind) {
  string want;
  if (format == "md" || format == "markdown")
    want = "md";
  else if (format == "json")
    want = "json";
  else
    return false;
  const size_t dot = path.find_last_of('.');
  if (dot == string::npos)
    return false;
  string have = path.substr(dot + 1);
  for (char& c : have) c = static_cast<char>(tolower(c));
  if (have != want)
    return false;
  kind = want;
  return true;
}

bool safeName(const wstring& dir, const string& name, wstring& full) {
  if (name.size() < 6 || !name.ends_with(".json") || !safeStem(name.substr(0, name.size() - 5))) return false;
  full = os::fullPath(os::join(dir, os::wide(name)));
  return full == os::join(dir, os::wide(name)) && os::fileName(full) == os::wide(name);
}

bool ensureDir(const wstring& dir) { return os::isFolder(dir) || os::makeFolders(dir); }

string readFileText(const wstring& full, bool& gone) {
  gone = false;
  string raw;
  if (os::readFile(full, raw)) return raw;
  if (!os::isFile(full)) gone = true;
  return {};
}

bool saveChat(const wstring& full, const app::Chat& chat) {
  const wstring tmp = full + L".tmp";
  if (!os::writeFile(tmp, app::writeChat(chat).dump(2) + "\n")) return false;
  if (!os::move(tmp, full)) {
    os::removeFile(tmp);  // the original file is untouched
    return false;
  }
  return true;
}

Json summaryJson(const app::Summary& s) {
  return Json::object({{"id", s.id},
                       {"title", s.title},
                       {"modelId", s.modelId.empty() ? Json() : Json(s.modelId)},
                       {"updatedAt", s.updatedAt},
                       {"searchText", s.search}});
}

string flatTitle(const string& title) {
  string out;
  for (size_t i = 0; i < title.size();) {
    if (title[i] == '\r' || title[i] == '\n') {
      if (out.empty() || out.back() != ' ') out += ' ';
      while (i < title.size() && (title[i] == '\r' || title[i] == '\n')) i++;
    } else {
      out += title[i++];
    }
  }
  return app::trim(out);
}

}  // namespace

// The page saves on another thread. Whoever comes with an older number than what is on the disk comes too late:
// it must neither overwrite newer words nor bring back a deleted chat.
struct Orders {
  // What this app knows of a chat's file: the messages it has shown or saved, and how the file looked then.
  struct Had {
    std::set<string> ids;
    long long size = -1;
    unsigned long long changed = 0;
  };
  std::mutex mutex;
  std::map<string, double> newest;
  std::map<string, Had> had;
};

std::set<string> idsOf(const app::Chat& chat) {
  std::set<string> ids;
  for (const app::Message& m : chat.messages) ids.insert(m.id);
  return ids;
}

// The Electron app uses the same files. What it added to this chat since it was read here would be lost with this save:
// then its version stays, as a chat of its own.
bool keepTheirs(const wstring& dir, const wstring& full, const Orders::Had& had, const app::Chat& mine) {
  const auto file = os::info(full);
  if (!file.there || (file.size == had.size && file.changed == had.changed)) return true;
  string raw;
  Json parsed;
  app::Chat theirs;
  if (!os::readFile(full, raw) || !Json::parse(raw, parsed) || !app::readChat(parsed, theirs)) return true;
  const std::set<string> now = idsOf(mine);
  const auto known = [&](const app::Message& m) { return had.ids.contains(m.id) || now.contains(m.id); };
  if (std::ranges::all_of(theirs.messages, known)) return true;
  theirs.id = os::newId();
  theirs.title += " (from the other app)";
  return saveChat(os::join(dir, os::wide(theirs.id) + L".json"), theirs);
}

void addChats(Core& c) {
  const auto orders = std::make_shared<Orders>();

  // What the list shows of a chat, kept until its file changes: with pictures in it a chat can be many megabytes.
  struct Known {
    long long size;
    unsigned long long changed;
    app::Summary summary;
  };
  struct Shelf {
    std::mutex mutex;
    std::map<string, Known> known;
  };
  const auto shelf = std::make_shared<Shelf>();
  c.on("chat:list", [&c, shelf](const Args&) {
    const wstring dir = chatsDir(c);
    if (!ensureDir(dir)) {
      return Json::object({{"ok", false},
                           {"chats", Json::array()},
                           {"unreadable", Json::array()},
                           {"error", os::errorText()}});
    }
    std::lock_guard lock(shelf->mutex);
    std::map<string, Known> before;
    before.swap(shelf->known);
    vector<app::Summary> chats;
    Json unreadable = Json::array();
    for (const os::Entry& entry : os::list(dir)) {
      const string name = os::utf8(entry.name);
      const bool unsafe = name.find("..") != string::npos || name.find('/') != string::npos;
      if (unsafe || name.find('\\') != string::npos) {
        unreadable.push("a file with an unsafe name");
        continue;
      }
      if (!name.ends_with(".json")) continue;
      const string id = name.substr(0, name.size() - 5);
      if (!app::isChatId(id)) {
        unreadable.push(name);
        continue;
      }
      wstring full;
      if (!safeName(dir, name, full)) {
        unreadable.push("a file with an unsafe name");
        continue;
      }
      const auto same = before.find(id);
      if (same != before.end() && same->second.size == entry.info.size && same->second.changed == entry.info.changed) {
        chats.push_back(same->second.summary);
      } else {
        bool gone = false;
        const string raw = readFileText(full, gone);
        app::Chat chat;
        Json parsed;
        if (raw.empty() || !Json::parse(raw, parsed) || !app::readChat(parsed, chat)) {
          unreadable.push(id);
          continue;
        }
        chats.push_back(app::summaryOf(chat));
      }
      shelf->known[id] = {entry.info.size, entry.info.changed, chats.back()};
    }
    app::sortSummaries(chats);
    Json list = Json::array();
    for (const app::Summary& s : chats) list.push(summaryJson(s));
    return Json::object({{"ok", true}, {"chats", list}, {"unreadable", unreadable}});
  });

  c.on("chat:read", [&c, orders](const Args& a) {
    const string id = arg(a, 0).is(Json::String) ? arg(a, 0).string() : "";
    const auto missing = [] {
      return Json::object({{"ok", false}, {"error", "That chat is not on this PC."}});
    };
    if (!app::isChatId(id)) return missing();
    const wstring dir = chatsDir(c);
    wstring full;
    if (!ensureDir(dir) || !safeName(dir, id + ".json", full)) return missing();
    bool gone = false;
    const string raw = readFileText(full, gone);
    app::Chat chat;
    Json parsed;
    if (raw.empty() || !Json::parse(raw, parsed) || !app::readChat(parsed, chat)) return missing();
    const std::lock_guard lock(orders->mutex);
    orders->had[id] = {idsOf(chat)};
    return Json::object({{"ok", true}, {"chat", app::writeChat(chat)}});
  });

  c.on("chat:write", [&c, orders](const Args& a) {
    const wstring dir = chatsDir(c);
    app::Chat chat;
    if (!arg(a, 0).is(Json::Object) || !app::readChat(arg(a, 0), chat)) {
      return Json::object({{"ok", false}, {"error", "That chat could not be saved."}});
    }
    if (!ensureDir(dir)) return Json::object({{"ok", false}, {"error", os::errorText()}});
    wstring full;
    if (!safeName(dir, chat.id + ".json", full)) {
      return Json::object({{"ok", false}, {"error", "That chat could not be saved."}});
    }
    const std::lock_guard lock(orders->mutex);
    double& newest = orders->newest[chat.id];
    const double order = arg(a, 1).number();
    if (order >= newest) {
      Orders::Had& had = orders->had[chat.id];
      if (!keepTheirs(dir, full, had, chat) || !saveChat(full, chat))
        return Json::object({{"ok", false}, {"error", os::errorText()}});
      newest = order;
      had.ids.merge(idsOf(chat));
      const auto file = os::info(full);
      had.size = file.size;
      had.changed = file.changed;
    }
    return Json::object({{"ok", true}, {"chat", app::writeChat(chat)}});
  });

  c.on("chat:rename", [&c, orders](const Args& a) {
    const string id = arg(a, 0).is(Json::String) ? arg(a, 0).string() : "";
    const string title = flatTitle(arg(a, 1).is(Json::String) ? arg(a, 1).string() : "");
    if (title.empty()) return Json::object({{"ok", false}, {"error", "Give the chat a name."}});
    const wstring dir = chatsDir(c);
    wstring full;
    if (!app::isChatId(id) || !ensureDir(dir) || !safeName(dir, id + ".json", full)) {
      return Json::object({{"ok", false}, {"error", "That chat is not on this PC."}});
    }
    const std::lock_guard lock(orders->mutex);
    bool gone = false;
    const string raw = readFileText(full, gone);
    app::Chat chat;
    Json parsed;
    if (raw.empty() || !Json::parse(raw, parsed) || !app::readChat(parsed, chat)) {
      return Json::object({{"ok", false}, {"error", "That chat is not on this PC."}});
    }
    chat.title = title;
    chat.updatedAt = app::nowIso();
    if (!saveChat(full, chat)) return Json::object({{"ok", false}, {"error", os::errorText()}});
    return Json::object({{"ok", true}, {"chat", app::writeChat(chat)}});
  });

  c.on("chat:delete", [&c, orders](const Args& a) {
    const string id = arg(a, 0).is(Json::String) ? arg(a, 0).string() : "";
    if (!app::isChatId(id)) {
      return Json::object({{"ok", false}, {"error", "That chat id is not valid."}});
    }
    const wstring dir = chatsDir(c);
    wstring full;
    if (!ensureDir(dir) || !safeName(dir, id + ".json", full)) {
      return Json::object({{"ok", false}, {"error", "That chat is not on this PC."}});
    }
    const std::lock_guard lock(orders->mutex);
    double& newest = orders->newest[id];
    newest = std::max(newest, arg(a, 1).number());
    if (!os::isFile(full)) return Json::object({{"ok", false}, {"error", "That chat is not on this PC."}});
    if (!os::removeFile(full)) return Json::object({{"ok", false}, {"error", os::errorText()}});
    return Json::object({{"ok", true}});
  });

  // A picture that was dropped on the window: what kind it is and its data as text. Nothing is decoded here.
  c.on("chat:picture", [](const Args& a) {
    const auto no = [](const char* why) { return Json::object({{"ok", false}, {"why", why}}); };
    constexpr long long kMost = 12 << 20;
    const wstring file = os::wide(arg(a, 0).string());
    string bytes;
    const long long size = os::fileSize(file);
    if (size > kMost) return no("size");
    if (size < 0 || !os::readFile(file, bytes, static_cast<size_t>(kMost))) return no("read");
    const string type = app::imageType(bytes);
    if (type.empty()) return no("type");
    return Json::object({{"ok", true}, {"type", type}, {"data", app::base64(bytes)}});
  });

  // Writes one chat to a file the save dialog chose: Markdown for reading, JSON for keeping.
  // The page passes the dialog's path unchanged, so every check happens here.
  c.on("chat:export", [&c](const Args& a) {
    const string id = arg(a, 2).is(Json::String) ? arg(a, 2).string() : "";  // or the chat itself
    const string format = arg(a, 1).is(Json::String) ? arg(a, 1).string() : "";
    const string path = arg(a, 0).is(Json::String) ? arg(a, 0).string() : "";
    string kind;
    if (!exportFormat(format, path, kind))
      return Json::object({{"ok", false},
                           {"error", "Choose Markdown (.md) or JSON (.json) for the export."}});
    const wstring full = os::wide(path);
    if (!isAbsolutePath(full))
      return Json::object({{"ok", false}, {"error", "The export path is not absolute."}});
    if (os::fullPath(full) != full)
      return Json::object({{"ok", false}, {"error", "The export path is not a plain file path."}});
    if (os::isFolder(full))
      return Json::object({{"ok", false}, {"error", "That is a folder. Choose a file name."}});
    Json parsed = arg(a, 2);
    if (!parsed.is(Json::Object)) {
      const wstring dir = chatsDir(c);
      wstring chatFile;
      if (!app::isChatId(id) || !ensureDir(dir) || !safeName(dir, id + ".json", chatFile))
        return Json::object({{"ok", false}, {"error", "That chat is not on this PC."}});
      bool gone = false;
      const string raw = readFileText(chatFile, gone);
      if (raw.empty() || !Json::parse(raw, parsed))
        return Json::object({{"ok", false}, {"error", "That chat is not on this PC."}});
    }
    app::Chat chat;
    if (!app::readChat(parsed, chat))
      return Json::object({{"ok", false}, {"error", "That chat is not on this PC."}});
    const string text = kind == "json" ? app::writeChat(chat).dump(2) + "\n" : app::exportMarkdown(chat);
    if (!os::makeFolders(os::parent(full)))
      return Json::object({{"ok", false}, {"error", os::errorText()}});
    if (os::isFolder(full))
      return Json::object({{"ok", false}, {"error", "That is a folder. Choose a file name."}});
    if (!os::writeFile(full, text))
      return Json::object({{"ok", false}, {"error", os::errorText()}});
    return Json::object({{"ok", true}, {"path", path}});
  });
}

}  // namespace chats

void addChats(Core& c) { chats::addChats(c); }

}  // namespace core
