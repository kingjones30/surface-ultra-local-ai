// The composer at the bottom: the picture chip, the box that grows, attach and send, the notes under it.
// Above it sit Regenerate (12 px of air between the two) and the line of numbers. Sending lives in chat.cpp.
#include "chat.h"
#include <algorithm>
#include "system.h"

namespace app {
namespace {
namespace text = copy::chat;

constexpr float kImageMostW = 160;
constexpr float kImageMostH = 110;
constexpr size_t kMostImage = 12 * 1024 * 1024;
}  // namespace

void ChatPage::take(const std::string& type, std::string data, const std::string& name, const std::string& note) {
  image_ = {type, "data:" + type + ";base64," + std::move(data)};
  imageName_ = name;
  imageNote_ = note;
  u.again();
}

bool ChatPage::dropped(const std::vector<std::wstring>& files) {
  if (files.empty() || !active_ || talk_)
    return false;
  if (sees() != true) {
    if (sees() == false)
      imageNote_ = text::visionOff;
    u.again();
    return true;
  }
  const std::string name = os::utf8(os::fileName(files[0]));
  const auto taken = [this, name, chat = now_.id, more = files.size() > 1](const Json& v, const std::string& error) {
    if (now_.id != chat)
      return;
    if (error.empty() && v["ok"].boolean())
      return take(v["type"].string(), v["data"].string(), name, more ? text::oneImage : "");
    const std::string& why = v["why"].string();
    imageNote_ = why == "size" ? text::imageTooBig : why == "type" ? text::imageType : text::readFailed;
    u.again();
  };
  s.core->call("chat:picture", {os::utf8(files[0])}, taken);
  return true;
}

bool ChatPage::pastePicture() {
  std::string png;
  if (!active_ || talk_ || sees() != true || !sys::pasteImage(png))
    return false;
  if (png.size() > kMostImage) {
    imageNote_ = text::imageTooBig;
    u.again();
    return true;
  }
  take("image/png", base64(png), text::pastedImage, "");
  return true;
}

std::vector<std::string> ChatPage::composerNotes() {
  std::vector<std::string> notes;
  if (!imageNote_.empty())
    notes.push_back(imageNote_);
  return notes;
}

// The box has no frame of its own: the composer is the frame.
EditStyle ChatPage::sayStyle() const {
  EditStyle e;
  e.many = true;
  e.plain = true;
  e.padX = 5;
  e.padY = 5;
  e.size = 14;
  e.hint = text::placeholder;
  e.disabled = talk_ != nullptr || !active_;
  return e;
}

float ChatPage::composerHeight(float cw) {
  const Type note{12.5f, 400, Face::body, 19};
  float imageH = 0;
  if (image_) {
    const Picture& p = picture(image_);
    float pic = 0;
    if (p.w > 0)
      pic = p.h * std::min(1.f, std::min(kImageMostW / p.w, kImageMostH / p.h));
    imageH = std::max(pic, 34.f) + 10 + 8 + 6;
  }
  float notesH = 0;
  for (const std::string& n : composerNotes())
    notesH += u.text(n, note, cw).h + 6;
  return 11 + imageH + u.editHeight(say_, cw, sayStyle(), 52, 180) + 8 + 34 + notesH + 11;
}

bool ChatPage::composerDraw(float ix, float top, float cw) {
  auto& c = *u.t;
  const Type note{12.5f, 400, Face::body, 19};
  const Rect frame{ix, top, cw + 22, composerHeight(cw)};
  const bool typing = u.focused(kSay);
  if (typing)
    u.fill(frame.inset(-3), c.accentSofter, 17);
  u.fill(frame, c.surface2, 14);
  u.border(frame, typing ? c.borderFocus : c.borderStrong, 14);
  const float cx = ix + 11;
  float cy = top + 11;
  if (image_) {
    imageChip(cx, cy, cw);
    cy += 6;
  }
  const EditStyle e = sayStyle();
  const float tall = u.editHeight(say_, cw, e, 52, 180);
  u.edit(kSay, {cx, cy, cw, tall}, say_, e, text::placeholder);
  bool send = u.entered(kSay);
  cy += tall + 8;
  ButtonStyle at;
  at.disabled = sees() != true || talk_;
  at.look = Look::ghost;
  const bool blind = !now_.modelId.empty() && sees() == false;
  if (blind)
    at.say = std::string(text::attach) + ". " + text::visionOff;
  ButtonStyle go;
  go.look = talk_ ? Look::danger : Look::primary;
  if (!talk_)
    go.icon = Icon::send;
  go.disabled = !active_;
  const char* sendText = talk_ ? text::stop : text::send;
  const float aw = u.buttonWidth(text::attach, at), gw = u.buttonWidth(sendText, go);
  if (u.button(hash("chat-attach"), cx - 6, cy, text::attach, at))
    attachDialog();
  // Why it is grey, or what else brings a picture in.
  if (!now_.modelId.empty() && sees())
    u.tip(hash("chat-attach"), *sees() ? text::drop : text::visionOff);
  if (u.button(hash("chat-send"), cx + cw - gw, cy, sendText, go)) {
    if (talk_)
      talk_->stop = true;
    else
      send = true;
  }
  const Type tiny{12, 400, Face::body, 15.6f};
  const float keys = u.measure(text::shortcuts, tiny);
  if (aw + gw + 28 + keys <= cw)
    u.label(text::shortcuts, cx + cw - gw - 14 - keys, cy + 9.2f, tiny, c.muted);
  cy += 34;
  for (const std::string& n : composerNotes()) {
    cy += 6;
    cy += a.paragraph(n, cx + 5, cy, cw - 5, note, c.muted);
  }
  return send;
}

void ChatPage::imageChip(float cx, float& cy, float cw) {
  auto& c = *u.t;
  const Type note{13.5f, 400, Face::body, 21.6f};
  const Picture& p = picture(image_);
  float pic = 0;
  float pw = 0;
  if (p.w > 0) {
    const float k = std::min(1.f, std::min(kImageMostW / p.w, kImageMostH / p.h));
    pw = p.w * k;
    pic = p.h * k;
  }
  const float h = std::max(pic, 34.f) + 10 + 8;
  ui::Text& nm = u.text(imageName_, {14}, std::max(60.f, cw - pw - 170), 1);
  ButtonStyle g;
  g.look = Look::ghost;
  const Rect k{cx, cy, 5 + pw + 8 + nm.w + 8 + u.buttonWidth(text::removeImage, g) + 9, h};
  u.fill(k, c.surface2, 14);
  u.border(k, c.border, 14);
  if (p.bitmap)
    u.image(p.bitmap.Get(), {cx + 5, cy + 5, pw, pic}, 10);
  u.draw(nm, cx + 13 + pw, cy + k.h / 2 - 10.5f, c.text);
  if (u.button(hash("chat-unpicture"), k.r() - 9 - u.buttonWidth(text::removeImage, g), cy + k.h / 2 - 17,
                text::removeImage, g))
    image_ = {};
  cy += h;
}

void ChatPage::attachDialog() {
  sys::post([this] {
    const Json kinds = Json::array({"png", "jpg", "jpeg", "webp", "gif"});
    const Json filters = Json::array({Json::object({{"name", "Images"}, {"extensions", kinds}})});
    const Json ask = Json::object({{"title", text::attach}, {"filters", filters}});
    const Json answer = sys::fileDialog(ask, false);
    if (answer["canceled"].boolean() || answer["filePaths"].items().empty()) {
      u.again();
      return;
    }
    dropped({os::wide(answer["filePaths"].items()[0].string())});
  });
}

int ChatPage::regenerateAt() const {
  if (lastUser(now_.messages) < 0 || talk_)
    return -1;
  return lastUser(now_.messages);
}

bool ChatPage::regenerateDraw(float x, float y) {
  ButtonStyle r;
  r.icon = Icon::retry;
  return u.button(hash("chat-again"), x, y, text::regenerate, r);
}

}  // namespace app
