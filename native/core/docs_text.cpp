#include "docs_text.h"

#include <windows.h>

#include <algorithm>
#include <cstring>

#include "archive.h"
#include "docs_rules.h"
#include "pdf/pdf.h"

using std::string;
using std::wstring;
using std::wstring_view;

// ---- html: comments, scripts and styles are dropped, then tags, then entities are decoded once

namespace {

bool wordChar(char16_t c) {
  return (c >= L'a' && c <= L'z') || (c >= L'A' && c <= L'Z') || (c >= L'0' && c <= L'9') || c == L'_';
}

bool startsWithNoCase(wstring_view text, size_t at, wstring_view word) {
  if (at + word.size() > text.size()) return false;
  for (size_t k = 0; k < word.size(); k++) {
    char16_t c = text[at + k];
    if (c >= L'A' && c <= L'Z') c = static_cast<char16_t>(c + 32);
    if (c != word[k]) return false;
  }
  return true;
}

// Through `</name ...>` from `at` (just past the opening tag's name); npos: it never closes.
size_t closingTag(wstring_view text, size_t at, wstring_view name) {
  for (size_t i = at; i + 2 + name.size() <= text.size(); i++) {
    if (text[i] != L'<' || text[i + 1] != L'/' || !startsWithNoCase(text, i + 2, name)) continue;
    size_t end = text.find(L'>', i + 2 + name.size());
    if (end == wstring_view::npos) return end;
    return end + 1;
  }
  return wstring_view::npos;
}

// The end of a comment's `-->` or `--!>` from `at` (just past `<!--`); npos: it never ends.
size_t commentEnd(wstring_view text, size_t at) {
  for (size_t i = at; i + 2 < text.size(); i++) {
    if (text[i] != L'-' || text[i + 1] != L'-') continue;
    if (text[i + 2] == L'>') return i + 3;
    if (text[i + 2] == L'!' && i + 3 < text.size() && text[i + 3] == L'>') return i + 4;
  }
  return wstring_view::npos;
}

}  // namespace

