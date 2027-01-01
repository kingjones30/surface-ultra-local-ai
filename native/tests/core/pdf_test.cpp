// The PDF reader: files made here for every part of the format, and files that lie.
// pdf_test FOLDER keeps them all there, so that another reader can be asked for its opinion. pdf_test --read FILE
#include "pdf_maker.h"

#include <cstdio>

#include "os.h"
#include "pdf/pdf.h"
#include "test.h"

using made::File;
using made::flate;
using made::link;
using made::stream;
using std::string;
using std::to_string;
using std::vector;

namespace {

string textOf(const string& bytes) {
  vector<string> pages;
  string error, out;
  if (!pdf::read(bytes, pages, error)) return "! " + error;
  for (size_t k = 0; k < pages.size(); k++) out += (k ? "|" : "") + pages[k];
  return out;
}
constexpr const char* kDamaged = "! The PDF file is damaged.";
constexpr const char* kTooLarge = "! The PDF file is too large to be read.";

void reads(const string& name, const string& bytes, const string& want) {
  string file = name;
  for (char& c : file) c = isalnum(static_cast<unsigned char>(c)) ? c : '-';
  os::writeFile(os::join(test::g_work, os::wide(file + ".pdf")), bytes);
  os::writeFile(os::join(test::g_work, os::wide(file + ".txt")), want);
  test::same(textOf(bytes), want, name);
}
// One page with this drawing.
void draws(const string& name, const string& drawing, const string& want) {
  File f;
  f.page(drawing);
  reads(name, f.classic(), want);
}
string replaced(string text, const string& what, const string& by) {
  const size_t at = text.find(what);
  test::check(at != string::npos, "the test finds " + what);
  return at == string::npos ? text : text.replace(at, what.size(), by);
}

// ---- the file

void files() {
  File f;
  f.page("BT /F 12 Tf 72 700 Td (One page) Tj ET");
  f.page("BT /F 12 Tf 72 700 Td (and another) Tj ET");
  const string plain = f.classic(), want = "One page|and another";
  reads("a table of contents", plain, want);
  reads("packed values and contents", f.packed(), want);
  reads("something before the start", "\r\nHTTP says hello\r\n" + plain, want);
  reads("a wrong start of the contents", replaced(plain, "startxref\n", "startxref\n9"), want);
  reads("no contents at all", plain.substr(0, plain.find("xref\n0")), want);
  reads("contents that point elsewhere", replaced(plain, "%\xE2\xE3\xCF\xD3\n", "%\xE2\xE3\xCF\xD3 and more\n"), want);
  const string packed = f.packed();
  reads("packed values without contents", packed.substr(0, packed.rfind("startxref")), want);
  // Contents in both ways, for old and new programs: the table calls unused what only the stream knows.
  const size_t second = static_cast<size_t>(atoi(packed.c_str() + packed.rfind("startxref\n") + 10));
  string both = packed.substr(0, packed.rfind("startxref")), table = "xref\n0 " + to_string(f.values.size() + 1);
  table += "\n0000000000 65535 f \n";
  for (size_t id = 1; id <= f.values.size(); id++) {
    const size_t at = both.find("\n" + to_string(id) + " 0 obj\n");
    const string n = to_string(at == string::npos ? 0 : at + 1);
    table += string(10 - n.size(), '0') + n + (at == string::npos ? " 00000 f \n" : " 00000 n \n");
  }
  const size_t tableAt = both.size();
  both += table + "trailer\n<</Root 1 0 R/Size 9/XRefStm " + to_string(second) + ">>\nstartxref\n";
  reads("contents in both ways", both + to_string(tableAt) + "\n%%EOF", want);
  const string note = "% eight.\n", moved = replaced(packed, "%PDF-1.7\n", "%PDF-1.7\n" + note);
  reads("packed values that stand elsewhere", moved.substr(0, moved.rfind("startxref")) + "startxref\n"
      + to_string(second + note.size()) + "\n%%EOF", want);
  string roots = plain.substr(0, plain.find("xref\n0"));
  for (int k = 90; k < 99; k++) {
    roots += to_string(k) + " 0 obj<</Type/Catalog/Pages<</Kids[" + (k == 98 ? "5 0 R" : "") + "]>>>>endobj\n";
  }
  reads("the newest root", roots, "One page");
  reads("a list of pages that is no list", replaced(plain, "/Kids[", "/Kids 7 0 R/Old["), kDamaged);
  reads("a page that is missing", replaced(plain, "/Kids[ ", "/Kids[ 99 0 R "), "|" + want);
  reads("no end of the data", replaced(plain, "\nendstream", "\nendstraem"), want);

  // A newer part at the end of the file changes the first page and takes another value away.
  const size_t start = plain.size();
  const string changed = "4 0 obj\n" + stream("BT /F 12 Tf 72 700 Td (Changed) Tj ET") + "\nendobj\n";
  const string n = to_string(start);
  const string place = string(10 - n.size(), '0') + n, older = plain.substr(plain.rfind("startxref\n") + 10);
  reads("a changed file", plain + changed + "xref\n4 1\n" + place + " 00000 n \n6 1\n0000000000 00001 f \n"
      "trailer\n<</Root 1 0 R/Size 9/Prev " + to_string(atoi(older.c_str())) + ">>\nstartxref\n"
      + to_string(start + changed.size()) + "\n%%EOF", "Changed|");

  File away;  // the length stands somewhere else, and is large
  const int length = away.add("70049");
  away.page("BT /F 12 Tf 72 700 Td (Start) Tj ET");
  string& drawing = away.values[length + 1];
  drawing = "<</Length " + link(length) + ">>stream\nBT /F 12 Tf 72 700 Td" + string(70000, ' ') + "(Far away) Tj ET\nendstream";
  reads("a length that is a link", away.classic(), "Far away");
}

void filters() {
  const string drawing = "BT /F 12 Tf 72 700 Td (Packed letters, packed letters) Tj ET";
  const string want = "Packed letters, packed letters";
  const auto packed = [&](const string& name, const string& data, const string& how) {
    File f;
    f.page("");
    f.set(4, stream(data, how));
    reads(name, f.classic(), want);
  };
  string hex = made::hex(drawing).substr(1), runs, ascii85;
  for (size_t k = 0; k < drawing.size(); k += 100) {
    const string part = drawing.substr(k, 100);
    runs += static_cast<char>(part.size() - 1) + part;
  }
  for (size_t k = 0; k < drawing.size(); k += 4) {
    const string part = drawing.substr(k, 4);
    uint32_t value = 0;
    for (size_t b = 0; b < 4; b++) value = value << 8 | (b < part.size() ? static_cast<unsigned char>(part[b]) : 0u);
    string digits;
    for (int d = 0; d < 5; d++, value /= 85) digits.insert(digits.begin(), static_cast<char>('!' + value % 85));
    ascii85 += digits.substr(0, part.size() + 1);
  }
  packed("hex", hex, "/Filter/ASCIIHexDecode");
  packed("base 85", ascii85 + "~>", "/Filter[/ASCII85Decode]");
  packed("runs", runs + "\x80", "/Filter/RunLengthDecode");
  packed("deflate", flate(drawing), "/Filter/FlateDecode");
  packed("deflate that breaks off", flate(drawing).substr(0, flate(drawing).size() - 6), "/Filter/FlateDecode");
  packed("two filters", made::hex(flate(drawing)).substr(1), "/Filter[/ASCIIHexDecode/FlateDecode]/DecodeParms[null null]");
  // LZW as a packer writes it, long enough for codes of every size.
  for (const int early : {1, 0}) {
    string text = "% only to make it long: ", bits;
    for (int k = 0; k < 6000; k++) text += to_string(k * 7919 % 1000) + " ";
    text += "\n" + drawing;
    std::map<string, int> table;
    const auto put = [&](int code) {
      const int next = static_cast<int>(table.size()) + 258 - (table.empty() ? 0 : 1) + early;
      const int width = next >= 2048 ? 12 : next >= 1024 ? 11 : next >= 512 ? 10 : 9;
      for (int b = width; b-- > 0;) bits += (code >> b & 1) ? '1' : '0';
    };
    const auto codeOf = [&](const string& s) { return s.size() == 1 ? static_cast<unsigned char>(s[0]) : table[s]; };
    put(256);
    string now;
    for (const char c : text) {
      if (now.empty() || table.count(now + c)) {
        now += c;
        continue;
      }
      put(codeOf(now));
      const int fresh = static_cast<int>(table.size()) + 258;
      table[now + c] = fresh;
      now = string(1, c);
      if (table.size() == 3800) {
        put(256);
        table.clear();
      }
    }
    put(codeOf(now));
    table["the last one"] = 0;
    put(257);
    string data;
    for (size_t k = 0; k < bits.size(); k += 8) {
      data += static_cast<char>(strtoul((bits.substr(k, 8) + "0000000").substr(0, 8).c_str(), nullptr, 2));
    }
    packed("lzw " + to_string(early), data, "/Filter/LZWDecode/DecodeParms<</EarlyChange " + to_string(early) + ">>");
  }
  // Every way to write a row as the difference to its surroundings, with pixels of two bytes.
  const string padded = (drawing + string(16, ' ')).substr(0, drawing.size() / 16 * 16 + 16);
  string rows, tiff;
  for (size_t row = 0; row * 16 < padded.size(); row++) {
    const char how = static_cast<char>(row % 5);
    rows += how;
    const auto at = [&](size_t r, size_t c) {
      return static_cast<int>(static_cast<unsigned char>(padded[r * 16 + c]));
    };
    for (size_t k = 0; k < 16; k++) {
      const int left = k >= 2 ? at(row, k - 2) : 0, up = row ? at(row - 1, k) : 0;
      const int corner = row && k >= 2 ? at(row - 1, k - 2) : 0;
      const int a = abs(up - corner), b = abs(left - corner), c = abs(left + up - 2 * corner);
      const int best = a <= b && a <= c ? left : b <= c ? up : corner;
      const int guess = how == 0 ? 0 : how == 1 ? left : how == 2 ? up : how == 3 ? (left + up) / 2 : best;
      rows += static_cast<char>(at(row, k) - guess);
      tiff += static_cast<char>(at(row, k) - left);
    }
  }
  packed("rows as in png", flate(rows), "/Filter/FlateDecode/DecodeParms<</Predictor 15/Colors 2/Columns 8>>");
  packed("rows as in tiff", flate(tiff), "/Filter/FlateDecode/DecodeParms<</Predictor 2/Colors 2/Columns 8>>");
}

void protection() {
  const struct {
    const char* name;
    made::Lock how;
  } all[] = {
      {"rc4 40", {1, 2, 5}},
      {"rc4 128", {2, 3, 16}},
      {"rc4 128 of the newer kind", {4, 4, 16, "V2"}},
      {"aes 128", {4, 4, 16, "AESV2"}},
      {"aes 128 with a plain description", {4, 4, 16, "AESV2", false}},
      {"aes 256 of Acrobat 9", {5, 5, 32, "AESV3"}},
      {"aes 256", {5, 6, 32, "AESV3"}},
  };
  for (const auto& [name, how] : all) {
    File f;
    f.page("BT /F 12 Tf 72 700 Td (Not to be changed) Tj ET");
    reads(string("protected with ") + name, made::locked(f, how), "Not to be changed");
    made::Lock secret = how;
    secret.password = "secret";
    test::same(textOf(made::locked(f, secret)), "! This PDF is protected by a password.", string("a password, ") + name);
  }
  File f;
  f.page("BT /F 12 Tf (x) Tj ET");
  test::same(textOf(f.classic("/Encrypt<</Filter/Else/V 1/R 2>>")), "! This PDF is protected in a way that this app can't read.",
      "another kind of protection");
  test::same(textOf(f.classic("/Encrypt<</Filter/Standard/V 1/R 6/P 1e300>>")),
      "! This PDF is protected in a way that this app can't read.", "a version that does not exist");
}

// ---- fonts

void letters() {
  const auto font = [](const string& name, const string& dict, const string& shown, const string& want,
                        const vector<string>& more = {}) {
    File f;
    const int id = f.add("");
    vector<int> ids;
    for (const string& value : more) ids.push_back(f.add(value));
    string body = dict;
    for (size_t k = 0; k < ids.size(); k++) body = replaced(body, "@" + to_string(k), link(ids[k]));
    f.set(id, "<</Type/Font" + body + ">>");
    f.page("BT /X 10 Tf 72 700 Td " + shown + " Tj ET", {}, "/X " + link(id));
    reads(name, f.classic(), want);
  };
  const string helvetica = "/Subtype/Type1/BaseFont/Helvetica";
  font("windows letters", helvetica + "/Encoding/WinAnsiEncoding", "(\\200 \\223\\344\\366\\374\\337\\224 caf\\351 \\205)", "€ “äöüß” café …");
  font("mac letters", helvetica + "/Encoding/MacRomanEncoding", "(\\212\\232\\237\\247 caf\\216 \\245)", "äöüß café •");
  font("standard letters", helvetica, "(it's \\252of\\256ce\\272 \\341\\361)", "it’s “office” Ææ");
  font("named letters", helvetica + "/Encoding<</Differences[65/Aacute/uni20AC/u1F600/f_f_i/a.alt/alpha/afii10017/zero.oldstyle"
       "/parenleftbig/Euro/nonsense/space/CYRSH]>>", "(ABCDEFGHIJKLMz)", "Á€😀ffiaαА0(€ Шz");
  font("greek and signs", "/Subtype/Type1/BaseFont/Symbol", "(abg \\263 \\245 \\267 S)", "αβγ ≥ ∞ • Σ");
  font("names inside the font", "/Subtype/Type1/BaseFont/CMSY10/FirstChar 0/Widths[778 778]/FontDescriptor<</FontFile @0>>",
      "(\\000\\001)", "−·", {stream("%!PS\n/Encoding 256 array\ndup 0 /minus put\ndup 1 /periodcentered put\nreadonly def\n"
                                      "currentfile eexec\xAA\xBB( << [", "/Length1 100")});
  const string map = "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n1 begincodespacerange <00> <FF> endcodespacerange\n"
      "2 beginbfchar <41> <0048> <42> <00660066> endbfchar\n2 beginbfrange <43> <45> <0061> <46> <47> [<D83DDE00> <FB01>]\nendbfrange\n"
      "endcmap end end";
  font("the font's own list", helvetica + "/ToUnicode @0", "(ABCDEFGz)", "Hffabc😀fiz", {stream(map)});
  font("drawn letters", "/Subtype/Type3/FontBBox[0 0 0 0]/FontMatrix[.02 0 0 .02 0 0]/FirstChar 65/LastChar 67/Widths[25 25 25]"
       "/CharProcs<<>>/Encoding<</Differences[65/a65/a66/a67]>>", "[(AB) -300 (C) -20 (A)]TJ (B)", "AB CAB");

  const string wide = "/Subtype/Type0/BaseFont/Wide/DescendantFonts[<</Type/Font/Subtype/CIDFontType2/BaseFont/Wide/DW 500"
      "/W[3[250] 10 20 600]/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>";
  const string twoBytes = "begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 3 beginbfrange <0003> <0003> <0020> "
      "<000A> <0014> <0430> <00FE> <0101> <7AF9> endbfrange endcmap";
  font("codes of two bytes", wide + ">>]/Encoding/Identity-H/ToUnicode @0", "[<000A000B0003000C> -400 <000D> 5 <00FF>]TJ ()",
      "аб в г竺", {stream(twoBytes)});
  font("codes of one to four bytes", wide + ">>]/Encoding @1/ToUnicode @0",
      "<41 8142 E3818241 F0908D88>", "A鐵あA𐍈",
      {stream("begincmap 4 beginbfchar <41> <0041> <8142> <9435> <E38182> <3042> <F0908D88> <D800DF48> endbfchar endcmap"),
          stream("begincmap 4 begincodespacerange <00> <7F> <8140> <9FFC> <E08080> <EFBFBF> <F0808080> <F7BFBFBF> endcodespacerange "
                 "1 begincidrange <41> <42> 10 endcidrange 1 begincidchar <8142> 3 endcidchar endcmap", "/Type/CMap/CMapName/Own")});
  font("codes that are text", wide + ">>]/Encoding/UniJIS-UTF16-H", "<65E5672C D83DDE00>", "日本😀");
  font("japanese codes", wide + ">>]/Encoding/90ms-RKSJ-H", "<93FA967B 41>", "日本A");
  font("chinese codes", wide + ">>]/Encoding/GBK-EUC-H", "<D6D0CEC4>", "中文");

  string arial;  // numbers of drawings, and only the font program knows their letters
  os::readFile(L"C:\\Windows\\Fonts\\arial.ttf", arial);
  const HDC screen = CreateCompatibleDC(nullptr);
  const HFONT made = CreateFontW(20, 0, 0, 0, 400, 0, 0, 0, 0, 0, 0, 0, 0, L"Arial");
  SelectObject(screen, made);
  WORD drawings[6] = {};
  GetGlyphIndicesW(screen, L"Größe", 5, drawings, 0);
  DeleteDC(screen);
  DeleteObject(made);
  string shown = "<", turned = "<", list(12, '\0');
  for (int k = 0; k < 5; k++) {
    shown += made::hex(made::bigEndian(drawings[k], 2)).substr(1, 4);
    turned += made::hex(made::bigEndian(static_cast<uint64_t>(k) + 1, 2)).substr(1, 4);
    list.replace(static_cast<size_t>(k) * 2 + 2, 2, made::bigEndian(drawings[k], 2));
  }
  font("letters from the font program", wide + "/FontDescriptor<</FontFile2 @0>>/CIDToGIDMap/Identity>>]/Encoding/Identity-H",
      shown + ">", "Größe", {stream(flate(arial), "/Filter/FlateDecode")});
  font("letters from the font program, renumbered", wide + "/FontDescriptor<</FontFile2 @0>>/CIDToGIDMap @1>>]/Encoding/Identity-H",
      turned + ">", "Größe", {stream(flate(arial), "/Filter/FlateDecode"), stream(list)});
}

// ---- words, lines, paragraphs

void lines() {
  const string at = "BT /F 10 Tf 72 700 Td ";
  draws("letters moved together", at + "[(W) 80 (A) 70 (V) -60 (E) -90 (S)]TJ ET", "WAVES");
  draws("spaces as gaps", at + "[(tight) -210 (but) -333 (words)]TJ ET", "tight but words");
  draws("words with places of their own", at + "(one) Tj 20 0 Td (two) Tj 1 0 0 1 112 700 Tm (three) Tj ET", "one two three");
  draws("gaps after gaps", at + "(end ) Tj [-300 (next) -400 ( last)]TJ ET", "end next last");
  draws("letters set apart", at + "[(L) -300 (E) -300 (T) -300 (T) -300 (E) -300 (R) -300 (S) -700 (A) -300 (P) -300 (A) -300 (R) -300 (T)]TJ ET",
      "LETTERS APART");
  draws("letters set apart by the font's setting", at + "3 Tc (SPACED) Tj [-400 (OUT)]TJ ET", "SPACED OUT");
  draws("numbers in columns", at + "(1) Tj 12 0 Td (2) Tj 12 0 Td (3) Tj 12 0 Td (4) Tj 12 0 Td (5) Tj 12 0 Td (6) Tj 12 0 Td (7) Tj "
      "12 0 Td (8) Tj ET", "1 2 3 4 5 6 7 8");
  draws("stretched letters", at + "50 Tz (narrow) Tj [-150 (one) -400 (word)]TJ ET", "narrowone word");
  draws("a raised number", at + "(word) Tj /F 6 Tf 4 Ts (12) Tj /F 10 Tf 0 Ts ( goes on) Tj ET", "word12 goes on");
  draws("lines", at + "12 TL (first) Tj T* (second) Tj (third) ' 0 0 (fourth) \" 0 -12 TD (fifth) Tj T* (sixth) Tj ET",
      "first\nsecond\nthird\nfourth\nfifth\nsixth");
  draws("a divided word", at + "12 TL (this is impor-) Tj (tant, state-of-) ' (the-art, Baden-) ' (Baden, 10-) ' (fold) ' ET",
      "this is important, state-of-the-art, Baden-\nBaden, 10-\nfold");
  draws("paragraphs by distance", at + "12 TL (A) Tj (B) ' (C) ' 0 -24 Td (D) Tj (E) ' ET", "A\nB\nC\n\nD\nE");
  draws("paragraphs by inset", at + "12 TL (One line) Tj (two line) ' 15 -12 Td (Three) Tj -15 -12 Td (four) Tj (five) ' ET",
      "One line\ntwo line\n\nThree\nfour\nfive");
  draws("columns", "BT /F 10 Tf 12 TL 72 700 Td (Left goes) Tj (down here) ' (and ends) ' ET "
      "BT /F 10 Tf 12 TL 300 700 Td (up there.) Tj (Right ends.) ' ET", "Left goes\ndown here\nand ends\nup there.\nRight ends.");
  draws("a turned page", "q 0 1 -1 0 500 0 cm BT /F 10 Tf 12 TL 72 100 Td (Turned) Tj [-400 (text)]TJ (goes on) ' ET Q", "Turned text\ngoes on");
  draws("upside down twice", "q 1 0 0 -1 0 792 cm BT /F 10 Tf 1 0 0 -1 72 92 Tm (Up) Tj 1 0 0 -1 72 104 Tm (down) Tj ET Q", "Up\ndown");
  draws("a size in the matrix", "BT /F 1 Tf 10 0 0 10 72 700 Tm (One) Tj [-300 (size)]TJ 0 -1.2 Td (next) Tj ET", "One size\nnext");
  draws("two directions", at + "(across) Tj 0 1 -1 0 20 300 Tm (margin) Tj ET", "across\n\nmargin");
  draws("an accent over a letter", "BT /F 10 Tf 72 700 Td [(M) 0 (\\250) 445 (u) -100 (ller caf) (\\264) 445 (e)]TJ ET", "Müller café");
  File unknown;  // the font has a list of its letters, but not all are on it
  const int some = unknown.add(stream("begincmap 1 beginbfrange <41> <5A> <0061> endbfrange 1 beginbfchar <30> <E000> <31> <0308> endbfchar endcmap"));
  const int half = unknown.add("<</Type/Font/Subtype/Type1/BaseFont/X/FirstChar 48/Widths[500 0]/FontDescriptor<</MissingWidth 500>>/ToUnicode "
      + link(some) + "/Encoding<</Differences[48/one1/two2]>>>>");
  unknown.page("BT /X 10 Tf 72 700 Td [(EF0ICIENT) -300 (N) (A1IVE)]TJ ET", {}, "/X " + link(half));
  reads("a letter that nobody knows", unknown.classic(), "eficient näive");
  draws("a picture between the letters", at + "(before) Tj ET BI /W 4/H 4/BPC 8/CS/G ID \x01\x02 EI\xFF\x03(Q \nEI Q BT /F 10 Tf 72 688 Td (behind) Tj ET",
      "before\nbehind");
  draws("letters that are said otherwise", at + "/Span<</ActualText(proper)>>BDC (pr0p3r) Tj EMC [-300 (words)]TJ ET", "proper words");
  draws("a hyphen that only ends the line", at + "(vis) Tj /Span<</ActualText<FEFF00AD>>>BDC (-) Tj EMC 0 -12 Td (ible) Tj /P BMC EMC EMC EMC ET",
      "visible");
  draws("steps that make no sense", "Q Q EMC ET 5 Tj [ (a) TJ /No Do /No gs /No 9 Tf (lost) Tj " + at + "(kept) Tj ET 1 0 cm", "kept");

  const auto right = [](const string& name, const string& codes, const string& want) {
    File f;
    const int map = f.add(stream("begincmap 1 begincodespacerange <00> <FF> endcodespacerange 3 beginbfrange <20> <7E> <0020> "
        "<80> <9A> <05D0> <A0> <CA> <0621> endbfrange endcmap"));
    string widths;
    for (int k = 0; k < 256; k++) widths += "500 ";
    const int font = f.add("<</Type/Font/Subtype/Type1/BaseFont/Right/FirstChar 0/Widths[" + widths + "]/ToUnicode " + link(map) + ">>");
    f.page("BT /X 10 Tf 200 700 Td " + codes + " ET", {}, "/X " + link(font));
    reads(name, f.classic(), want);
  };
  // "shalom 42 olam" the way it stands on paper, from left to right.
  right("hebrew as it stands on the page", "<8D 85 8B 89 20 34 32 20 8D 85 8C 99> Tj", "שלום 42 יכום");
  right("hebrew, every letter with its place", "<99> Tj -5 0 Td <8C> Tj -5 0 Td <85> Tj -5 0 Td <8D> Tj", "שלום");
  right("hebrew as it is read, with a number and more", "<99> Tj -5 0 Td <8C> Tj -5 0 Td <85> Tj -5 0 Td <8D> Tj -10 0 Td (2) Tj "
      "25 0 Td (.) Tj 10 0 Td (abc) Tj", "שלום 2 . abc");
  right("hebrew inside other text", "(see ) Tj <8D 85 8C 99> Tj ( here) Tj", "see שלום here");

  File tall;
  const int map = tall.add(stream("begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0001> <0010> <7530> endbfrange endcmap"));
  const int font = tall.add("<</Type/Font/Subtype/Type0/BaseFont/Tall/Encoding/Identity-V/ToUnicode " + link(map)
      + "/DescendantFonts[<</Type/Font/Subtype/CIDFontType0/BaseFont/Tall/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>>>]>>");
  tall.page("BT /X 10 Tf 500 700 Td <000100020003> Tj -15 0 Td <00040005> Tj ET", {}, "/X " + link(font));
  reads("lines from top to bottom", tall.classic(), "田由甲\n申甴");
}

void drawings() {
  File f;
  const int inner = f.add(stream("BT /F 5 Tf 0 0 Td (inner) Tj ET Q Q Q", "/Type/XObject/Subtype/Form/BBox[0 0 9 9]/Matrix[2 0 0 2 0 0]"));
  const int outer = f.add(stream("/I Do BT /F 10 Tf 0 -12 Td (outer) Tj ET", "/Type/XObject/Subtype/Form/BBox[0 0 9 9]/Resources<</XObject<</I "
      + link(inner) + ">>/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>>>"));
  f.resources = "/XObject<</O " + link(outer) + ">>";
  f.page("q 1 0 0 1 72 700 cm /O Do Q BT /F 10 Tf 72 676 Td (page) Tj ET");
  reads("drawings in drawings", f.classic(), "inner\nouter\npage");

  File form;
  const int font = form.add("<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>");
  const string own = "/Type/XObject/Subtype/Form/BBox[0 0 90 20]/Resources<</Font<</F " + link(font) + ">>>>";
  const int value = form.add(stream("/Tx BMC BT /F 10 Tf 2 5 Td (King) Tj ET EMC", own));
  const int on = form.add(stream("BT /F 10 Tf (yes) Tj ET", own)), off = form.add(stream("BT /F 10 Tf (no) Tj ET", own));
  const auto note = [&](const string& rect, const string& more) {
    return link(form.add("<</Type/Annot/Subtype/Widget/Rect[" + rect + "]" + more + ">>")) + " ";
  };
  const string notes = note("110 695 200 715", "/AP<</N " + link(value) + ">>")
      + note("72 660 90 680", "/AS/On/AP<</N<</On " + link(on) + "/Off " + link(off) + ">>>>")
      + note("72 640 90 650", "/F 2/AP<</N " + link(off) + ">>");
  form.page("BT /F 10 Tf 72 700 Td (Name:) Tj ET", "/Annots[" + notes + "]");
  reads("what is written into a form", form.classic(), "Name: King\n\nyes");
}

// ---- files that lie

void hostile() {
  const auto ends = [](const string& name, const string& bytes, const string& want) {
    const ULONGLONG start = GetTickCount64();
    const string got = textOf(bytes);
    const ULONGLONG ms = GetTickCount64() - start;
    test::check(got == want, name + ": " + got.substr(0, 100));
    test::check(ms < 20'000, name + " took " + to_string(ms) + " ms");
    if (ms > 1000) printf("     %s: %llu ms\n", name.c_str(), ms);
  };
  for (const char* junk : {"", "%PDF-", "%PDF-1.7", "no pdf", "%PDF-1.7\nstartxref\n0\n", "%PDF-1.7 xref trailer<</Root 1 0 R>>startxref 9"}) {
    ends(junk, junk, kDamaged);
  }
  const string at = "BT /F 10 Tf 72 700 Td (kept) Tj ET ";
  File f;
  f.page(at + string(100'000, '['));
  ends("open brackets", f.classic(), "kept");
  File dicts;
  dicts.page(at + [] { string s; for (int k = 0; k < 100'000; k++) s += "<</A "; return s; }());
  ends("open entries", dicts.classic(), "kept");

  File loop;
  loop.page(at);
  loop.kids += " 2 0 R " + link(loop.add("<</Kids[2 0 R 2 0 R]>>"));
  ends("pages that hold themselves", loop.classic(), "kept");

  File twice;  // 2 to the power of 60 drawings
  int id = twice.add(stream("BT ET", "/Subtype/Form"));
  for (int k = 0; k < 60; k++) id = twice.add(stream("/A Do /A Do", "/Subtype/Form/Resources<</XObject<</A " + link(id) + ">>>>"));
  twice.resources = "/XObject<</A " + link(id) + "/Me " + link(static_cast<int>(twice.values.size()) + 2) + ">>";
  twice.page(at + "/A Do /Me Do");
  ends("drawings without end", twice.classic(), "kept");
  File wide;
  string calls;
  for (int k = 0; k < 40; k++) calls += "/A Do ";
  id = wide.add(stream("BT ET", "/Subtype/Form"));
  for (int k = 0; k < 11; k++) id = wide.add(stream(calls, "/Subtype/Form/Resources<</XObject<</A " + link(id) + ">>>>"));
  wide.resources = "/XObject<</A " + link(id) + ">>";
  wide.page(at + "/A Do");
  ends("forty drawings in each of forty", wide.classic(), kTooLarge);

  File self;
  self.page(at);
  self.set(4, "<</Length 4 0 R>>stream\n" + at + "\nendstream");
  ends("a length that is itself", self.classic(), "kept");
  File chain;  // every length leads to the next
  chain.page(at);
  const int first = static_cast<int>(chain.values.size()) + 1;
  for (int k = 0; k < 50'000; k++) chain.add("<</Length " + link(first + k + 1) + ">>stream\nx\nendstream");
  chain.set(4, "<</Length " + link(first) + ">>stream\n" + at + "\nendstream");
  ends("a long chain of lengths", chain.classic(), "kept");

  File large;  // half a gigabyte of blanks
  large.page("");
  string runs;
  for (int k = 0; k < 4'500'000; k++) runs += "\x81 ";
  large.set(4, stream(runs, "/Filter/RunLengthDecode"));
  ends("a small file that is huge inside", large.classic(), kTooLarge);

  string bits = "110" "01010000", squeezed = "\x78\x01";  // a blank, and again and again the 258 letters before it
  for (int k = 0; k < 1'600'000; k++) bits += "11000101" "00000";
  for (size_t k = 0; k + 8 <= bits.size(); k += 8) {
    int byte = 0;
    for (int b = 0; b < 8; b++) byte |= (bits[k + b] - '0') << b;
    squeezed += static_cast<char>(byte);
  }
  File blank;
  blank.page("");
  blank.set(4, stream(squeezed, "/Filter/FlateDecode"));
  ends("the same with deflate", blank.classic(), kTooLarge);

  string open = "%PDF-1.7\n", blanks = open;
  for (int k = 1; k < 200'000; k++) open += to_string(k) + " 0 obj<<>>stream endobj\n";
  ends("data without an end, each a value of its own", open, kTooLarge);
  constexpr int kMany = 100'000;  // every length leads to the same ten million blanks
  for (int k = 1; k <= kMany; k++) {
    char one[64];
    const int size = snprintf(one, sizeof(one), "%06d 0 obj<</Length %08d>>stream\nendstream\n", k, (kMany - k) * 49 + 10);
    if (size != 49) test::check(false, "every value has the same size: " + to_string(size));
    blanks += one;
  }
  ends("blanks that are looked at again and again", blanks + string(10'000'000, ' '), kDamaged);

  File book;  // one letter stands for a long text, and so does a marked place; both are used very often
  const string much = made::hex(string(500'000, 'A')).substr(1);
  const int says = book.add(stream("begincmap 1 beginbfchar <41> <" + much + " endbfchar endcmap"));
  const int letter = book.add("<</Type/Font/Subtype/Type1/BaseFont/Helvetica/ToUnicode " + link(says) + ">>");
  book.resources = "/Properties<</P " + link(book.add("<</ActualText<" + much + ">>")) + ">>";
  string often = "BT /X 10 Tf ";
  for (int k = 0; k < 100'000; k++) often += "/Span/P BDC (A) Tj EMC ";
  book.page(often, {}, "/X " + link(letter));
  ends("a book in every letter", book.classic(), kTooLarge);

  File marks;  // two million accents on one letter
  const int accent = marks.add(stream("begincmap 1 beginbfchar <41> <0041> <42> <0316> endbfchar endcmap"));
  const int marked = marks.add("<</Type/Font/Subtype/Type1/BaseFont/Helvetica/ToUnicode " + link(accent) + ">>");
  marks.page("BT /X 10 Tf (A" + string(2'000'000, 'B') + ") Tj ET", {}, "/X " + link(marked));
  string accents = "A";
  for (int k = 0; k < 2'000'000; k++) accents += "\xCC\x96";
  ends("two million accents", marks.classic(), accents);

  string comments = "%PDF-1.7\n";
  for (int k = 1; k < 500'000; k++) comments += to_string(k) + " 0 obj%";
  ends("comments inside each other", comments, kTooLarge);

  string lies = "%PDF-1.7\n1 0 obj\n" + stream(string(24, '\xFF'), "/Type/XRef/W[8 8 8]/Size 99999999/Index[0 99999999]/Root 1 0 R/Prev 9")
      + "\nendobj\nstartxref\n9\n";
  ends("contents that lie", lies, kDamaged);
  string prev = "%PDF-1.7\n";
  for (int k = 0; k < 20'000; k++) prev += "xref\n0 0\ntrailer<</Prev " + to_string(prev.size() + 100) + ">>\n";
  ends("contents without end", prev + "startxref\n9\n", kDamaged);
  string many = "%PDF-1.7\n";
  for (int k = 0; k < 200'000; k++) many += to_string(k) + " 0 obj(";
  ends("values that never end", many, kTooLarge);
  string streams = "%PDF-1.7\n";
  for (int k = 1; k < 100'000; k++) streams += to_string(k) + " 0 obj<</Type/ObjStm/N 9/First 0>>stream ";
  ends("data that never ends", streams, kTooLarge);

  File big;
  const int map = big.add(stream([] {
    string s;
    for (int k = 0; k < 20'000; k++) s += "1 beginbfrange <0000> <FFFF> <0000> endbfrange ";
    return s;
  }()));
  const int font = big.add("<</Type/Font/Subtype/Type1/BaseFont/X/ToUnicode " + link(map) + ">>");
  big.page("BT /X 10 Tf (x) Tj ET", {}, "/X " + link(font));
  ends("a list of letters without end", big.classic(), kTooLarge);

  // A real file with everything in it, cut off and damaged everywhere: any answer is fine, a crash is not.
  File whole;
  whole.resources = "/XObject<</O " + link(whole.add(stream("BT /F 9 Tf (form) Tj ET", "/Subtype/Form"))) + ">>";
  whole.page("BT /F 10 Tf 72 700 Td [(some) -300 (text)]TJ ET /O Do");
  whole.page("BT /F 10 Tf 72 700 Td (more of it) Tj ET");
  for (const string& bytes : {whole.classic(), whole.packed(), made::locked(whole, {4, 4, 16, "AESV2"})}) {
    test::check(textOf(bytes).find("more of it") != string::npos, "the whole file is read");
    for (size_t size = 0; size < bytes.size(); size += 3) textOf(bytes.substr(0, size));
    unsigned dice = 1;
    for (int k = 0; k < 4000; k++) {
      string broken = bytes;
      for (int n = 0; n < 3; n++) {
        dice = dice * 1103515245 + 12345;
        broken[(dice >> 8) % broken.size()] = static_cast<char>(dice >> 16);
      }
      textOf(broken);
    }
  }
  test::check(true, "broken everywhere");
}

int print(const std::wstring& path) {
  string bytes, error;
  if (!os::readFile(path, bytes)) return puts("cannot read"), 1;
  const ULONGLONG start = GetTickCount64();
  vector<string> pages;
  if (!pdf::read(bytes, pages, error)) return printf("FAIL %s\n", error.c_str()), 1;
  const ULONGLONG ms = GetTickCount64() - start;
  int n = 0;
  for (const string& page : pages) printf("--- page %d\n%s\n", ++n, page.c_str());
  printf("=== %d pages, %llu ms\n", n, ms);
  return 0;
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  if (argc == 3 && std::wstring(argv[1]) == L"--read") return print(argv[2]);
  if (argc < 2) return puts("pdf_test FOLDER [part]"), 2;
  test::g_work = os::fullPath(argv[1]);
  os::makeFolders(test::g_work);
  const std::pair<const wchar_t*, void (*)()> parts[] = {{L"files", files}, {L"filters", filters}, {L"protection", protection},
      {L"letters", letters}, {L"lines", lines}, {L"drawings", drawings}, {L"hostile", hostile}};
  for (const auto& [name, run] : parts) {
    if (argc < 3 || std::wstring(argv[2]) == name) run();
  }
  printf("pdf: %d passed, %d failed\n", test::good, test::bad);
  return test::bad != 0 || !test::good;  // a part nobody knows is no pass
}
