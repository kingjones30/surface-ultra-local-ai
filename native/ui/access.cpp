#include "access.h"

#include <uiautomation.h>
#include <wrl/implements.h>

#include <algorithm>

using Microsoft::WRL::ClassicCom;
using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Make;
using Microsoft::WRL::RuntimeClass;
using Microsoft::WRL::RuntimeClassFlags;
using std::wstring;

namespace ui {

// ---- what is on screen, as a tree

struct Node {
  Id key = kNone;  // the item's id, made unique
  int item = -1, area = 0;
  std::string help;  // words on it that its name leaves out
};

struct Access::State : std::enable_shared_from_this<Access::State> {
  Ui* ui;  // null once the window is gone
  HWND window;
  uint64_t built = 0;  // the picture the tree was made from
  std::vector<Node> nodes;
  std::vector<int> areas;  // those with something in them
  std::unordered_map<Id, int> index;

  // For telling what changed.
  Id focus = kNone, shape = kNone;
  std::string focusValue;
  ULONGLONG shapeAt = 0;

  State(Ui& u, HWND w) : ui(&u), window(w) {}

  void build() {
    if (!ui || built == ui->frames()) return;
    built = ui->frames();
    nodes.clear();
    areas.clear();
    index.clear();
    const std::vector<Item>& all = ui->seen;
    const int top = ui->topLayer();
    std::unordered_map<int, std::string> help;
    const auto open = [&](const Item& i) { return i.layer == top || (ui->popupOpen() && i.layer == top - 1); };
    const auto inside = [](const Rect& a, const Rect& b) {
      const float x = a.x + a.w / 2, y = a.y + a.h / 2;
      return b.w > 0 && x >= b.x && x <= b.r() && y >= b.y && y <= b.b();
    };
    for (int n = 0; n < static_cast<int>(all.size()); n++) {
      const Item& i = all[n];
      if (!open(i) || (i.name.empty() && i.value.empty() && i.role != Role::edit)) continue;
      if (i.words) {
        // Text drawn on a control is the control's own name or value, which is already said.
        bool covered = false;
        for (int m = 0; m < static_cast<int>(all.size()); m++) {
          const Item& o = all[m];
          if (o.words || o.layer != i.layer || o.name.empty() || !inside(i.rect, o.rect)) continue;
          // What a list has scrolled away lies, in numbers, under what stands above or below the list.
          if ((o.hidden || i.hidden) && o.scroll != i.scroll) continue;
          covered = true;
          const bool said = o.name.find(i.name) != std::string::npos || o.value.find(i.name) != std::string::npos;
          if (!said && (o.role == Role::button || o.role == Role::link)) help[m] += (help[m].empty() ? "" : " ")
              + i.name;
        }
        if (covered) continue;
      }
      Id key = i.id;
      while (index.count(key)) key = hashOn("+", key);
      index[key] = static_cast<int>(nodes.size());
      nodes.push_back({key, n, i.area, {}});
      if (std::find(areas.begin(), areas.end(), i.area) == areas.end()) areas.push_back(i.area);
    }
    // Navigation first, then the page, whatever was drawn first.
    const auto rank = [this](int a) {
      constexpr int order[] = {2, 0, 1, 3};  // of Area::Kind
      return (a < static_cast<int>(ui->areas.size()) ? order[ui->areas[a].kind] : 0) * 1000 + a;
    };
    for (Node& n : nodes) {
      if (const auto h = help.find(n.item); h != help.end()) n.help = h->second;
    }
    std::sort(areas.begin(), areas.end(), [&](int a, int b) { return rank(a) < rank(b); });
    std::stable_sort(nodes.begin(), nodes.end(), [&](const Node& a, const Node& b) {
      return rank(a.area) < rank(b.area);
    });
    for (int n = 0; n < static_cast<int>(nodes.size()); n++) index[nodes[n].key] = n;
  }
  std::string help(Id key) {
    build();
    const auto n = index.find(key);
    return n == index.end() ? std::string() : nodes[n->second].help;
  }
  const Item* item(Id key) {
    build();
    const auto n = index.find(key);
    return ui && n != index.end() ? &ui->seen[nodes[n->second].item] : nullptr;
  }
  void act(Ask a) {  // these calls do not come as messages of the window, so it has to be told
    ui->ask(std::move(a));
    InvalidateRect(window, nullptr, FALSE);
  }
  Id keyOf(Id id) {  // the tree's name for an item of the Ui
    build();
    return index.count(id) ? id : kNone;
  }
  UiaRect onScreen(const Rect& r) const {
    POINT p{0, 0};
    ClientToScreen(window, &p);
    const double k = ui ? ui->scale() : 1;
    return {p.x + r.x * k, p.y + r.y * k, r.w * k, r.h * k};
  }
};
using StatePtr = std::shared_ptr<Access::State>;

namespace {

constexpr HRESULT kGone = static_cast<HRESULT>(UIA_E_ELEMENTNOTAVAILABLE);

HRESULT giveText(VARIANT* v, std::string_view s) {
  v->vt = VT_BSTR;
  v->bstrVal = SysAllocString(wide(s).c_str());
  return v->bstrVal ? S_OK : E_OUTOFMEMORY;
}
HRESULT giveNumber(VARIANT* v, long n) {
  v->vt = VT_I4;
  v->lVal = n;
  return S_OK;
}
HRESULT giveBool(VARIANT* v, bool b) {
  v->vt = VT_BOOL;
  v->boolVal = b ? VARIANT_TRUE : VARIANT_FALSE;
  return S_OK;
}

CONTROLTYPEID controlType(Role r) {
  switch (r) {
    case Role::button: return UIA_ButtonControlTypeId;
    case Role::link: return UIA_HyperlinkControlTypeId;
    case Role::tab: return UIA_TabItemControlTypeId;
    case Role::toggle: return UIA_ButtonControlTypeId;
    case Role::check: return UIA_CheckBoxControlTypeId;
    case Role::edit: return UIA_EditControlTypeId;
    case Role::list: return UIA_ComboBoxControlTypeId;
    case Role::item: return UIA_ListItemControlTypeId;
    case Role::progress: return UIA_ProgressBarControlTypeId;
    case Role::slider: return UIA_SliderControlTypeId;
    case Role::picture: return UIA_ImageControlTypeId;
    case Role::text:
    case Role::note:
    case Role::heading: return UIA_TextControlTypeId;
  }
  return UIA_CustomControlTypeId;
}

ComPtr<IRawElementProviderSimple> element(const StatePtr& s, Id key);

// ---- text, for reading by character, word and line

class TextRange : public RuntimeClass<RuntimeClassFlags<ClassicCom>, ITextRangeProvider> {
 public:
  TextRange(StatePtr s, Id key, size_t from, size_t to) : s_(std::move(s)), key_(key), from_(from), to_(to) {}

