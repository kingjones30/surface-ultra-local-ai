// Documents: rules, text extraction and the calls, with a loopback
// server standing in for the services. Exit code: the number of failed checks.
#include <winsock2.h>
#include <ws2tcpip.h>

#include <atomic>
#include <cstdio>
#include <functional>
#include <string>
#include <thread>
#include <vector>

#include "archive.h"
#include "core.h"
#include "pdf_maker.h"
#include "docs.h"
#include "docs_rules.h"
#include "docs_text.h"
#include "logic.h"
#include "readers.h"
#include "sandbox.h"

using std::string;
using std::vector;
using std::wstring;

namespace {

int g_ok = 0, g_bad = 0;
void check(bool passed, const string& what) {
  if (passed) {
    g_ok++;
    return;
  }
  if (g_bad++ < 60) {
    printf("FAIL %s\n", what.substr(0, 400).c_str());
  }
}

wstring wide(const string& s) {
  wstring out(s.size(), 0);
  for (size_t i = 0; i < s.size(); i++) out[i] = static_cast<wchar_t>(static_cast<unsigned char>(s[i]));
  return out;
}

string g_runDir;
const string& runDir() { return g_runDir; }

wstring wpath(const string& relative) { return wide(runDir() + "\\" + relative); }

void writeBytes(const wstring& path, const string& data) {
  const size_t cut = wstring(path).find_last_of(L"\\/");
  os::makeFolders(wstring(path).substr(0, cut));
  if (!os::writeFile(path, data)) check(false, "could not write " + os::utf8(path));
}

string readBytes(const wstring& path) {
  string out;
  if (!os::readFile(path, out, 1ll << 32)) check(false, "could not read " + os::utf8(path));
  return out;
}

void freshDir(const string& name) {
  os::removeTree(wpath(name));
  if (!os::makeFolders(wpath(name))) check(false, "could not make " + name);
}

// ---- fixtures made by the test itself

string pdfEscape(const string& text) {
  string out;
  for (char c : text) {
    if (c == '(' || c == ')' || c == '\\') out += '\\';
    out += c;
  }
  return out;
}

unsigned adler32(const string& data) {
  unsigned a = 1, b = 0;
  for (unsigned char c : data) {
    a = (a + c) % 65521;
    b = (b + a) % 65521;
  }
  return b << 16 | a;
}

// A zlib stream made of stored blocks only, so the test needs no compressor.
string zlibStored(const string& data) {
  string out = "\x78\x01";
  for (size_t at = 0; at < data.size();) {
    const size_t take = std::min(data.size() - at, size_t{60000});
    const bool last = at + take == data.size();
    out += static_cast<char>(last ? 1 : 0);
    const unsigned n = static_cast<unsigned>(take);
    out += static_cast<char>(n & 255);
    out += static_cast<char>(n >> 8);
    out += static_cast<char>(~n & 255);
    out += static_cast<char>(~n >> 8);
    out.append(data.substr(at, take));
    at += take;
  }
  const unsigned adler = adler32(data);
  out += static_cast<char>(adler >> 24);
  out += static_cast<char>(adler >> 16);
  out += static_cast<char>(adler >> 8);
  out += static_cast<char>(adler);
  return out;
}

string makePdf(const vector<vector<string>>& pages, bool flate) {
  vector<string> objects;
  objects.push_back("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  vector<int> contentOf, pageOf;
  for (const vector<string>& lines : pages) {
    string run = "BT /F1 24 Tf 72 720 Td 14 TL ";
    for (size_t i = 0; i < lines.size(); i++) {
      if (i) run += "T* ";
      run += "(" + pdfEscape(lines[i]) + ") Tj ";
    }
    run += "ET";
    const string stream = flate ? zlibStored(run) : run;
    string obj = "<< /Length " + std::to_string(stream.size());
    if (flate) obj += " /Filter /FlateDecode";
    contentOf.push_back(static_cast<int>(objects.size()) + 1);
    objects.push_back(obj + " >>\nstream\n" + stream + "\nendstream");
    pageOf.push_back(static_cast<int>(objects.size()) + 1);
    objects.push_back("");
  }
  const int pagesId = static_cast<int>(objects.size()) + 1;
  string kids;
  for (size_t i = 0; i < pageOf.size(); i++) {
    objects[pageOf[i] - 1] = "<< /Type /Page /Parent " + std::to_string(pagesId) + " 0 R /MediaBox [0 0 612 792] " +
                             "/Contents " + std::to_string(contentOf[i]) +
                             " 0 R /Resources << /Font << /F1 1 0 R >> >> >>";
    if (i) kids += " ";
    kids += std::to_string(pageOf[i]) + " 0 R";
  }
  objects.push_back("<< /Type /Pages /Count " + std::to_string(pageOf.size()) + " /Kids [" + kids + "] >>");
  objects.push_back("<< /Type /Catalog /Pages " + std::to_string(pagesId) + " 0 R >>");
  string pdf = "%PDF-1.4\n";
  vector<size_t> offsets;
  for (size_t i = 0; i < objects.size(); i++) {
    offsets.push_back(pdf.size());
    pdf += std::to_string(i + 1) + " 0 obj\n" + objects[i] + "\nendobj\n";
  }
  const size_t xref = pdf.size();
  pdf += "xref\n0 " + std::to_string(objects.size() + 1) + "\n0000000000 65535 f \n";
  char at[24];
  for (size_t o : offsets) {
    snprintf(at, sizeof at, "%010zu 00000 n \n", o);
    pdf += at;
  }
  pdf += "trailer\n<< /Size " + std::to_string(objects.size() + 1) + " /Root " + std::to_string(objects.size()) +
         " 0 R >>\nstartxref\n" + std::to_string(xref) + "\n%%EOF\n";
  return pdf;
}

void put16(string& out, unsigned v) {
  out += static_cast<char>(v & 255);
  out += static_cast<char>(v >> 8);
}
void put32(string& out, unsigned v) {
  put16(out, v & 65535);
  put16(out, v >> 16);
}
void poke32(string& out, size_t at, unsigned v) {
  for (int i = 0; i < 4; i++) out[at + static_cast<size_t>(i)] = static_cast<char>(v >> (8 * i));
}

// A zip with stored entries only.
string makeZip(const vector<std::pair<string, string>>& files) {
  string local, central;
  vector<unsigned> offsets;
  for (const auto& [name, data] : files) {
    offsets.push_back(static_cast<unsigned>(local.size()));
    const unsigned crc = archive::crc32(data);
    local += "PK\x03\x04";
    put16(local, 20);
    put16(local, 0);
    put16(local, 0);
    put16(local, 0);
    put16(local, 0);
    put32(local, crc);
    put32(local, static_cast<unsigned>(data.size()));
    put32(local, static_cast<unsigned>(data.size()));
    put16(local, static_cast<unsigned>(name.size()));
    put16(local, 0);
    local += name + data;
    central += "PK\x01\x02";
    put16(central, 20);
    put16(central, 20);
    put16(central, 0);
    put16(central, 0);
    put16(central, 0);
    put16(central, 0);
    put32(central, crc);
    put32(central, static_cast<unsigned>(data.size()));
    put32(central, static_cast<unsigned>(data.size()));
    put16(central, static_cast<unsigned>(name.size()));
    put16(central, 0);
    put16(central, 0);
    put16(central, 0);
    put16(central, 0);
    put32(central, 0);
    put32(central, offsets.back());
    central += name;
  }
  string out = local;
  const unsigned at = static_cast<unsigned>(local.size());
  out += central;
  out += "PK\x05\x06";
  put16(out, 0);
  put16(out, 0);
  put16(out, static_cast<unsigned>(files.size()));
  put16(out, static_cast<unsigned>(files.size()));
  put32(out, static_cast<unsigned>(central.size()));
  put32(out, at);
  put16(out, 0);
  return out;
}

constexpr char kDocxNs[] = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

string makeDocx(const string& body) {
  return makeZip({{"word/document.xml", "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n"
                                        "<w:document xmlns:w=\"" +
                                            string(kDocxNs) + "\" xmlns:mc=\"http://schemas.openxmlformats.org/" +
                                            "markup-compatibility/2006\"><w:body>" + body + "</w:body></w:document>"}});
}

// ---- a small loopback server standing in for the services

struct Server {
  std::function<string(const string& method, const string& path, const string& body)> handle;
  std::atomic<bool> stop{false};
  SOCKET heard = INVALID_SOCKET;
  std::thread worker;

  static string readRequest(SOCKET s, string& method, string& path, string& body) {
    string head;
    char block[4096];
    for (;;) {
      const int n = recv(s, block, sizeof block, 0);
      if (n <= 0) return "closed";
      head.append(block, n);
      const size_t cut = head.find("\r\n\r\n");
      if (cut != string::npos) {
        const size_t first = head.find(' ');
        const size_t second = head.find(' ', first + 1);
        method = head.substr(0, first);
        path = head.substr(first + 1, second - first - 1);
        size_t length = 0;
        const size_t at = head.find("Content-Length:");
        if (at != string::npos) length = strtoull(head.c_str() + at + 15, nullptr, 10);
        body = head.substr(cut + 4);
        while (body.size() < length) {
          const int more = recv(s, block, sizeof block, 0);
          if (more <= 0) return "closed";
          body.append(block, more);
        }
        body.resize(length);
        return {};
      }
      if (head.size() > (1 << 20)) return "too big";
    }
  }

  int serve() {  // on a port that is free; returns it
    WSADATA d;
    check(WSAStartup(MAKEWORD(2, 2), &d) == 0, "the network is there");
    heard = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    sockaddr_in at{};
    at.sin_family = AF_INET;
    at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    int length = sizeof at;
    if (bind(heard, reinterpret_cast<sockaddr*>(&at), length) || listen(heard, 8)
        || getsockname(heard, reinterpret_cast<sockaddr*>(&at), &length)) {
      check(false, "a server for the test could not start");
      return 0;
    }
    worker = std::thread([this] {
      for (;;) {
        fd_set read;
        FD_ZERO(&read);
        FD_SET(heard, &read);
        timeval wait{0, 100000};
        if (select(0, &read, nullptr, nullptr, &wait) <= 0) {
          if (stop) return;
          continue;
        }
        SOCKET s = accept(heard, nullptr, nullptr);
        if (s == INVALID_SOCKET) {
          if (stop) return;
          continue;
        }
        string method, path, body;
        const string problem = readRequest(s, method, path, body);
        const string answer = problem.empty() && handle ? handle(method, path, body) : string();
        if (!answer.empty()) send(s, answer.data(), static_cast<int>(answer.size()), 0);
        closesocket(s);
      }
    });
    return ntohs(at.sin_port);
  }

  void stopNow() {
    stop = true;
    if (heard != INVALID_SOCKET) closesocket(heard);
    if (worker.joinable()) worker.join();
    WSACleanup();
  }
};

string jsonAnswer(int status, const string& body) {
  return "HTTP/1.1 " + std::to_string(status) + " ok\r\nContent-Type: application/json\r\nContent-Length: " +
         std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
}

Json ask(core::Core& c, const char* call, const Json& args) { return c.ask(call, args.items()); }
Json ask(core::Core& c, const char* call) { return c.ask(call); }

string askError(core::Core& c, const string& call, const Json& args) {
  try {
    const Json out = ask(c, call.c_str(), args);
    if (out["ok"].is(Json::Bool) && !out["ok"].boolean()) return out["error"].string();
    return "no error: " + out.dump();
  } catch (const std::exception& e) {
    return string("threw: ") + e.what();
  }
}

core::Core::Places testPlaces(const string& name) {
  const wstring run = wpath(name);
  return {os::join(run, L"program"), run, run, run};
}

void rulesTests() {
  using namespace docs_rules;
  static_assert(kChunkMaxTokens == 480);
  wstring words;
  for (int i = 0; i < 900; i++) {
    if (i) words += L' ';
    wchar_t name[8];
    swprintf(name, 8, L"w%03d", i);
    words += name;
  }
  const vector<RawChunk> chunks = chunkText(words, {800, 100, kChunkMaxTokens});
  check(chunks.size() > 1, "900 words make more than one chunk");
  bool capped = true;
  for (const RawChunk& c : chunks) capped = capped && approximateTokenSpans(c.text).size() <= 480;
  check(capped, "every chunk stays under the embedder cap");
  const string first = docs_text::encodeUtf8(chunks[0].text), second = docs_text::encodeUtf8(chunks[1].text);
  check(first.find("w380") != string::npos && first.find("w479") != string::npos, "first chunk overlaps the second");
  check(second.compare(0, 4, "w380") == 0, "second chunk starts at the overlap");
  check(chunkText(L"   ", {}).empty(), "blank text makes no chunks");
  const vector<DraftChunk> spanned =
      chunkDocument({{1, L"Pandas eat bamboo."}, {2, L"Red pandas are not bears."}}, {800, 10, 480});
  check(spanned.size() == 1 && spanned[0].page == 1 && spanned[0].pageEnd == 2, "a chunk records the pages it touches");
  const vector<DraftChunk> plain = chunkDocument({{0, L"A note without pages."}});
  check(plain.size() == 1 && plain[0].page == 0 && plain[0].pageEnd == 0, "text without pages has no page");

  const vector<float> query = {1, 0}, vectors = {1, 0, 0, 1, 1, 1, 0, 0};
  const vector<ScoredIndex> top = cosineTopK(query, vectors, 2, 2);
  check(top.size() == 2 && top[0].index == 0 && top[1].index == 2, "cosine ranks the closest rows");
  check(top[0].score > 0.9999999 && top[0].score < 1.0000001, "exact match scores one");
  check(std::fabs(top[1].score - 1 / std::sqrt(2.0)) < 1e-6, "diagonal scores one over root two");
  check(cosineTopK(query, vectors, 2, 0).empty(), "top zero is empty");
  check(cosineTopK(query, {1}, 2, 1).empty(), "ragged vectors are empty");
  const vector<ScoredIndex> zero = cosineTopK(query, {0, 0}, 2, 1);
  check(zero.size() == 1 && zero[0].score == 0, "a zero row scores zero");

  check(parseCitations(L"See [2], again [2], also [01] and [4].", 3) == vector<int>({1, 2}),
        "citations keep range once");
  check(parseCitations(L"no numbers", 3).empty(), "no citations is empty");
  check(parseCitations(L"[1]", 0).empty(), "no passages is empty");
  check(parseCitations(L"[12345] [0] [3]", 4) == vector<int>({3}), "long and zero citations are skipped");
  const vector<Passage> passages = {{1, "c", "pandas.pdf", "Pandas eat bamboo.", 1, 2, true, 0.5}};
  const vector<DocsMessage> messages = buildDocsMessages("What do pandas eat?", passages);
  check(messages.size() == 2 && messages[0].content.find(kDocsRule) != string::npos,
        "the model is told to say when the answer is missing");
  check(messages[1].content.find("[1]") != string::npos, "the question carries the passage number");
  check(messages[1].content.find("pandas.pdf, pages 1-2") != string::npos, "the question carries the pages");
  check(messages[1].content.find("Question: What do pandas eat?") != string::npos,
        "the question carries the question");
  check(passageWhere("a.pdf", 0, 0) == "a.pdf", "no page is the bare name");
  check(passageWhere("a.pdf", 3, 3) == "a.pdf, page 3", "one page");
  check(passageWhere("a.pdf", 3, 5) == "a.pdf, pages 3-5", "a page range");

  const vector<MappedRank> mapped = mapRerank({5, 8, 2}, {{9, 1}, {0, 0.8}, {0, 0.7}, {2, 0.4}}, 6);
  check(mapped.size() == 2 && mapped[0].chunkIndex == 5 && mapped[0].score == 0.8 && mapped[1].chunkIndex == 2 &&
            mapped[1].score == 0.4,
        "rerank maps scores back and skips duplicates");
  check(mapRerank({5, 8, 2}, {{1, 0.5}}, 0).empty(), "rerank keep zero is empty");
}

void textTests() {
  vector<docs_text::Part> out;
  string error;
  check(docs_text::textOf("txt", "Pandas eat bamboo.", out, error) && out.size() == 1 && out[0].page == 0 &&
            out[0].text == "Pandas eat bamboo.",
        "txt comes through");
  check(docs_text::textOf("md", "# Pandas\n\neat.", out, error) && out[0].text == "# Pandas\n\neat.",
        "md is not rendered");
  check(docs_text::textOf("nope", "x", out, error) == false
      && error == "Use a PDF, Word, Markdown, text, or HTML file.", "an unknown kind is refused");
  const string broken("\xe2\x82" "AB\xc0\xaf\xed\xa0\x80\xf4\x90\x80\x80", 13);
  string marks = "\xEF\xBF\xBD" "AB";
  for (int i = 0; i < 9; i++) marks += "\xEF\xBF\xBD";
  check(docs_text::textOf("txt", broken, out, error), "broken bytes still read");
  check(out[0].text == marks, "broken bytes become one mark each");
  check(docs_text::textOf("txt", "\xEF\xBB\xBF" "A", out, error) && out[0].text == "A", "one byte-order mark goes");
  check(docs_text::textOf("txt", "\xEF\xBB\xBF\xEF\xBB\xBF" "A", out, error) && out[0].text == "\xEF\xBB\xBF" "A",
        "a second mark stays");
  const std::pair<const char*, const char*> html[] = {
      {"<p>a</p><script>alert(1)</script ><p>b</p>", "a b"},
      {"<p>a</p><SCRIPT type=\"x\">bad()</SCRIPT foo><style>p{}</style  ><p>b</p>", "a b"},
      {"<p>kept</p><script>never closed <p>gone</p>", "kept"},
      {"a<!-- hidden <b>x</b> -->b<!-- odd --!>c", "a b c"},
      {"&amp;lt;b&amp;gt; is &lt;b&gt;", "&lt;b&gt; is <b>"},
      {"caf&#233; &#x2014; &quot;x&quot; &apos;y&#39; &bogus; &#0; &#xD800;",
       "caf\xC3\xA9 \xE2\x80\x94 \"x\" 'y' &bogus; &#0; &#xD800;"},
      {"&lt;script&gt;text, not a tag&lt;/script&gt;", "<script>text, not a tag</script>"},
      {"&AMP; &#X41; &#65;", "& A A"},
  };
  for (const auto& [in, want] : html) {
    check(docs_text::textOf("html", in, out, error) && out.size() == 1 && out[0].page == 0 && out[0].text == want,
          string("html: ") + in);
  }
}

void docxTests() {
  vector<docs_text::Part> out;
  string error;
  const string body =
      "<w:p><w:r><w:t>first</w:t><w:tab/><w:t>tabbed</w:t><w:br/><w:t>broken</w:t></w:r></w:p>"
      "<w:p><w:r><w:del><w:r><w:t>gone</w:t></w:r></w:del><w:t>kept</w:t><w:instrText>PAGE</w:instrText></w:r></w:p>"
      "<w:p><w:r><mc:AlternateContent><mc:Choice Requires=\"wps\"><w:drawing><w:txbxContent>"
      "<w:p><w:r><w:t>boxed</w:t></w:r></w:p></w:txbxContent></w:drawing></mc:Choice>"
      "<mc:Fallback><w:p><w:r><w:t>boxed</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent></w:r></w:p>"
      "<w:p><w:r><w:t>last</w:t></w:r></w:p>";
  check(docs_text::textOf("docx", makeDocx(body), out, error) && out.size() == 1 && out[0].page == 0,
        "a docx reads");
  // The boxed paragraph stands on its own; the outer anchor paragraph stays empty beside it.
  check(out.size() == 1 && out[0].text == "first\ttabbed\nbroken\n\nkept\n\nboxed\n\n\n\nlast",
        "tabs, breaks, deletions and one text box");
  const string word = readBytes(os::join(os::parent(wide(__FILE__)), L"panda.docx"));
  check(docs_text::textOf("docx", word, out, error) && out.size() == 1 &&
            out[0].page == 0 && out[0].text.find("Pandas eat bamboo shoots.") != string::npos,
        "the word fixture reads");
  check(docs_text::textOf("docx", makeZip({{"word/other.xml", "<x/>"}}), out, error) == false &&
            error == "The Word file is damaged.",
        "a docx without its document is damaged");
  check(docs_text::textOf("docx", "not a zip", out, error) == false && error == "The Word file is damaged.",
        "a docx that is no zip is damaged");
  check(docs_text::textOf("docx", makeZip({{"word/document.xml", "<w:document xmlns:w=\"" + string(kDocxNs) +
                                                                      "\"><w:body>"}}),
                        out, error) == false &&
            error == "The Word file is damaged.",
        "cut-off xml is damaged");
  check(docs_text::textOf("docx",
                          makeZip({{"word/document.xml",
                                    "<!DOCTYPE x><w:document xmlns:w=\"" + string(kDocxNs) + "\"/>"}}),
                          out, error) == false &&
            error == "This Word file is not supported.",
        "a doctype is not supported");
  string deep = "<w:document xmlns:w=\"" + string(kDocxNs) + "\">";
  for (int i = 0; i < 250; i++) deep += "<w:r>";
  check(docs_text::textOf("docx", makeZip({{"word/document.xml", deep}}), out, error) == false &&
            error == "The Word file is too deeply nested.",
        "deep nesting is refused");
  string zip = makeZip({{"word/document.xml", "<w:document xmlns:w=\"" + string(kDocxNs) + "\"/>"}});
  const size_t cen = zip.find("PK\x01\x02");  // lie about the part's size, as a zip bomb would
  if (cen != string::npos) {
    poke32(zip, cen + 20, 300u << 20);
    poke32(zip, cen + 24, 300u << 20);
  }
  check(docs_text::textOf("docx", zip, out, error) == false, "a huge part fails");
  check(error.find("too large") != string::npos, "a huge part says it is too large");
}

void pdfTests() {
  vector<docs_text::Part> out;
  string error;
  const string hello = makePdf({{"Pandas eat bamboo."}, {"Red pandas are not bears."}}, false);
  check(docs_text::textOf("pdf", hello, out, error), "the two-page pdf reads");
  check(out.size() == 2 && out[0].page == 1 && out[1].page == 2, "one part per page, in order");
  check(out.size() == 2 && out[0].text.find("Pandas eat bamboo.") != string::npos, "page one names the food");
  check(out.size() == 2 && out[1].text.find("Red pandas are not bears.") != string::npos, "page two names the bears");
  writeBytes(wpath("pdf\\three.pdf"), makePdf({{"alpha"}, {"beta", "gamma"}, {"delta"}}, false));
  check(docs_text::textOf("pdf", readBytes(wpath("pdf\\three.pdf")), out, error) && out.size() == 3,
        "three pages read");
  check(out.size() == 3 && out[0].text == "alpha" && out[1].text.find("beta") != string::npos &&
            out[1].text.find("gamma") != string::npos && out[2].text == "delta" && out[2].page == 3,
        "pages carry their own text");
  writeBytes(wpath("pdf\\flate.pdf"), makePdf({{"pressed text"}}, true));
  check(docs_text::textOf("pdf", readBytes(wpath("pdf\\flate.pdf")), out, error) && out.size() == 1 &&
            out[0].text == "pressed text",
        "a FlateDecode stream reads");
  check(docs_text::textOf("pdf", "", out, error) == false && error == "The PDF file is damaged.",
        "an empty pdf is damaged");
  check(docs_text::textOf("pdf", "this is not a pdf", out, error) == false, "garbage is no pdf");
  // The same readers, as the app uses them: in the process without files, network and windows.
  const sandbox::Result kept = sandbox::run("pdf", hello, 30000, 1 << 20);
  check(kept.ok && kept.data == R"([[1,"Pandas eat bamboo."],[2,"Red pandas are not bears."]])",
      "a pdf is read in the sandbox: " + kept.data + kept.error);
  check(sandbox::run("pdf", "no pdf", 30000, 1 << 20).error == "The PDF file is damaged.", "and says what is wrong");
  // What needs Windows' own help must work there too: opening a protected file, and an old Japanese encoding.
  made::File japanese;
  const int font = japanese.add("<</Type/Font/Subtype/Type0/BaseFont/X/Encoding/90ms-RKSJ-H/DescendantFonts[<</Type/Font>>]>>");
  japanese.page("BT /X 10 Tf 72 700 Td <93FA967B> Tj ET", {}, "/X " + made::link(font));
  for (const made::Lock& how : {made::Lock{2, 3, 16}, made::Lock{4, 4, 16, "AESV2"}, made::Lock{5, 6, 32, "AESV3"}}) {
    const sandbox::Result read = sandbox::run("pdf", made::locked(japanese, how), 30000, 1 << 20);
    check(read.ok && read.data == "[[1,\"日本\"]]", "a protected pdf in the sandbox: " + read.data + read.error);
  }
  check(sandbox::run("html", string(8 << 20, '<'), 30000, 32 << 20).ok, "a page of open tags takes no time");
}

std::atomic<int> g_embedMode{0};  // 0 table, 1 http-400, 2 rubbish, 3 wrong count, 4 four-wide, 5 wait
std::atomic<int> g_rerankMode{0};  // 0 reverse, 1 http-500, 2 rubbish, 3 no results, 4 wait, 5 empty list
std::atomic<int> g_healthMode{0};  // 0 ok, 1 http-500, 2 rubbish, 3 hang, 4 drop
HANDLE g_release = nullptr;

string embedVector(const string& text) {
  if (text.find("bamboo") != string::npos) return "[1,0,0]";
  if (text.find("bear") != string::npos) return "[0,1,0]";
  return "[0,0,1]";
}

string servicesHandler(const string& method, const string& path, const string& body) {
  if (method == "GET" && path == "/health") {
    if (g_healthMode == 1) return jsonAnswer(500, "{\"detail\":\"broken\"}");
    if (g_healthMode == 2) return jsonAnswer(200, "not json");
    if (g_healthMode == 3) Sleep(10000);
    if (g_healthMode == 4) return {};
    return jsonAnswer(200, "{\"status\":\"ok\"}");
  }
  if (method == "POST" && path == "/v1/embeddings") {
    if (g_embedMode == 1) return jsonAnswer(400, "{\"detail\":\"too long\"}");
    if (g_embedMode == 2) return jsonAnswer(200, "rubbish");
    if (g_embedMode == 5 && g_release) WaitForSingleObject(g_release, 30000);
    Json parsed;
    vector<string> texts;
    if (Json::parse(body, parsed) && parsed["input"].is(Json::Array)) {
      for (const Json& t : parsed["input"].items()) texts.push_back(t.string());
    }
    if (g_embedMode == 3) {
      return jsonAnswer(200, "{\"data\":[{\"index\":0,\"embedding\":[1,0,0]},{\"index\":1,\"embedding\":[0,1,0]}]}");
    }
    string data;
    for (size_t i = 0; i < texts.size(); i++) {
      if (i) data += ",";
      const string v = g_embedMode == 4 ? "[1,0,0,0]" : embedVector(texts[i]);
      data += "{\"index\":" + std::to_string(i) + ",\"embedding\":" + v + "}";
    }
    return jsonAnswer(200, "{\"data\":[" + data + "],\"model\":\"emb-1\",\"backend\":\"test\"}");
  }
  if (method == "POST" && path == "/v1/rerank") {
    if (g_rerankMode == 1) return jsonAnswer(500, "{\"detail\":\"rerank broken\"}");
    if (g_rerankMode == 2) return jsonAnswer(200, "rubbish");
    if (g_rerankMode == 3) return jsonAnswer(200, "{}");
    if (g_rerankMode == 4 && g_release) WaitForSingleObject(g_release, 30000);
    if (g_rerankMode == 5) return jsonAnswer(200, "{\"model\":\"rr-1\",\"backend\":\"test\",\"results\":[]}");
    return jsonAnswer(200, "{\"model\":\"rr-1\",\"backend\":\"test\",\"results\":[{\"index\":1,\"relevance_score\":0.9},"
                               "{\"index\":0,\"relevance_score\":0.1}]}");
  }
  return jsonAnswer(404, "{}");
}

void setPort(const wchar_t* port) { SetEnvironmentVariableW(L"SURFACE_ULTRA_SERVICESPORT", port); }

int g_callsPort = 0, g_slowPort = 0;

void callsTests() {
  freshDir("calls");
  core::Core c(testPlaces("calls"));
  auto docs = std::make_shared<core::Docs>();
  core::addDocs(c, docs);
  vector<Json> progress;
  c.pushed = [&](const string& channel, const Json& value) {
    if (channel == "docs:progress") progress.push_back(value);
  };
  setPort(wide(std::to_string(g_callsPort)).c_str());

  check(ask(c, "docs:info")["root"].string() == os::utf8(os::join(wpath("calls"), L"docs")),
        "docs live below the test folder");
  check(ask(c, "docs:list")["collections"].items().empty(), "no collections yet");
  check(askError(c, "docs:create", Json::array({Json("")})) == "Type a name first.", "a collection needs a name");
  const Json created = ask(c, "docs:create", Json::array({Json("Pandas")}));
  check(created["ok"].boolean() && created["collection"]["name"].string() == "Pandas", "a collection is created");
  const string id = created["collection"]["id"].string();
  check(!id.empty(), "a collection gets an id");
  check(ask(c, "docs:list")["collections"].items().size() == 1, "the collection is listed");
  const Json coerced = ask(c, "docs:create", Json::array({Json(5)}));
  check(coerced["ok"].boolean() && coerced["collection"]["name"].string() == "5", "a number name is read as text");
  check(ask(c, "docs:delete", Json::array({coerced["collection"]["id"]}))["ok"].boolean(), "the extra one goes");
  const Json renamed = ask(c, "docs:rename", Json::array({Json(id), Json("Bears")}));
  check(renamed["ok"].boolean() && renamed["collection"]["name"].string() == "Bears", "a collection is renamed");
  check(askError(c, "docs:rename", Json::array({Json(id), Json("")})) == "Type a name first.", "rename needs a name");
  check(askError(c, "docs:rename", Json::array({Json("missing"), Json("x")})) == "That collection is not on this PC.",
        "rename of a missing collection fails");
  check(askError(c, "docs:delete", Json::array({Json("missing")})) == "That collection is not on this PC.",
        "delete of a missing collection fails");
  check(askError(c, "docs:ask", Json::array({Json("missing"), Json("q")})) == "That collection is not on this PC.",
        "ask of a missing collection fails");
  check(askError(c, "docs:ask", Json::array({Json(".."), Json("q")})) == "That collection id is not valid.",
        "a climbing id is refused");
  check(askError(c, "docs:ask", Json::array({Json(id), Json("  ")})) == "Type a question first.",
        "a question is needed");
  check(askError(c, "docs:ask", Json::array({Json(id), Json("q")})) ==
            "This collection has no passages yet. Add a document that contains text.",
        "an empty collection has no passages");
  check(ask(c, "docs:list")["collections"].items()[0]["chunks"].number() == 0,
        "an empty collection lists no chunks");

  // Calls that need the services come next, on their own server (started before anything else).
  const int port = g_callsPort;
  // Taken but not listened on: nobody answers here, and no other test can open it meanwhile.
  const SOCKET silent = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  sockaddr_in at{};
  at.sin_family = AF_INET;
  at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  int length = sizeof at;
  check(bind(silent, reinterpret_cast<sockaddr*>(&at), length) == 0
            && getsockname(silent, reinterpret_cast<sockaddr*>(&at), &length) == 0,
        "a port nobody listens on");
  const int dead = ntohs(at.sin_port);

  writeBytes(wpath("calls\\pandas.txt"), "Pandas eat bamboo. A short note about pandas and their food.");
  writeBytes(wpath("calls\\bears.txt"), "Red pandas are not bears. A short note about red pandas.");
  writeBytes(wpath("calls\\empty.txt"), "");
  const auto addPaths = [&](const string& cid, const vector<string>& files) {
    Json items = Json::array();
    for (const string& f : files) items.push(os::utf8(wpath(f)));
    return ask(c, "docs:add", Json::array({Json(cid), items}));
  };
  Json added = addPaths(id, {"calls\\pandas.txt"});
  check(added["ok"].boolean() && added["files"].items().size() == 1, "a text file is added");
  check(added["files"].items().size() == 1 && added["files"].items()[0]["status"].string() == "ready",
        "the file reads ready");
  check(added["files"].items()[0]["chunks"].number() == 1, "a short file is one chunk");
  check(added["errors"].items().empty(), "nothing went wrong");
  check(os::isFile(os::join(os::join(os::join(wpath("calls"), L"docs"), wide(id)), L"vectors.f32")),
        "the vectors sit beside the passages");
  bool sawReading = false, sawEmbedding = false, sawDone = false;
  for (const Json& p : progress) {
    sawReading = sawReading || p["phase"].string() == "reading";
    sawEmbedding = sawEmbedding || p["phase"].string() == "embedding";
    sawDone = sawDone || p["phase"].string() == "done";
  }
  check(sawReading && sawEmbedding && sawDone, "reading, embedding and done are reported");
  added = addPaths(id, {"calls\\bears.txt", "calls\\empty.txt", "calls\\missing.txt", "calls\\pandas.txt"});
  const Json files = added["files"];
  check(files.items().size() == 3, "read files come back, missing ones do not");
  check(files.items()[0]["status"].string() == "ready", "the bear file reads ready");
  check(files.items()[1]["status"].string() == "error", "an empty file is an error file");
  check(files.items()[1]["error"].string() == "No text found in this file.", "empty means no text");
  check(files.items()[2]["name"].string() == "pandas.txt", "a known file reads again");
  check(added["errors"].items().size() == 1, "one error is reported");
  check(added["errors"].items()[0].string() == "That file is not there.", "a missing file is reported");
  check(ask(c, "docs:list")["collections"].items()[0]["chunks"].number() == 2,
        "reading again replaces the chunks");

  Json found = ask(c, "docs:ask", Json::array({Json(id), Json("bamboo")}));
  check(found["ok"].boolean() && found["passages"].items().size() == 2, "two passages answer");
  check(found["passages"].items()[0]["fileName"].string() == "bears.txt", "the re-rank order wins");
  check(found["passages"].items()[0]["n"].number() == 1, "passages are numbered from one");
  check(found["passages"].items()[0]["score"].number() == 0.9, "the re-rank score is kept");
  check(found["passages"].items()[1]["fileName"].string() == "pandas.txt", "the embed order loses");
  check(found["embedModel"].string() == "emb-1" && found["rerankModel"].string() == "rr-1", "the models are named");
  check(found["embedBackend"].string() == "test" && found["rerankBackend"].string() == "test",
        "the backends are named");

  g_rerankMode = 5;
  check(askError(c, "docs:ask", Json::array({Json(id), Json("zzz")})) == "No passages matched.",
        "no re-ranked passages is no answer");
  g_rerankMode = 0;

  g_embedMode = 1;
  added = addPaths(id, {"calls\\pandas.txt"});
  check(added["files"].items()[0]["status"].string() == "error", "a refused embed is an error file");
  check(added["files"].items()[0]["error"].string() == "too long", "the detail comes through");
  g_embedMode = 2;
  added = addPaths(id, {"calls\\pandas.txt"});
  check(added["files"].items()[0]["error"].string() == "The embedding service returned something that was not JSON.",
        "rubbish vectors fail");
  g_embedMode = 3;
  added = addPaths(id, {"calls\\pandas.txt"});
  check(added["files"].items()[0]["error"].string() ==
            "The embedding service returned a different number of vectors than texts.",
        "a wrong vector count fails");
  g_embedMode = 4;
  added = addPaths(id, {"calls\\pandas.txt"});
  check(added["files"].items()[0]["error"].string() ==
            "The embedding size does not match this collection. Re-index the other files before adding this one.",
        "a changed width fails the file");
  g_embedMode = 0;

  // A long file is split and tried again before it fails.
  string longText = "Pandas eat bamboo. ";
  while (longText.size() < 200) longText += longText;
  writeBytes(wpath("calls\\long.txt"), longText);
  g_embedMode = 1;
  added = addPaths(id, {"calls\\long.txt"});
  check(added["files"].items()[0]["status"].string() == "error", "a long file still fails on refusals");
  g_embedMode = 0;

  // Hostile service answers on ask.
  g_rerankMode = 1;
  check(askError(c, "docs:ask", Json::array({Json(id), Json("bamboo")})) == "rerank broken",
        "a broken re-rank fails");
  g_rerankMode = 2;
  check(askError(c, "docs:ask", Json::array({Json(id), Json("bamboo")})) ==
            "Could not reach the services: the re-rank answer was not JSON.",
        "a rubbish re-rank fails");
  g_rerankMode = 3;
  check(askError(c, "docs:ask", Json::array({Json(id), Json("bamboo")})) ==
            "The services did not re-rank these passages.",
        "missing re-rank results fail");
  g_rerankMode = 0;
  g_healthMode = 1;
  check(askError(c, "docs:ask", Json::array({Json(id), Json("bamboo")})) == "broken", "a broken health check fails");
  g_healthMode = 2;
  check(askError(c, "docs:ask", Json::array({Json(id), Json("bamboo")})).find("Not reachable") == 0,
        "a rubbish health check fails");
  setPort(wide(std::to_string(dead)).c_str());
  check(askError(c, "docs:ask", Json::array({Json(id), Json("bamboo")})).find("Not reachable") == 0,
        "a dead port is not reachable");
  setPort(wide(std::to_string(port)).c_str());
  closesocket(silent);
  g_healthMode = 0;

  // Reindexing reads the file again.
  const auto fileIdOf = [&](const string& name) {
    const Json all = ask(c, "docs:list")["collections"].items()[0]["files"];
    for (const Json& f : all.items()) {
      if (f["name"].string() == name) return f["id"].string();
    }
    return string();
  };
  Json reindexed = ask(c, "docs:reindex", Json::array({Json(id), Json(fileIdOf("pandas.txt"))}));
  check(reindexed["ok"].boolean() && reindexed["file"]["status"].string() == "ready", "a file is reindexed");
  check(askError(c, "docs:reindex", Json::array({Json(id), Json("nope")})) == "That file is not in this collection.",
        "an unknown file is not reindexed");
  os::removeFile(wpath("calls\\bears.txt"));
  check(askError(c, "docs:reindex", Json::array({Json(id), Json(fileIdOf("bears.txt"))})) ==
            "That file is no longer where it was saved.",
        "a removed file is not reindexed");

  // A collection of the Electron edition opens: chunks.json as it writes it, vectors as plain float32.
  const wstring compatDir = os::join(os::join(wpath("calls"), L"docs"), L"compat");
  os::makeFolders(compatDir);
  const string compatJson =
      "{\n  \"id\": \"compat\",\n  \"name\": \"Compat\",\n  \"createdAt\": \"2026-01-01T00:00:00.000Z\",\n  "
      "\"updatedAt\": \"2026-01-01T00:00:00.000Z\",\n  \"dim\": 3,\n  \"files\": [\n    {\n      \"id\": \"f1\",\n      "
      "\"name\": \"a.txt\",\n      \"path\": \"C:\\\\x\\\\a.txt\",\n      \"status\": \"ready\",\n      \"error\": null,\n      "
      "\"pages\": null,\n      \"chunks\": 2,\n      \"seconds\": 0.2,\n      \"updatedAt\": \"2026-01-01T00:00:00.000Z\"\n    "
      "}\n  ],\n  \"chunks\": [\n    {\n      \"id\": \"c1\",\n      \"fileId\": \"f1\",\n      \"fileName\": \"a.txt\",\n      "
      "\"page\": null,\n      \"pageEnd\": null,\n      \"text\": \"bamboo shoots\"\n    },\n    {\n      \"id\": \"c2\",\n      "
      "\"fileId\": \"f1\",\n      \"fileName\": \"a.txt\",\n      \"page\": null,\n      \"pageEnd\": null,\n      \"text\": "
      "\"red bear\"\n    }\n  ]\n}";
  writeBytes(os::join(compatDir, L"chunks.json"), compatJson);
  const float compatVectors[6] = {1, 0, 0, 0, 1, 0};
  writeBytes(os::join(compatDir, L"vectors.f32"),
             string(reinterpret_cast<const char*>(compatVectors), sizeof compatVectors));
  const Json compatList = ask(c, "docs:list");
  bool sawCompat = false;
  for (const Json& col : compatList["collections"].items()) sawCompat = sawCompat || col["id"].string() == "compat";
  check(sawCompat, "an original collection is listed");
  found = ask(c, "docs:ask", Json::array({Json("compat"), Json("bamboo")}));
  check(found["ok"].boolean() && found["passages"].items().size() == 2, "an original collection answers");
  check(found["passages"].items()[0]["text"].string() == "red bear", "its passages re-rank");
  check(found["passages"].items()[1]["text"].string() == "bamboo shoots", "its order follows the scores");

  // A damaged store fails in words.
  writeBytes(os::join(compatDir, L"vectors.f32"), string(reinterpret_cast<const char*>(compatVectors), 8));
  check(askError(c, "docs:ask", Json::array({Json("compat"), Json("bamboo")})) ==
            "The index file does not match its passages. Re-index this collection.",
        "a short vector file fails");
  writeBytes(os::join(compatDir, L"vectors.f32"),
             string(reinterpret_cast<const char*>(compatVectors), sizeof compatVectors));
  const wstring hugeDir = os::join(os::join(wpath("calls"), L"docs"), L"huge");
  os::makeFolders(hugeDir);
  writeBytes(os::join(hugeDir, L"chunks.json"), "{\"id\":\"huge\",\"name\":\"h\",\"createdAt\":\"t\",\"updatedAt\":"
                                                 "\"t\",\"dim\":1000000,\"files\":[],\"chunks\":[]}");
  check(askError(c, "docs:ask", Json::array({Json("huge"), Json("q")})) == "That collection is not on this PC.",
        "a huge width is refused");
  writeBytes(os::join(hugeDir, L"chunks.json"), "[1,2]");
  check(askError(c, "docs:ask", Json::array({Json("huge"), Json("q")})) == "That collection is not on this PC.",
        "a wrong shape is refused");
  writeBytes(os::join(hugeDir, L"chunks.json"),
             "{\"id\":\"huge\",\"name\":\"h\",\"createdAt\":\"t\",\"updatedAt\":\"t\",\"dim\":\"3\",\"files\":[],\"chunks\":[]}");
  check(askError(c, "docs:ask", Json::array({Json("huge"), Json("q")})) == "That collection is not on this PC.",
        "a wrong type is refused");
  const wstring noVecDir = os::join(os::join(wpath("calls"), L"docs"), L"novec");
  os::makeFolders(noVecDir);
  writeBytes(os::join(noVecDir, L"chunks.json"),
             "{\"id\":\"novec\",\"name\":\"n\",\"createdAt\":\"t\",\"updatedAt\":\"t\",\"dim\":3,\"files\":[],\"chunks\":["
             "{\"id\":\"c\",\"fileId\":\"f\",\"fileName\":\"a\",\"page\":null,\"pageEnd\":null,\"text\":\"x\"}]}");
  check(askError(c, "docs:ask", Json::array({Json("novec"), Json("q")})) ==
            "The index vectors are missing. Re-index this collection.",
        "missing vectors fail");

  // What this app writes, the Electron edition can read: key order, indent, no trailing newline.
  const string mine = readBytes(os::join(os::join(os::join(wpath("calls"), L"docs"), wide(id)), L"chunks.json"));
  Json mineParsed;
  check(Json::parse(mine, mineParsed), "the written store parses");
  vector<string> keys;
  for (const auto& [k, v] : mineParsed.members()) {
    (void)v;
    keys.push_back(k);
  }
  check(keys == vector<string>({"id", "name", "createdAt", "updatedAt", "dim", "files", "chunks"}),
        "the written keys keep their order");
  check(!mine.empty() && mine.back() != '\n', "no trailing newline, as written");
  check(os::isFile(os::join(os::join(os::join(wpath("calls"), L"docs"), wide(id)), L"chunks.json.bak")),
        "the previous store is kept beside it");
  const string vecBytes = readBytes(os::join(os::join(os::join(wpath("calls"), L"docs"), wide(id)), L"vectors.f32"));
  check(vecBytes.size() == 2 * 3 * 4, "two three-wide vectors are stored");

  // Data sent with the call, and hostile arguments.
  const Json dataItem = Json::object({{"name", "note.txt"}, {"data", app::base64("Pandas eat bamboo.")}});
  const Json addedData = ask(c, "docs:add", Json::array({Json(id), Json::array({dataItem})}));
  check(addedData["files"].items()[0]["status"].string() == "ready", "sent bytes are added");
  check(addedData["files"].items()[0]["name"].string() == "note.txt", "their name is kept");
  const Json badExt = ask(c, "docs:add", Json::array({Json(id), Json::array({Json::object({{"name", "x.exe"}})})}));
  check(badExt["files"].items().empty() && badExt["errors"].items().size() == 1, "one bad item is one error");
  const Json noData = ask(c, "docs:add", Json::array({Json(id), Json::array({Json(5)})}));
  check(noData["files"].items().empty() && noData["errors"].items().size() == 1 &&
            noData["errors"].items()[0].string() == "A file could not be read.",
        "a bare number is not a file");
  const Json notArray = ask(c, "docs:add", Json::array({Json(id), Json("nope")}));
  check(notArray["ok"].boolean() && notArray["files"].items().empty(), "a wrong list adds nothing");
  const Json winPath =
      ask(c, "docs:add", Json::array({Json(id), Json::array({Json("C:\\Windows\\System32\\kernel32.dll")})}));
  check(winPath["files"].items().empty() && winPath["errors"].items().size() == 1, "a system file is refused");
  const wstring sparse = wpath("calls\\sparse.txt");
  os::Handle big(CreateFileW(sparse.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, 0, nullptr));
  if (big) {
    LARGE_INTEGER size{};
    size.QuadPart = (81ll << 20) + 1;
    SetFilePointerEx(big.get(), size, nullptr, FILE_BEGIN);
    SetEndOfFile(big.get());
    big.reset();
    const Json tooBig = ask(c, "docs:add", Json::array({Json(id), Json::array({Json(os::utf8(sparse))})}));
    check(tooBig["files"].items().empty() && tooBig["errors"].items().size() == 1 &&
              tooBig["errors"].items()[0].string().find("80 MB") != string::npos,
          "an 81 MB file is not read");
    os::removeFile(sparse);
  } else {
    check(false, "the sparse file could not be made");
  }

  // A link inside a collection stops its removal.
  const Json linkCol = ask(c, "docs:create", Json::array({Json("Links")}));
  const string linkId = linkCol["collection"]["id"].string();
  const wstring linkDir = os::join(os::join(wpath("calls"), L"docs"), wide(linkId));
  const bool linked =
      CreateSymbolicLinkW(os::join(linkDir, L"sneaky").c_str(), wpath("calls\\pandas.txt").c_str(), 0) != 0;
  if (linked) {
    check(askError(c, "docs:delete", Json::array({Json(linkId)})) ==
              "That collection contains a link, so it was not removed.",
          "a linked collection stays");
    DeleteFileW(os::join(linkDir, L"sneaky").c_str());
    check(ask(c, "docs:delete", Json::array({Json(linkId)}))["ok"].boolean(), "without the link it goes");
  } else {
    printf("NOTE links need privilege here, skipped\n");
  }
}

void slowTests() {
  freshDir("slow");
  core::Core c(testPlaces("slow"));
  auto docs = std::make_shared<core::Docs>();
  core::addDocs(c, docs);
  const int port = g_slowPort;
  setPort(wide(std::to_string(port)).c_str());
  const string id = ask(c, "docs:create", Json::array({Json("Slow")}))["collection"]["id"].string();
  writeBytes(wpath("slow\\note.txt"), "Pandas eat bamboo.");

  Json items = Json::array();
  items.push(os::utf8(wpath("slow\\note.txt")));
  check(ask(c, "docs:add", Json::array({Json(id), items}))["errors"].items().empty(), "a note is read in");

  // A server that never ends: the health check gives up after four seconds.
  g_healthMode = 3;
  const double began = os::nowMs();
  const string silent = askError(c, "docs:ask", Json::array({Json(id), Json("bamboo")}));
  check(silent == "Not reachable: the services did not answer in time.", "a silent server times out: " + silent);
  check(os::nowMs() - began < 20000, "the timeout does not hang the call");
  g_healthMode = 0;

  // A collection that is being read is neither removed nor renamed meanwhile.
  g_release = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  const HANDLE reading = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  c.pushed = [&](const string& channel, const Json&) {
    if (channel == "docs:progress") SetEvent(reading);
  };
  g_embedMode = 5;
  std::atomic<bool> done{false};
  Json answer;
  string failure;
  c.call("docs:add", {Json(id), items}, [&](const Json& value, const string& error) {
    answer = value;
    failure = error;
    done = true;
  });
  check(WaitForSingleObject(reading, 5000) == WAIT_OBJECT_0, "the read says that it began");
  CloseHandle(reading);
  const string busy = "This collection is still being read. Wait for it to finish.";
  check(askError(c, "docs:delete", Json::array({Json(id)})) == busy, "a busy collection is not deleted");
  check(askError(c, "docs:rename", Json::array({Json(id), Json("Other")})) == busy, "nor renamed");
  SetEvent(g_release);
  for (int i = 0; i < 200 && !done; i++) Sleep(50);
  check(done && failure.empty() && answer["files"].items().size() == 1, "the read finishes after the wait");
  g_embedMode = 0;
  CloseHandle(g_release);
  g_release = nullptr;
  // The app ended after the passages were written and before their vectors were.
  const wstring folder = os::join(wpath("slow\\docs"), os::wide(id)), chunks = os::join(folder, L"chunks.json");
  string whole;
  Json more;
  check(os::readFile(chunks, whole) && Json::parse(whole, more), "the passages can be read");
  Json list = more["chunks"];
  list.push(list.items()[0]);
  more.set("chunks", list);
  os::writeFile(chunks + L".bak", whole);
  os::writeFile(chunks, more.dump());
  check(ask(c, "docs:ask", Json::array({Json(id), Json("bamboo")}))["passages"].items().size() == 1,
      "a save that was cut off falls back to the one before");
  check(ask(c, "docs:delete", Json::array({Json(id)}))["ok"].boolean(), "an idle collection is deleted");
}

// docs_test --read FILE: the text the app gets out of a document, page by page.
int showText(const wstring& file) {
  string bytes, kind = os::utf8(file.substr(file.find_last_of(L'.') + 1));
  if (!os::readFile(file, bytes)) return puts("no such file"), 1;
  const double began = os::nowMs();
  const sandbox::Result r = sandbox::run(kind, bytes, 180000, size_t{256} << 20);
  Json parts;
  Json::parse(r.data, parts);
  for (const Json& p : parts.items()) printf("--- page %d\n%s\n", p[0].integer(), p[1].string().c_str());
  printf("=== %zu parts, %.0f ms %s\n", parts.items().size(), os::nowMs() - began, r.error.c_str());
  return !r.ok;
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  int code = 0;
  if (reader(code)) return code;
  if (argc < 2) return 2;
  if (argc > 2 && argv[1] == wstring(L"--read")) return showText(argv[2]);
  g_runDir = os::utf8(os::fullPath(argv[1]));
  SetErrorMode(SEM_FAILCRITICALERRORS);
  os::removeTree(wide(runDir()));
  Server callsServer, slowServer;
  callsServer.handle = slowServer.handle = servicesHandler;
  g_callsPort = callsServer.serve();
  g_slowPort = slowServer.serve();
  rulesTests();
  textTests();
  docxTests();
  pdfTests();
  callsTests();
  slowTests();
  callsServer.stopNow();
  slowServer.stopNow();
  setPort(L"9940");
  printf("docs: %d passed, %d failed\n", g_ok, g_bad);
  fflush(stdout);
  sandbox::forget();
  return g_bad != 0;
}
