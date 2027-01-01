// The drawer with this chat's settings: the system prompt, the temperature, the token limit. Every change
// applies to this chat at once and is saved with it. Bad numbers stay in their box and block sending.
#include "chat.h"
#include <cmath>
#include <cstdlib>
#include <string_view>

namespace app {
namespace {
namespace text = copy::chat;
}  // namespace

void ChatPage::settingsDrawer() {
  a.drawer(text::settings, false, [this](Rect r) {
    auto& c = *u.t;
    const Type head{13.5f, 500};
    const Type note{12.5f, 400, Face::body, 18.75f};
    float y = r.y;
    float h = a.paragraph(text::settingsNote, r.x, y + 6, r.w, {13.5f, 400, Face::body, 21.6f}, c.muted);
    h += 18;
    h += settingBox(text::systemPrompt, system_, r, y + h, head, note, 96, true, false, text::systemNote,
                    "", c.muted);
    const Recipe* rec = s.recipe(now_.modelId);
    std::string tempNote;
    if (rec && known(rec->temperature))
      tempNote = "The recipe uses " + number(rec->temperature) +
                 ". Leave the field as it is to keep that, or type your own.";
    else
      tempNote = "This recipe does not set a temperature. Leave this blank and the model decides.";
    h += settingBox(text::temperature, temperature_, r, y + h, head, note, 38.25f, false,
                    badTemperature_, tempNote, text::tempInvalid, c.muted);
    h += settingBox(text::maxTokens, most_, r, y + h, head, note, 38.25f, false, badMost_,
                    text::maxTokensNote, text::maxInvalid, c.muted);
    return h;
  });
}

float ChatPage::settingBox(const char* name, Field& box, Rect r, float top, const Type& head,
                           const Type& note, float h, bool many, bool bad, const std::string& below,
                           const char* wrong, Color c) {
  float y = top;
  u.label(name, r.x, y, head, u.t->text2);
  y += 27.25f;
  EditStyle e;
  e.many = many;
  e.invalid = bad;
  const bool changed = u.edit(hash("chat-setting", name), {r.x, y, r.w, h}, box, e, name);
  y += h + 6;
  if (bad)
    y += a.paragraph(wrong, r.x, y, r.w, {13.5f, 400, Face::body, 21.6f}, u.t->danger) + 4;
  if (changed)
    settingChanged(name);
  y += a.paragraph(below, r.x, y, r.w, note, c) + 16;
  return y - top;
}

void ChatPage::settingChanged(const char* name) {
  const std::string_view key = name;
  if (key == text::systemPrompt) {
    now_.settings.systemPrompt = system_.get();
    touched();
    return;
  }
  if (key == text::temperature) {
    const std::string v = trim(temperature_.get());
    char* end = nullptr;
    const double n = v.empty() ? kNone : strtod(v.c_str(), &end);
    badTemperature_ = !v.empty() && (!end || *end || !std::isfinite(n));
    if (!badTemperature_) {
      now_.settings.temperature = n;
      touched();
    }
    return;
  }
  const std::string v = trim(most_.get());
  bool ok = !v.empty();
  if (ok) {
    ok = v[0] >= '1' && v[0] <= '9' && v.size() < 10;
    if (ok)
      ok = v.find_first_not_of("0123456789") == std::string::npos;
  }
  badMost_ = !(v.empty() || ok);
  if (!badMost_) {
    now_.settings.maxTokens = v.empty() ? kNone : atof(v.c_str());
    touched();
  }
}

}  // namespace app