  size_t from() const { return from_; }
  size_t to() const { return to_; }

  IFACEMETHODIMP Clone(ITextRangeProvider** out) override { return give(from_, to_, out); }
  IFACEMETHODIMP Compare(ITextRangeProvider* other, BOOL* out) override {
    const auto* o = static_cast<TextRange*>(other);
    *out = o && o->key_ == key_ && o->from_ == from_ && o->to_ == to_;
    return S_OK;
  }
  IFACEMETHODIMP CompareEndpoints(TextPatternRangeEndpoint mine, ITextRangeProvider* other,
      TextPatternRangeEndpoint its, int* out) override {
    const auto* o = static_cast<TextRange*>(other);
    if (!o) return E_INVALIDARG;
    const size_t a = mine == TextPatternRangeEndpoint_Start ? from_ : to_;
    const size_t b = its == TextPatternRangeEndpoint_Start ? o->from_ : o->to_;
    *out = a < b ? -1 : a > b ? 1 : 0;
    return S_OK;
  }
  IFACEMETHODIMP ExpandToEnclosingUnit(TextUnit unit) override {
    const wstring t = text();
    from_ = start(t, std::min(from_, t.size()), unit);
    to_ = next(t, from_, unit);
    return S_OK;
  }
  IFACEMETHODIMP FindAttribute(TEXTATTRIBUTEID, VARIANT, BOOL, ITextRangeProvider** out) override {
    *out = nullptr;
    return S_OK;
  }
  IFACEMETHODIMP FindText(BSTR what, BOOL backward, BOOL ignoreCase, ITextRangeProvider** out) override {
    *out = nullptr;
    wstring in = part(), find(what, SysStringLen(what));
    if (find.empty()) return E_INVALIDARG;
    if (ignoreCase) {
      CharLowerBuffW(in.data(), static_cast<DWORD>(in.size()));
      CharLowerBuffW(find.data(), static_cast<DWORD>(find.size()));
    }
    const size_t at = backward ? in.rfind(find) : in.find(find);
    return at == wstring::npos ? S_OK : give(from_ + at, from_ + at + find.size(), out);
  }
  IFACEMETHODIMP GetAttributeValue(TEXTATTRIBUTEID id, VARIANT* out) override {
    const Item* i = s_->item(key_);
    if (id == UIA_IsReadOnlyAttributeId) return giveBool(out, !i || i->role != Role::edit);
    out->vt = VT_UNKNOWN;
    return UiaGetReservedNotSupportedValue(&out->punkVal);
  }
  IFACEMETHODIMP GetBoundingRectangles(SAFEARRAY** out) override {
    const Item* i = s_->item(key_);
    std::vector<double> v;
    const auto add = [&](const Rect& part) {
      if (part.w <= 0 || part.h <= 0) return;
      const UiaRect r = s_->onScreen(part);
      v.insert(v.end(), {r.left, r.top, r.width, r.height});
    };
    if (i && !i->hidden && to_ > from_) {
      std::vector<DWRITE_HIT_TEST_METRICS> lines(256);
      UINT32 n = 0;
      if (i->letters && SUCCEEDED(i->letters->HitTestTextRange(static_cast<UINT32>(from_),
          static_cast<UINT32>(to_ - from_), i->lettersX, i->lettersY, lines.data(), 256, &n))) {
        for (UINT32 k = 0; k < n; k++)
          add(Rect{lines[k].left, lines[k].top, lines[k].width, lines[k].height}.both(i->rect));
      } else {
        add(i->rect);
      }
    }
    *out = SafeArrayCreateVector(VT_R8, 0, static_cast<ULONG>(v.size()));
    if (!*out) return E_OUTOFMEMORY;
    for (LONG n = 0; n < static_cast<LONG>(v.size()); n++) {
      if (const HRESULT hr = SafeArrayPutElement(*out, &n, &v[n]); FAILED(hr)) {
        SafeArrayDestroy(std::exchange(*out, nullptr));
        return hr;
      }
    }
    return S_OK;
  }
  IFACEMETHODIMP GetEnclosingElement(IRawElementProviderSimple** out) override { return element(s_, key_).CopyTo(out); }
  IFACEMETHODIMP GetText(int most, BSTR* out) override {
    wstring t = part();
    if (most >= 0 && t.size() > static_cast<size_t>(most)) t.resize(most);
    *out = SysAllocStringLen(t.data(), static_cast<UINT>(t.size()));
    return *out ? S_OK : E_OUTOFMEMORY;
  }
  IFACEMETHODIMP Move(TextUnit unit, int count, int* moved) override {
    const wstring t = text();
    const bool empty = from_ == to_;
    size_t at = empty ? std::min(from_, t.size()) : start(t, std::min(from_, t.size()), unit);
    *moved = step(t, at, unit, count);
    if (!empty && at >= t.size() && !t.empty() && *moved > 0) {  // the end is not a unit of its own
      at = start(t, t.size() - 1, unit);
      --*moved;
    }
    from_ = at;
    to_ = empty ? at : next(t, at, unit);
    return S_OK;
  }
  IFACEMETHODIMP MoveEndpointByUnit(TextPatternRangeEndpoint end, TextUnit unit, int count, int* moved) override {
    const wstring t = text();
    size_t& at = end == TextPatternRangeEndpoint_Start ? from_ : to_;
    at = std::min(at, t.size());
    *moved = step(t, at, unit, count);
    keepOrder(end);
    return S_OK;
  }
  IFACEMETHODIMP MoveEndpointByRange(TextPatternRangeEndpoint mine, ITextRangeProvider* other,
                                     TextPatternRangeEndpoint its) override {
    const auto* o = static_cast<TextRange*>(other);
    if (!o) return E_INVALIDARG;
    (mine == TextPatternRangeEndpoint_Start ? from_ : to_) = its == TextPatternRangeEndpoint_Start ? o->from_ : o->to_;
    keepOrder(mine);
    return S_OK;
  }
  IFACEMETHODIMP Select() override {
    const Item* i = s_->item(key_);
    if (!i) return kGone;
    s_->act({Ask::select, i->id, {}, from_, to_});
    return S_OK;
  }
  IFACEMETHODIMP AddToSelection() override { return static_cast<HRESULT>(UIA_E_INVALIDOPERATION); }
  IFACEMETHODIMP RemoveFromSelection() override { return static_cast<HRESULT>(UIA_E_INVALIDOPERATION); }
  IFACEMETHODIMP ScrollIntoView(BOOL) override { return S_OK; }
  IFACEMETHODIMP GetChildren(SAFEARRAY** out) override {
    *out = SafeArrayCreateVector(VT_UNKNOWN, 0, 0);
    return *out ? S_OK : E_OUTOFMEMORY;
  }

