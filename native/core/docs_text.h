// Plain text out of a document's bytes: txt, md, html, docx and pdf. The app calls it only in the process that can do
// nothing else (readers.cpp), so it opens no file and asks nothing. PDF has a reader of its own, in pdf/.
#pragma once
#include <string>
#include <string_view>
#include <vector>

namespace docs_text {

struct Part {
  int page = 0;  // 0: the document has no pages (anything but a PDF)
  std::string text;
};

// False: the bytes are not this kind of document, or it could not be read; `error` says why in words for the user.
bool textOf(std::string_view kind, std::string_view bytes, std::vector<Part>& out, std::string& error);

// UTF-8 with U+FFFD in place of every invalid sequence, used for txt, md and html.
std::wstring decodeUtf8(std::string_view bytes);
std::string encodeUtf8(std::wstring_view text);

}  // namespace docs_text