namespace docs_text {

namespace {

// ---- UTF-8: one U+FFFD per bad sequence

void pushUtf16(wstring& out, unsigned c) {
  if (c < 0x10000) {
    out += static_cast<wchar_t>(c);
  } else {
    c -= 0x10000;
    out += static_cast<wchar_t>(0xD800 + (c >> 10));
    out += static_cast<wchar_t>(0xDC00 + (c & 0x3FF));
  }
}

unsigned sequenceLength(unsigned char lead) {
  if (lead < 0x80) return 1;
  if (lead >= 0xC2 && lead < 0xE0) return 2;
  if (lead >= 0xE0 && lead < 0xF0) return 3;
  if (lead >= 0xF0 && lead < 0xF5) return 4;
  return 0;
}

}  // namespace

std::wstring decodeUtf8(std::string_view bytes) {
  wstring out;
  out.reserve(bytes.size());
  for (size_t i = 0; i < bytes.size();) {
    const unsigned char lead = static_cast<unsigned char>(bytes[i]);
    if (lead < 0x80) {
      out += static_cast<wchar_t>(lead);
      i++;
      continue;
    }
    const unsigned want = sequenceLength(lead);
    if (!want) {
      out += static_cast<wchar_t>(0xFFFD);
      i++;
      continue;
    }
    // What follows the first byte: too long a form, half a pair and anything above the last character are ruled out by
    // the second byte. The part up to the first wrong byte is one bad sequence.
    unsigned c = lead & (want == 2 ? 0x1F : want == 3 ? 0x0F : 0x07), have = 1;
    for (; have < want && i + have < bytes.size(); have++) {
      const unsigned char more = static_cast<unsigned char>(bytes[i + have]);
      const unsigned char low = have > 1 ? 0x80 : lead == 0xE0 ? 0xA0 : lead == 0xF0 ? 0x90 : 0x80;
      const unsigned char high = have > 1 ? 0xBF : lead == 0xED ? 0x9F : lead == 0xF4 ? 0x8F : 0xBF;
      if (more < low || more > high) break;
      c = c << 6 | (more & 0x3F);
    }
    if (have < want) {
      out += static_cast<wchar_t>(0xFFFD);
      i += have;
      continue;
    }
    pushUtf16(out, c);
    i += want;
  }
  return out;
}

namespace {

unsigned hexValue(char16_t c) {
  if (c >= L'0' && c <= L'9') return static_cast<unsigned>(c - L'0');
  if (c >= L'a' && c <= L'f') return static_cast<unsigned>(c - L'a' + 10);
  return static_cast<unsigned>(c - L'A' + 10);
}

// One pass, so `&amp;lt;` becomes the text `&lt;`, never `<`. Unknown entities stay as written.
void decodeEntities(wstring& text) {
  wstring out;
  out.reserve(text.size());
  for (size_t i = 0; i < text.size();) {
    if (text[i] != L'&') {
      out += text[i++];
      continue;
    }
    size_t at = i + 1;
    bool hex = false, decimal = false;
    if (at < text.size() && text[at] == L'#') {
      if (at + 1 < text.size() && (text[at + 1] == L'x' || text[at + 1] == L'X')) {
        hex = true;
        at += 2;
      } else {
        decimal = true;
        at++;
      }
    }
    size_t digits = at;
    if (hex) {
      while (digits < text.size() && digits < at + 6 &&
             ((text[digits] >= L'0' && text[digits] <= L'9') || (text[digits] >= L'a' && text[digits] <= L'f') ||
              (text[digits] >= L'A' && text[digits] <= L'F')))
        digits++;
    } else if (decimal) {
      while (digits < text.size() && digits < at + 7 && text[digits] >= L'0' && text[digits] <= L'9') digits++;
    } else {
      while (digits < text.size() && ((text[digits] >= L'a' && text[digits] <= L'z') ||
                                      (text[digits] >= L'A' && text[digits] <= L'Z')))
        digits++;
    }
    const bool shut = digits < text.size() && text[digits] == L';' && digits > at;
    unsigned code = 0;
    if (shut && (hex || decimal)) {
      for (size_t d = at; d < digits; d++) code = code * (hex ? 16 : 10) + hexValue(text[d]);
    }
    if (shut && (hex || decimal) && code > 0 && code <= 0x10FFFF && (code < 0xD800 || code >= 0xE000)) {
      pushUtf16(out, code);
      i = digits + 1;
      continue;
    }
    if (shut && !hex && !decimal) {
      wstring name(text.substr(at, digits - at));
      for (wchar_t& c : name)
        if (c >= L'A' && c <= L'Z') c = static_cast<wchar_t>(c + 32);
      const wchar_t* found = nullptr;
      if (name == L"nbsp") found = L" ";
      if (name == L"amp") found = L"&";
      if (name == L"lt") found = L"<";
      if (name == L"gt") found = L">";
      if (name == L"quot") found = L"\"";
      if (name == L"apos") found = L"'";
      if (found) {
        out += found;
        i = digits + 1;
        continue;
      }
    }
    out += text[i++];
  }
  text = std::move(out);
}

using docs_rules::isSpace;

void collapseSpaces(wstring& text) {
  wstring out;  // `[ \t]+\n` first, since it is the only rule that keeps a newline
  out.reserve(text.size());
  for (size_t i = 0; i < text.size();) {
    if (text[i] == L' ' || text[i] == L'\t') {
      size_t run = i;
      while (run < text.size() && (text[run] == L' ' || text[run] == L'\t')) run++;
      if (run < text.size() && text[run] == L'\n') {
        out += L'\n';
        i = run + 1;
        continue;
      }
    }
    out += text[i++];
  }
  text.clear();  // `[ \t]{2,}` to one space, then `\n{3,}` to two
  text.reserve(out.size());
  for (size_t i = 0; i < out.size();) {
    if ((out[i] == L' ' || out[i] == L'\t') && i + 1 < out.size() && (out[i + 1] == L' ' || out[i + 1] == L'\t')) {
      text += L' ';
      i += 2;
      while (i < out.size() && (out[i] == L' ' || out[i] == L'\t')) i++;
      continue;
    }
    if (out[i] == L'\n' && i + 2 < out.size() && out[i + 1] == L'\n' && out[i + 2] == L'\n') {
      text += L"\n\n";
      i += 3;
      while (i < out.size() && out[i] == L'\n') i++;
      continue;
    }
    text += out[i++];
  }
}

wstring htmlToText(wstring_view html) {
  wstring out;
  out.reserve(html.size());
  const size_t lastEnd = html.rfind(L'>');  // behind it, no tag ends any more
  for (size_t i = 0; i < html.size();) {
    if (html[i] == L'<' && startsWithNoCase(html, i + 1, L"!--")) {
      const size_t end = commentEnd(html, i + 4);
      i = end == wstring_view::npos ? html.size() : end;
      out += L' ';
      continue;
    }
    bool element = false;
    for (wstring_view name : {wstring_view(L"script"), wstring_view(L"style")}) {
      if (html[i] == L'<' && startsWithNoCase(html, i + 1, name) &&
          (i + 1 + name.size() >= html.size() || !wordChar(html[i + 1 + name.size()]))) {
        const size_t end = closingTag(html, i + 1 + name.size(), name);
        i = end == wstring_view::npos ? html.size() : end;
        out += L' ';
        element = true;
        break;
      }
    }
    if (element) continue;
    if (html[i] == L'<' && lastEnd != wstring_view::npos && i + 1 < lastEnd && html[i + 1] != L'>') {
      i = html.find(L'>', i + 1) + 1;
      out += L' ';
      continue;
    }
    out += html[i++];
  }
  decodeEntities(out);
  collapseSpaces(out);
  size_t from = 0, to = out.size();
  while (from < to && isSpace(out[from])) from++;
  while (to > from && isSpace(out[to - 1])) to--;
  return out.substr(from, to - from);
}

// ---- docx: a small strict reader over word/document.xml, in memory
//
// Paragraphs separated by two newlines, w:t text, w:tab as a tab,
// w:br as a newline, deleted text skipped, text boxes once (only the chosen branch of an AlternateContent block).

constexpr size_t kDocxMost = 200u << 20;  // unpacked bytes cap
constexpr int kXmlMaxDepth = 200;

constexpr char kWordNs[] = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
constexpr char kMcNs[] = "http://schemas.openxmlformats.org/markup-compatibility/2006";

struct XmlParser {
  std::string_view xml;
  size_t at = 0;
  string error;
  int depth = 0;
  int unseen = 0;  // above 0: inside something that does not count, such as deleted text
  std::vector<std::pair<string, string>> bindings;  // prefix to namespace, innermost last
  std::vector<wstring> paragraphs, open;           // open paragraphs, innermost last

