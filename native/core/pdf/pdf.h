// The text of a PDF file, page by page: a reader of our own, because Windows' runs words together where a paper is set
// tightly. It opens no file and asks nothing, and is called only in the process that can do nothing else (readers.cpp).
//
// From the bottom: object (values) - crypt, filter, file (the store of values) - names, font (codes to letters) - lines
// (letters to lines) - drawing (follows a page) - pdf.cpp (the pages in their order).
#pragma once
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace pdf {

// One text for every page, in order; empty for a page without any. False: `error` says why, for the user.
// work: about how many bytes may be looked at; a book of 5,000 pages needs half of it.
bool read(std::string_view bytes, std::vector<std::string>& pages, std::string& error, uint64_t work = 1'000'000'000);

}  // namespace pdf
