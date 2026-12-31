// The Chat page: saved chats at the left, one conversation at the right. Everything it knows comes from the
// core (chat:list, chat:read, chat:write, chat:rename, chat:delete, chat:export). The work is split by task:
// chat_io (core traffic, saving), chat_list (saved chats), chat_view (one conversation), chat_mdown (its
// markdown), chat_compose (composer and picture), chat_hud (the numbers), chat_settings (the drawer).
#pragma once
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>
#include "app.h"
#include "edition_ui.h"
#include "talk.h"

namespace app {

inline const Id kThread = hash("chat-thread");
inline const Id kSay = hash("chat-say");

int lastUser(const std::vector<Message>& list);  // the last message of the user, or -1

class ChatPage : public Page {
 public:
  explicit ChatPage(App& a) : Page(a), u(a.u), s(a.s) {}
  void open() override;
  void close() override;
  std::string saveNow() override;
  float draw(float x, float y, float w) override;
  float below(bool) const override { return 24; }
  bool dropped(const std::vector<std::wstring>& files) override;
  bool pastePicture() override;
  void show(const std::string& model) override;  // a new chat with this model

 private:
  ui::Ui& u;
  Store& s;

  // What one laid-out message keeps, until its text changes.
  struct View {
    size_t length = 0;
    std::vector<Block> blocks;
    std::vector<Block> think;
    float width = 0;
    float height = 0;
    bool shut = false;
  };
  struct Picture {
    ui::ComPtr<ID2D1Bitmap1> bitmap;
    float w = 0;
    float h = 0;
  };
  enum Phase { none, checking, down, missing, loading, loaded, failed, unloaded, unknown };

  // ---- the saved chats and the open one (chat_io.cpp)
  std::vector<Summary> list_;
  int unreadable_ = 0;
  bool listed_ = false;
  bool opened_ = false;
  std::string listError_;
  std::string banner_;
  std::string preferred_;
  Chat now_;
  bool active_ = false;
  bool titled_ = false;
  std::string wanted_;  // the chat that is being read; only the last one asked for is shown
  bool dirty_ = false;
  struct Unsaved {
    Chat chat;
    double order = 0;     // the core drops a save that is older than what is on the disk
    bool failed = false;
  };
  std::map<std::string, Unsaved> unsaved_;
  double order_ = 0;
  bool saving_ = false;
  ULONGLONG saveAt_ = 0;
  void askList();
  void askRead(const std::string& id);
  void keep();
  void saveNext();
  void touched();
  void listNow(const Chat& c);
  void show(Chat c);
  void blank();
  std::string modelForNew() const;
  void begin();
  Summary summaryFrom(const Json& v) const;

  // ---- the model this chat uses (chat.cpp)
  bool elsewhere() const;
  const OtherModel* other() const;
  void otherNotes(const std::function<void(const std::string&, Color)>& line) const;
  Phase phase() const;
  std::optional<bool> sees() const;
  void pick(const std::string& id);
  struct ModelOptions {
    std::vector<std::string> ids;
    std::vector<std::string> names;
    int at = -1;
  };
  ModelOptions modelOptions() const;
  float thinkingWidth(const std::vector<std::string>& options) const;
  float needs_ = 0;  // the height everything around the conversation took in the last picture
  void head(float& y, float x, float w, bool alone);  // alone: the list of chats is not beside it
  float notesTop(float x, float top, float w);

  // ---- sending and stopping (chat.cpp)
  std::shared_ptr<Talk> talk_;
  std::string writing_;
  Timings live_;
  Timings timingsOf(const su_chat_result& r) const;
  void send(size_t history, const std::string& text, Image image);
  void stop();

  // ---- the list at the left (chat_list.cpp)
  Field find_;
  Field rename_;
  std::string renaming_;
  void side(Rect r);
  bool chats(Rect r);  // true: one was chosen
  void chatsDrawer();
  bool row(const Summary& item, Rect k, Rect view);  // true: open it
  void deleteAsk(const std::string& id);
  void unreadableNote(float x, Rect r, float w, Color c);
  void renamed(const std::string& id);
  void remove(const std::string& id);

  // ---- one conversation (chat_view.cpp)
  std::map<std::string, View> views_;
  std::map<std::string, Picture> pictures_;
  int device_ = 0;
  float sizedW_ = 0;
  Field edit_;
  Image editImage_;
  std::string editing_;
  std::string copied_;
  ULONGLONG copiedAt_ = 0;
  float estimate(const Message& m) const;
  float rowHeight(const Message& m, float w) const;
  float message(size_t i, float x, float y, float w, bool draw);
  float blocks(const std::vector<Block>& list, float x, float y0, float w, Id id, bool draw);
  float codeBlock(const Block& b, float x, float y, float w, Id me, bool draw);
  float tableBlock(const Block& b, float x, float y, float w, Id me, bool draw);
  ui::Text& lay(const Inlines& l, const Type& t, float w, bool strong = false);
  void words(const Inlines& l, Id id, float x, float y, float w, const Type& t, Color c, bool strong = false);
  const Picture& picture(const Image& i);
  void thinkingBox(const Message& m, Id id, float x, float& y, float w, bool draw);
  void editBox(Id id, float ix, float& y, float iw, size_t n, bool draw);
  void noteLine(const std::string& t, float x, float& y, float w, const Type& type, Color c, Id id, bool draw);
  void waitingNote(float x, float& y, float w, const Type& note, bool draw);
  void thread(Rect v, float mw);

  // ---- composer, picture, numbers (chat_compose.cpp)
  Field say_;
  Image image_;
  std::string imageName_;
  std::string imageNote_;
  void take(const std::string& type, std::string data, const std::string& name, const std::string& note);
  std::vector<std::string> composerNotes();
  ui::EditStyle sayStyle() const;
  float composerHeight(float cw);
  bool composerDraw(float ix, float top, float cw);
  void imageChip(float cx, float& cy, float cw);
  void attachDialog();
  int regenerateAt() const;
  bool regenerateDraw(float x, float y);
  float numbers(float x, float y, float w, bool draw);  // its height
  Timings hudTimings() const;

  // ---- the drawer (chat_settings.cpp)
  Field system_;
  Field temperature_;
  Field most_;
  bool badTemperature_ = false;
  bool badMost_ = false;
  void settingsDrawer();
  float settingBox(const char* name, Field& box, Rect r, float top, const Type& head, const Type& note,
                   float h, bool many, bool bad, const std::string& below, const char* wrong, Color c);
  void settingChanged(const char* name);

  // ---- export (chat_io.cpp)
  void exportNow();
};

}  // namespace app