  bool fail(const string& why) {
    if (error.empty()) error = why;
    return false;
  }
  string uriOf(std::string_view prefix) {
    for (size_t i = bindings.size(); i-- > 0;) {
      if (bindings[i].first == prefix) return bindings[i].second;
    }
    return {};
  }
  // Character data with entities resolved; false: not well-formed.
  bool characters(wstring& text) {
    while (at < xml.size() && (xml[at] != '<' || xml.compare(at, 9, "<![CDATA[") == 0)) {
      if (xml.compare(at, 9, "<![CDATA[") == 0) {
        const size_t end = xml.find("]]>", at + 9);
        if (end == std::string_view::npos) return fail("The Word file is damaged.");
        text += decodeUtf8(xml.substr(at + 9, end - at - 9));
        at = end + 3;
        continue;
      }
      if (xml[at] != '&') {
        const size_t run = xml.find_first_of("<&", at);
        const size_t to = run == std::string_view::npos ? xml.size() : run;
        text += decodeUtf8(xml.substr(at, to - at));
        at = to;
        continue;
      }
      const size_t end = xml.find(';', at + 1);
      if (end == std::string_view::npos || end - at > 12) return fail("The Word file is damaged.");
      const std::string_view name(xml.data() + at + 1, end - at - 1);
      if (name == "amp") {
        text += L'&';
      } else if (name == "lt") {
        text += L'<';
      } else if (name == "gt") {
        text += L'>';
      } else if (name == "quot") {
        text += L'"';
      } else if (name == "apos") {
        text += L'\'';
      } else if (name.size() > 1 && name[0] == '#') {
        unsigned code = 0;
        const bool hex = name.size() > 2 && (name[1] == 'x' || name[1] == 'X');
        for (size_t k = hex ? 2 : 1; k < name.size(); k++) {
          const char c = name[k];
          const bool digit = c >= '0' && c <= '9' && !hex;
          const bool figure = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
          if ((hex && !figure) || (!hex && !digit)) return fail("The Word file is damaged.");
          code = code * (hex ? 16 : 10)
              + (c <= '9' ? static_cast<unsigned>(c - '0') : static_cast<unsigned>(c & 15) + 9);
        }
        if (!code || code > 0x10FFFF || (code >= 0xD800 && code < 0xE000)) return fail("The Word file is damaged.");
        pushUtf16(text, code);
      } else {
        return fail("The Word file is damaged.");
      }
      at = end + 1;
    }
    return true;
  }
  void spaces() {
    while (at < xml.size() && (xml[at] == ' ' || xml[at] == '\t' || xml[at] == '\r' || xml[at] == '\n')) at++;
  }
  // An attribute value, with quotes removed; numeric indicates a number was read.
  bool attribute(string& name, string& value) {
    const size_t from = at;
    while (at < xml.size() && xml[at] != '=' && xml[at] != '>' && xml[at] != '/' && xml[at] != ' ' &&
           xml[at] != '\t' && xml[at] != '\r' && xml[at] != '\n')
      at++;
    if (at == from) return false;
    name = string(xml.substr(from, at - from));
    spaces();
    if (at >= xml.size() || xml[at] != '=') return false;
    at++;
    spaces();
    if (at >= xml.size() || (xml[at] != '"' && xml[at] != '\'')) return false;
    const char quote = xml[at++];
    value.clear();
    while (at < xml.size() && xml[at] != quote) {
      if (xml[at] == '<') return false;
      value += xml[at++];
    }
    if (at >= xml.size()) return false;
    at++;
    return true;
  }
  bool skipComment() {  // just past `<!--`
    const size_t end = xml.find("-->", at);
    if (end == std::string_view::npos) return fail("The Word file is damaged.");
    at = end + 3;
    return true;
  }
  bool skipProcessing() {  // just past `<?`
    const size_t end = xml.find("?>", at);
    if (end == std::string_view::npos) return fail("The Word file is damaged.");
    at = end + 2;
    return true;
  }
  bool misc();  // one comment or processing instruction at `<`; false: neither
  bool openTag(string& uri, string& local, bool& shut);  // one start tag at `<`
  bool endTag(const string& uri, std::string_view local);  // the matching end tag at `</`
  bool children(const string& uri, std::string_view local);
  bool document();
};

bool XmlParser::misc() {
  if (xml.compare(at, 4, "<!--") == 0) {
    at += 4;
    return skipComment();
  }
  if (xml.compare(at, 2, "<?") == 0) {
    at += 2;
    return skipProcessing();
  }
  return false;
}

bool XmlParser::openTag(string& uri, string& local, bool& shut) {
  at++;  // the `<`
  const size_t from = at;
  while (at < xml.size() && xml[at] != '>' && xml[at] != '/' && xml[at] != ' ' && xml[at] != '\t' &&
         xml[at] != '\r' && xml[at] != '\n')
    at++;
  if (at == from) return fail("The Word file is damaged.");
  const std::string_view name(xml.data() + from, at - from);
  const size_t cut = name.find(':');
  const std::string_view prefix = cut == std::string_view::npos ? std::string_view() : name.substr(0, cut);
  local = string(cut == std::string_view::npos ? name : name.substr(cut + 1));
  shut = false;
  for (;;) {
    spaces();
    if (at >= xml.size()) return fail("The Word file is damaged.");
    if (xml[at] == '>') {
      at++;
      break;
    }
    if (xml.compare(at, 2, "/>") == 0) {
      at += 2;
      shut = true;
      break;
    }
    string key, value;
    if (!attribute(key, value)) return fail("The Word file is damaged.");
    if (key == "xmlns") bindings.emplace_back("", value);
    if (key.compare(0, 6, "xmlns:") == 0) bindings.emplace_back(key.substr(6), value);
  }
  uri = uriOf(prefix);
  return true;
}

bool XmlParser::endTag(const string& uri, std::string_view local) {
  at += 2;  // the `</`
  const size_t from = at;
  while (at < xml.size() && xml[at] != '>' && xml[at] != ' ' && xml[at] != '\t' && xml[at] != '\r' &&
         xml[at] != '\n')
    at++;
  const std::string_view name(xml.data() + from, at - from);
  spaces();
  if (at >= xml.size() || xml[at] != '>') return fail("The Word file is damaged.");
  at++;
  const size_t cut = name.find(':');
  const std::string_view prefix = cut == std::string_view::npos ? std::string_view() : name.substr(0, cut);
  const std::string_view tag = cut == std::string_view::npos ? name : name.substr(cut + 1);
  if (uriOf(prefix) != uri || tag != local) return fail("The Word file is damaged.");
  return true;
}

bool XmlParser::children(const string& uri, std::string_view local) {
  const bool alternate = uri == kMcNs && local == "AlternateContent";
  wstring skipped;
  for (;;) {
    // Between elements only whitespace may stand; anything else is thrown away with the text it belongs to.
    if (!characters(skipped)) return false;
    skipped.clear();
    if (at >= xml.size()) return fail("The Word file is damaged.");
    if (xml.compare(at, 2, "</") == 0) return endTag(uri, local);
    if (xml.compare(at, 4, "<!--") == 0 || xml.compare(at, 2, "<?") == 0) {
      if (!misc()) return false;
      continue;
    }
    if (xml.compare(at, 9, "<![CDATA[") == 0) {
      const size_t end = xml.find("]]>", at + 9);
      if (end == std::string_view::npos) return fail("The Word file is damaged.");
      at = end + 3;  // character data outside w:t never counts
      continue;
    }
    if (xml.compare(at, 2, "<!") == 0) return fail("This Word file is not supported.");
    const size_t kept = bindings.size();
    string childUri, child;
    bool shut = false;
    if (!openTag(childUri, child, shut)) return false;
    const bool text = childUri == kWordNs && child == "t";
    const bool tab = childUri == kWordNs && child == "tab";
    const bool line = childUri == kWordNs && child == "br";
    const bool paragraph = childUri == kWordNs && child == "p";
    const bool deleted = childUri == kWordNs && (child == "del" || child == "delText");
    const bool field = childUri == kWordNs && child == "instrText";
    if (++depth > kXmlMaxDepth) return fail("The Word file is too deeply nested.");
    if (deleted || field || (alternate && !(childUri == kMcNs && child == "Choice"))) {
      // Deleted runs, field code and the losing branch: parsed for shape, but thrown away.
      unseen++;
      if (!shut && !children(childUri, child)) return false;
      unseen--;
    } else if (text) {
      wstring run;
      if (!characters(run)) return false;
      if (xml.compare(at, 2, "</") != 0) return fail("The Word file is damaged.");
      if (!endTag(childUri, child)) return false;
      if (!open.empty() && !unseen) open.back() += run;
    } else {
      if ((tab || line) && !open.empty() && !unseen) open.back() += tab ? L'\t' : L'\n';
      if (paragraph) open.emplace_back();
      if (!shut && !children(childUri, child)) return false;
      if (paragraph) {
        if (!unseen) paragraphs.push_back(std::move(open.back()));
        open.pop_back();
      }
    }
    depth--;
    bindings.resize(kept);
  }
}

bool XmlParser::document() {
  if (xml.compare(0, 3, "\xEF\xBB\xBF") == 0) at = 3;
  for (;;) {
    spaces();
    if (at < xml.size() && (xml.compare(at, 4, "<!--") == 0 || xml.compare(at, 2, "<?") == 0)) {
      if (!misc()) return false;
      continue;
    }
    break;
  }
  const bool bang = at + 2 <= xml.size() && xml.compare(at, 2, "<!") == 0;
  if (at >= xml.size() || xml[at] != '<' || xml.compare(at, 2, "</") == 0 || bang)
    return fail(bang ? "This Word file is not supported." : "The Word file is damaged.");
  string uri, local;
  bool shut = false;
  if (!openTag(uri, local, shut)) return false;
  if (uri != kWordNs || local != "document") return fail("The Word file is damaged.");
  if (!shut && !children(uri, local)) return false;
  for (;;) {
    spaces();
    if (at < xml.size() && (xml.compare(at, 4, "<!--") == 0 || xml.compare(at, 2, "<?") == 0)) {
      if (!misc()) return false;
      continue;
    }
    break;
  }
  if (at != xml.size()) return fail("The Word file is damaged.");
  return true;
}

bool docxText(std::string_view bytes, std::string& text, std::string& error) {
  archive::Zip zip;
  const auto read = [&](uint64_t offset, size_t size) {
    if (offset >= bytes.size()) return string();
    const size_t at = static_cast<size_t>(offset);
    return string(bytes.substr(at, std::min(size, bytes.size() - at)));
  };
  string zipError;
  if (!zip.open(read, bytes.size(), zipError)) return error = "The Word file is damaged.", false;
  const archive::Entry* doc = zip.find("word/document.xml");
  if (!doc) return error = "The Word file is damaged.", false;
  string xml;
  if (!zip.extract(*doc, xml, kDocxMost, error)) return false;
  XmlParser parser{std::string_view(xml)};
  if (!parser.document()) return error = parser.error, false;
  wstring joined;
  for (size_t i = 0; i < parser.paragraphs.size(); i++) {
    if (i) joined += L"\n\n";
    joined += parser.paragraphs[i];
  }
  text = encodeUtf8(joined);
  return true;
}

}  // namespace

bool textOf(std::string_view kind, std::string_view bytes, std::vector<Part>& out, std::string& error) {
  out.clear();
  if (kind == "txt" || kind == "md") {
    wstring text = decodeUtf8(bytes);
    if (!text.empty() && text[0] == 0xFEFF) text.erase(0, 1);  // one leading byte-order mark
    out.push_back({0, encodeUtf8(text)});
    return true;
  }
  if (kind == "html") {
    out.push_back({0, encodeUtf8(htmlToText(decodeUtf8(bytes)))});
    return true;
  }
  if (kind == "docx") {
    string text;
    if (!docxText(bytes, text, error)) return false;
    out.push_back({0, text});
    return true;
  }
  if (kind == "pdf") {
    std::vector<string> pages;
    if (!pdf::read(bytes, pages, error)) return false;
    for (string& text : pages) out.push_back({static_cast<int>(out.size()) + 1, std::move(text)});
    return true;
  }
  return error = "Use a PDF, Word, Markdown, text, or HTML file.", false;
}

std::string encodeUtf8(std::wstring_view text) {
  string out;
  out.reserve(text.size());
  for (size_t i = 0; i < text.size();) {
    unsigned c = text[i];
    if (c >= 0xD800 && c < 0xDC00 && i + 1 < text.size() && text[i + 1] >= 0xDC00 && text[i + 1] < 0xE000) {
      c = 0x10000 + ((c - 0xD800) << 10) + (text[i + 1] - 0xDC00);
      i += 2;
    } else {
      if (c >= 0xD800 && c < 0xE000) c = 0xFFFD;  // a lone half never reaches a file
      i++;
    }
    if (c < 0x80) {
      out += static_cast<char>(c);
    } else if (c < 0x800) {
      out += static_cast<char>(0xC0 | c >> 6);
      out += static_cast<char>(0x80 | (c & 63));
    } else if (c < 0x10000) {
      out += static_cast<char>(0xE0 | c >> 12);
      out += static_cast<char>(0x80 | (c >> 6 & 63));
      out += static_cast<char>(0x80 | (c & 63));
    } else {
      out += static_cast<char>(0xF0 | c >> 18);
      out += static_cast<char>(0x80 | (c >> 12 & 63));
      out += static_cast<char>(0x80 | (c >> 6 & 63));
      out += static_cast<char>(0x80 | (c & 63));
    }
  }
  return out;
}

}  // namespace docs_text