 private:
  StatePtr s_;
  Id key_;
  size_t from_, to_;  // UTF-16 positions

  wstring text() const {
    const Item* i = s_->item(key_);
    return i ? wide(i->role == Role::edit ? i->value : i->name) : wstring();
  }
  wstring part() const {
    const wstring t = text();
    const size_t a = std::min(from_, t.size());
    return t.substr(a, std::min(to_, t.size()) - a);
  }
  HRESULT give(size_t from, size_t to, ITextRangeProvider** out) const {
    return Make<TextRange>(s_, key_, from, std::max(from, to)).CopyTo(out);
  }
  void keepOrder(TextPatternRangeEndpoint moved) {
    if (from_ <= to_) return;
    (moved == TextPatternRangeEndpoint_Start ? to_ : from_) = moved == TextPatternRangeEndpoint_Start ? from_ : to_;
  }
  static bool wordy(wchar_t c) { return iswalnum(c) || c == L'_' || c == L'\''; }
  // Does a unit begin at this place?
  static bool begins(const wstring& t, size_t at, TextUnit unit) {
    if (at == 0 || at >= t.size()) return true;
    switch (unit) {
      case TextUnit_Character: return !IS_LOW_SURROGATE(t[at]) && !(t[at] >= 0x300 && t[at] < 0x370);
      case TextUnit_Format:
      case TextUnit_Word: return !iswspace(t[at]) && (iswspace(t[at - 1]) || wordy(t[at]) != wordy(t[at - 1]));
      case TextUnit_Line:
      case TextUnit_Paragraph: return t[at - 1] == L'\n';
      default: return false;  // pages and the document: all of it
    }
  }
  static size_t start(const wstring& t, size_t at, TextUnit unit) {
    if (at == t.size() && at > 0) at--;
    while (at > 0 && !begins(t, at, unit)) at--;
    return at;
  }
  static size_t next(const wstring& t, size_t at, TextUnit unit) {
    if (at < t.size()) at++;
    while (at < t.size() && !begins(t, at, unit)) at++;
    return at;
  }
  static int step(const wstring& t, size_t& at, TextUnit unit, int count) {
    int moved = 0;
    for (; count > 0 && at < t.size(); count--, moved++) at = next(t, at, unit);
    for (; count < 0 && at > 0; count++, moved--) {
      at--;
      while (at > 0 && !begins(t, at, unit)) at--;
    }
    return moved;
  }
};

// ---- the window, its areas, and what is in them

class Element : public RuntimeClass < RuntimeClassFlags<ClassicCom>, IRawElementProviderSimple,
    IRawElementProviderFragment, IRawElementProviderFragmentRoot, IInvokeProvider, IToggleProvider, IValueProvider,
    ISelectionItemProvider, IExpandCollapseProvider, IRangeValueProvider, IScrollItemProvider, ITextProvider > {
 public:
  enum Kind { root, area, item };
  Element(StatePtr s, Kind kind, Id key, int area) : s_(std::move(s)), kind_(kind), key_(key), area_(area) {}

  // ---- IRawElementProviderSimple
  IFACEMETHODIMP get_ProviderOptions(ProviderOptions* out) override {
    *out = static_cast<ProviderOptions>(ProviderOptions_ServerSideProvider | ProviderOptions_UseComThreading);
    return S_OK;
  }
  IFACEMETHODIMP GetPatternProvider(PATTERNID id, IUnknown** out) override {
    *out = nullptr;
    if (kind_ != item) return S_OK;
    const Item* i = now();
    if (!i) return kGone;
    const Role r = i->role;
    IUnknown* p = nullptr;
    switch (id) {
      case UIA_InvokePatternId:
        if (r == Role::button || r == Role::link || r == Role::tab || r == Role::item)
          p = static_cast<IInvokeProvider *>(this);
        break;
      case UIA_TogglePatternId:
        if (r == Role::toggle || r == Role::check) p = static_cast<IToggleProvider*>(this);
        break;
      case UIA_ValuePatternId:
        if (r == Role::edit || r == Role::list || r == Role::slider) p = static_cast<IValueProvider*>(this);
        break;
      case UIA_SelectionItemPatternId:
        if (r == Role::tab || r == Role::item) p = static_cast<ISelectionItemProvider*>(this);
        break;
      case UIA_ExpandCollapsePatternId:
        if (r == Role::list) p = static_cast<IExpandCollapseProvider*>(this);
        break;
      case UIA_RangeValuePatternId:
        if (r == Role::progress && !i->value.empty()) p = static_cast<IRangeValueProvider*>(this);
        break;
      case UIA_ScrollItemPatternId:
        if (i->scroll) p = static_cast<IScrollItemProvider*>(this);
        break;
      case UIA_TextPatternId:
        if (r == Role::edit || r == Role::text) p = static_cast<ITextProvider*>(this);
        break;
    }
    if (p) p->AddRef();
    *out = p;
    return S_OK;
  }
  IFACEMETHODIMP GetPropertyValue(PROPERTYID id, VARIANT* out) override {
    VariantInit(out);
    if (!s_->ui) return kGone;
    if (id == UIA_FrameworkIdPropertyId) return giveText(out, "Super Ultra");
    if (kind_ == root) return S_OK;  // the window itself is described by Windows
    if (kind_ == area) return areaProperty(id, out);
    const Item* i = now();
    if (!i) return kGone;
    switch (id) {
      case UIA_ControlTypePropertyId: return giveNumber(out, controlType(i->role));
      case UIA_NamePropertyId: return giveText(out, i->name);
      case UIA_HelpTextPropertyId: {
        const std::string help = s_->help(key_);
        return help.empty() ? S_OK : giveText(out, help);
      }
      case UIA_AutomationIdPropertyId: {
        char hex[20];
        snprintf(hex, sizeof hex, "%016llx", key_);
        return giveText(out, hex);
      }
      case UIA_IsKeyboardFocusablePropertyId:
        return giveBool(out, i->focusable && !i->disabled);
      case UIA_HasKeyboardFocusPropertyId:
        return giveBool(out, s_->ui->focused(i->id));
      case UIA_IsEnabledPropertyId:
        return giveBool(out, !i->disabled);
      case UIA_IsOffscreenPropertyId:
        return giveBool(out, i->hidden);
      case UIA_IsControlElementPropertyId:
        return giveBool(out, true);
      case UIA_IsContentElementPropertyId:
        return giveBool(out, true);
      case UIA_IsPasswordPropertyId:
        return giveBool(out, i->secret);
      case UIA_HeadingLevelPropertyId:
        return i->role == Role::heading ? giveNumber(out, i->level == 1 ? HeadingLevel1 : HeadingLevel2) : S_OK;
      case UIA_LocalizedControlTypePropertyId:
        return i->role == Role::toggle ? giveText(out, "switch") : S_OK;
      // A state that no pattern carries: "done" of a setup step, the hint beside a command.
      case UIA_ItemStatusPropertyId:
        {
          const bool said = i->value.empty() || i->value == "selected" || i->role == Role::edit
              || i->role == Role::toggle || i->role == Role::check || i->role == Role::list
              || i->role == Role::progress || i->role == Role::slider;
        return said ? S_OK : giveText(out, i->value);
      }
    }
    return S_OK;
  }
  IFACEMETHODIMP get_HostRawElementProvider(IRawElementProviderSimple** out) override {
    *out = nullptr;
    return kind_ == root && s_->ui ? UiaHostProviderFromHwnd(s_->window, out) : S_OK;
  }

  // ---- IRawElementProviderFragment
  IFACEMETHODIMP Navigate(NavigateDirection to, IRawElementProviderFragment** out) override {
    *out = nullptr;
    if (!s_->ui) return kGone;
    s_->build();
    const std::vector<int>& areas = s_->areas;
    const std::vector<Node>& nodes = s_->nodes;
    const bool first = to == NavigateDirection_FirstChild, last = to == NavigateDirection_LastChild;
    if (kind_ == root) {
      if ((first || last) && !areas.empty()) return make(area, kNone, first ? areas.front() : areas.back(), out);
      return S_OK;
    }
    const int step = to == NavigateDirection_NextSibling ? 1 : to == NavigateDirection_PreviousSibling ? -1 : 0;
    if (kind_ == area) {
      if (to == NavigateDirection_Parent) return make(root, kNone, 0, out);
      const auto at = std::find(areas.begin(), areas.end(), area_);
      if (at == areas.end()) return kGone;
      if (step) {
        const auto n = at - areas.begin() + step;
        return n >= 0 && n < static_cast<ptrdiff_t>(areas.size()) ? make(area, kNone, areas[n], out) : S_OK;
      }
      int found = -1;
      for (int n = 0; n < static_cast<int>(nodes.size()); n++) {
        if (nodes[n].area == area_ && (last || found < 0)) found = n;
      }
      return (first || last) && found >= 0 ? make(item, nodes[found].key, area_, out) : S_OK;
    }
    const auto at = s_->index.find(key_);
    if (at == s_->index.end()) return kGone;
    const int mine = nodes[at->second].area;
    if (to == NavigateDirection_Parent) return make(area, kNone, mine, out);
    const int n = at->second + step;
    if (!step || n < 0 || n >= static_cast<int>(nodes.size()) || nodes[n].area != mine) return S_OK;
    return make(item, nodes[n].key, mine, out);
  }
  IFACEMETHODIMP GetRuntimeId(SAFEARRAY** out) override {
    *out = nullptr;
    if (kind_ == root) return S_OK;
    int id[] = {UiaAppendRuntimeId, kind_ == area ? area_ : static_cast<int>(key_ >> 32), kind_ == area ? 0
        : static_cast<int>(key_)};
    *out = SafeArrayCreateVector(VT_I4, 0, 3);
    if (!*out) return E_OUTOFMEMORY;
    HRESULT hr = S_OK;
    for (LONG n = 0; n < 3 && SUCCEEDED(hr); n++) hr = SafeArrayPutElement(*out, &n, &id[n]);
    if (SUCCEEDED(hr)) return S_OK;
    SafeArrayDestroy(*out);
    *out = nullptr;
    return hr;
  }
  IFACEMETHODIMP get_BoundingRectangle(UiaRect* out) override {
    *out = {};
    if (!s_->ui) return kGone;
    if (kind_ == root) {
      *out = s_->onScreen(s_->ui->whole());
    } else if (kind_ == area) {
      *out = s_->onScreen(s_->ui->areas[area_].rect);
    } else if (const Item* i = now()) {
      if (!i->hidden) *out = s_->onScreen(i->rect);
    } else {
      return kGone;
    }
    return S_OK;
  }
  IFACEMETHODIMP GetEmbeddedFragmentRoots(SAFEARRAY** out) override {
    *out = nullptr;
    return S_OK;
  }
  IFACEMETHODIMP SetFocus() override {
    if (kind_ != item) return S_OK;
    const Item* i = now();
    if (!i) return kGone;
    if (!i->focusable) return static_cast<HRESULT>(UIA_E_INVALIDOPERATION);
    s_->act({Ask::focus, i->id});
    return S_OK;
  }
  IFACEMETHODIMP get_FragmentRoot(IRawElementProviderFragmentRoot** out) override {
    return Make<Element>(s_, root, kNone, 0).CopyTo(out);
  }

  // ---- IRawElementProviderFragmentRoot
  IFACEMETHODIMP ElementProviderFromPoint(double x, double y, IRawElementProviderFragment** out) override {
    *out = nullptr;
    if (!s_->ui) return kGone;
    s_->build();
    POINT p{static_cast<LONG>(x), static_cast<LONG>(y)};
    ScreenToClient(s_->window, &p);
    const float cx = p.x / s_->ui->scale(), cy = p.y / s_->ui->scale();
    const Node* best = nullptr;
    int layer = -1;
    for (const Node& n : s_->nodes) {
      const Item& i = s_->ui->seen[n.item];
      if (i.hidden || !i.rect.has(cx, cy) || i.layer < layer) continue;
      best = &n;
      layer = i.layer;
    }
    return best ? make(item, best->key, best->area, out) : S_OK;
  }
  IFACEMETHODIMP GetFocus(IRawElementProviderFragment** out) override {
    *out = nullptr;
    if (!s_->ui) return kGone;
    const Id key = s_->keyOf(s_->ui->focusNow());
    return key ? make(item, key, 0, out) : S_OK;
  }

  // ---- what can be done
  IFACEMETHODIMP Invoke() override { return click(); }
  IFACEMETHODIMP Toggle() override { return click(); }
  IFACEMETHODIMP get_ToggleState(ToggleState* out) override {
    const Item* i = now();
    if (!i) return kGone;
    *out = i->value == "on" ? ToggleState_On : ToggleState_Off;
    return S_OK;
  }
  IFACEMETHODIMP SetValue(LPCWSTR text) override {
    const Item* i = now();
    if (!i) return kGone;
    if (i->disabled) return static_cast<HRESULT>(UIA_E_ELEMENTNOTENABLED);
    if (i->role != Role::edit) return static_cast<HRESULT>(UIA_E_INVALIDOPERATION);
    s_->act({Ask::set, i->id, text ? text : L""});
    return S_OK;
  }
  IFACEMETHODIMP get_Value(BSTR* out) override {
    const Item* i = now();
    if (!i) return kGone;
    *out = SysAllocString(wide(i->value).c_str());
    return *out ? S_OK : E_OUTOFMEMORY;
  }
  IFACEMETHODIMP get_IsReadOnly(BOOL* out) override {
    const Item* i = now();
    *out = !i || i->role != Role::edit || i->disabled;
    return S_OK;
  }
  IFACEMETHODIMP Select() override { return click(); }
  IFACEMETHODIMP AddToSelection() override { return click(); }
  IFACEMETHODIMP RemoveFromSelection() override { return static_cast<HRESULT>(UIA_E_INVALIDOPERATION); }
  IFACEMETHODIMP get_IsSelected(BOOL* out) override {
    const Item* i = now();
    if (!i) return kGone;
    *out = i->value == "selected" || i->value == "current";
    return S_OK;
  }
  IFACEMETHODIMP get_SelectionContainer(IRawElementProviderSimple** out) override {
    *out = nullptr;
    return S_OK;
  }
  IFACEMETHODIMP Expand() override { return expanded() ? S_OK : click(); }
  IFACEMETHODIMP Collapse() override {
    const Item* i = now();
    if (!i) return kGone;
    if (s_->ui->popupOf(i->id)) {
      s_->ui->closePopup();
      InvalidateRect(s_->window, nullptr, FALSE);
      return S_OK;
    }
    return expanded() ? click() : S_OK;
  }
  IFACEMETHODIMP get_ExpandCollapseState(ExpandCollapseState* out) override {
    *out = expanded() ? ExpandCollapseState_Expanded : ExpandCollapseState_Collapsed;
    return S_OK;
  }
  IFACEMETHODIMP SetValue(double) override { return static_cast<HRESULT>(UIA_E_INVALIDOPERATION); }
  IFACEMETHODIMP get_Value(double* out) override {
    const Item* i = now();
    *out = i ? atof(i->value.c_str()) : 0;
    return S_OK;
  }
  IFACEMETHODIMP get_Maximum(double* out) override { return *out = 100, S_OK; }
  IFACEMETHODIMP get_Minimum(double* out) override { return *out = 0, S_OK; }
  IFACEMETHODIMP get_LargeChange(double* out) override { return *out = 0, S_OK; }
  IFACEMETHODIMP get_SmallChange(double* out) override { return *out = 0, S_OK; }
  IFACEMETHODIMP ScrollIntoView() override {
    const Item* i = now();
    if (!i) return kGone;
    s_->ui->reveal(*i);
    InvalidateRect(s_->window, nullptr, FALSE);
    return S_OK;
  }

  // ---- ITextProvider
  IFACEMETHODIMP GetSelection(SAFEARRAY** out) override {
    const Item* i = now();
    if (!i) return kGone;
    const size_t a = std::min(i->caret, i->anchor), b = std::max(i->caret, i->anchor);
    ComPtr<ITextRangeProvider> range = Make<TextRange>(s_, key_, a, b);
    *out = SafeArrayCreateVector(VT_UNKNOWN, 0, 1);
    if (!range || !*out) return E_OUTOFMEMORY;
    LONG zero = 0;
    return SafeArrayPutElement(*out, &zero, range.Get());
  }
  IFACEMETHODIMP GetVisibleRanges(SAFEARRAY** out) override {
    ComPtr<ITextRangeProvider> range;
    const HRESULT ok = get_DocumentRange(&range);
    if (FAILED(ok)) return ok;
    *out = SafeArrayCreateVector(VT_UNKNOWN, 0, 1);
    LONG zero = 0;
    return *out ? SafeArrayPutElement(*out, &zero, range.Get()) : E_OUTOFMEMORY;
  }
  IFACEMETHODIMP RangeFromChild(IRawElementProviderSimple *, ITextRangeProvider **out) override {
    return get_DocumentRange(out);
  }
  IFACEMETHODIMP RangeFromPoint(UiaPoint at, ITextRangeProvider** out) override {
    const Item* i = now();
    if (!i) return kGone;
    size_t place = 0;
    if (i->letters) {
      const UiaRect r = s_->onScreen(Rect{i->lettersX, i->lettersY, 1, 1});
      BOOL behind = FALSE, inside = FALSE;
      DWRITE_HIT_TEST_METRICS m{};
      if (SUCCEEDED(i->letters->HitTestPoint(static_cast<float>((at.x - r.left) / r.width),
          static_cast<float>((at.y - r.top) / r.height), &behind, &inside, &m)))
        place = m.textPosition + (behind ? m.length : 0);
    }
    return Make<TextRange>(s_, key_, place, place).CopyTo(out);
  }
  IFACEMETHODIMP get_DocumentRange(ITextRangeProvider** out) override {
    const Item* i = now();
    if (!i) return kGone;
    return Make<TextRange>(s_, key_, size_t{0}, wide(i->role == Role::edit ? i->value : i->name).size()).CopyTo(out);
  }
  IFACEMETHODIMP get_SupportedTextSelection(SupportedTextSelection* out) override {
    const Item* i = now();
    *out = i && i->role == Role::edit ? SupportedTextSelection_Single : SupportedTextSelection_None;
    return S_OK;
  }

 private:
  StatePtr s_;
  Kind kind_;
  Id key_;
  int area_;

  const Item* now() const { return s_->ui ? s_->item(key_) : nullptr; }
  bool expanded() const {
    const Item* i = now();
    return i && (i->value == "open" || s_->ui->popupOf(i->id));
  }
  HRESULT click() {
    const Item* i = now();
    if (!i) return kGone;
    if (i->disabled) return static_cast<HRESULT>(UIA_E_ELEMENTNOTENABLED);
    s_->act({Ask::click, i->id});
    return S_OK;
  }
  HRESULT make(Kind kind, Id key, int area, IRawElementProviderFragment** out) const {
    return Make<Element>(s_, kind, key, area).CopyTo(out);
  }
  HRESULT areaProperty(PROPERTYID id, VARIANT* out) const {
    if (area_ >= static_cast<int>(s_->ui->areas.size())) return kGone;
    const Area& a = s_->ui->areas[area_];
    const long landmark = a.kind == Area::navigation ? UIA_NavigationLandmarkTypeId : a.kind == Area::page
        ? UIA_MainLandmarkTypeId : 0;
    switch (id) {
      case UIA_ControlTypePropertyId:
        return giveNumber(out, a.kind == Area::dialog ? UIA_WindowControlTypeId : UIA_GroupControlTypeId);
      case UIA_NamePropertyId:
        return giveText(out, a.name);
      case UIA_LandmarkTypePropertyId:
        return landmark ? giveNumber(out, landmark) : S_OK;
      case UIA_IsDialogPropertyId:
        return giveBool(out, a.kind == Area::dialog);
      case UIA_IsControlElementPropertyId:
      case UIA_IsContentElementPropertyId:
      case UIA_IsEnabledPropertyId: return giveBool(out, true);
      case UIA_IsKeyboardFocusablePropertyId: return giveBool(out, false);
    }
    return S_OK;
  }
};

ComPtr<IRawElementProviderSimple> element(const StatePtr& s, Id key) {
  ComPtr<IRawElementProviderSimple> out;
  Make<Element>(s, key ? Element::item : Element::root, key, 0).As(&out);
  return out;
}

}  // namespace

// ---- the window's side

Access::Access(Ui& ui, HWND window) : state_(std::make_shared<State>(ui, window)) {}
Access::~Access() { closing(); }

LRESULT Access::answer(WPARAM w, LPARAM l) {
  if (static_cast<long>(l) != static_cast<long>(UiaRootObjectId) || !state_->ui) return 0;
  if (!state_->ui->listening) {  // from now on every picture also notes its texts
    state_->ui->listening = true;
    state_->ui->again();
    InvalidateRect(state_->window, nullptr, FALSE);
    UpdateWindow(state_->window);
  }
  return UiaReturnRawElementProvider(state_->window, w, l, element(state_, kNone).Get());
}

void Access::drawn() {
  State& s = *state_;
  if (!s.ui || !s.ui->listening) return;
  if (!UiaClientsAreListening()) {
    s.ui->said.clear();
    return;
  }
  for (const std::string& words : s.ui->said) {
    const BSTR text = SysAllocString(wide(words).c_str()), id = SysAllocString(L"status");
    UiaRaiseNotificationEvent(element(state_, kNone).Get(), NotificationKind_ActionCompleted,
                              NotificationProcessing_ImportantMostRecent, text, id);
    SysFreeString(text);
    SysFreeString(id);
  }
  s.ui->said.clear();

  s.build();
  Id shape = 1;
  for (const Node& n : s.nodes) shape = (shape ^ n.key) * 1099511628211ull;
  // An answer that streams in changes it many times a second.
  if (shape != s.shape && GetTickCount64() - s.shapeAt > 250) {
    s.shape = shape;
    s.shapeAt = GetTickCount64();
    UiaRaiseStructureChangedEvent(element(state_, kNone).Get(), StructureChangeType_ChildrenInvalidated, nullptr, 0);
  } else if (shape != s.shape) {
    s.ui->after(260);
  }

  const Id focus = s.keyOf(s.ui->focusNow());
  const Item* i = focus ? s.item(focus) : nullptr;
  if (focus != s.focus) {
    s.focus = focus;
    s.focusValue = i ? i->value : std::string();
    UiaRaiseAutomationEvent(element(state_, focus).Get(), UIA_AutomationFocusChangedEventId);
  } else if (i && i->value != s.focusValue) {
    const auto provider = element(state_, focus);
    VARIANT before, after;
    giveText(&before, s.focusValue);
    giveText(&after, i->value);
    if (i->role == Role::toggle || i->role == Role::check) {
      VARIANT a, b;
      giveNumber(&a, s.focusValue == "on" ? ToggleState_On : ToggleState_Off);
      giveNumber(&b, i->value == "on" ? ToggleState_On : ToggleState_Off);
      UiaRaiseAutomationPropertyChangedEvent(provider.Get(), UIA_ToggleToggleStatePropertyId, a, b);
    } else {
      UiaRaiseAutomationPropertyChangedEvent(provider.Get(), UIA_ValueValuePropertyId, before, after);
      if (i->role == Role::edit) UiaRaiseAutomationEvent(provider.Get(), UIA_Text_TextChangedEventId);
    }
    VariantClear(&before);
    VariantClear(&after);
    s.focusValue = i->value;
  }
}

void Access::closing() {
  if (!state_->ui) return;
  state_->ui = nullptr;
  UiaReturnRawElementProvider(state_->window, 0, 0, nullptr);
  UiaDisconnectAllProviders();
}

}  // namespace ui
