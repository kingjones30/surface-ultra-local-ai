// Which letter a glyph name or a code of the usual encodings stands for, and how wide the letters of the fonts are that
// every PDF reader has to know without being told.
#include "names.h"

#include <algorithm>
#include <iterator>

namespace pdf {

namespace {

struct Named {
  std::string_view name;
  char16_t letter;
};
constexpr Named kNames[] = {  // sorted, for the search
    {"AE", 0xC6}, {"Aacute", 0xC1}, {"Abreve", 0x102}, {"Acaron", 0x1CD}, {"Acircumflex", 0xC2},
    {"Adieresis", 0xC4}, {"Adotaccent", 0x226}, {"Adotbelow", 0x1EA0}, {"Agrave", 0xC0}, {"Alpha", 0x391},
    {"Alphatonos", 0x386}, {"Amacron", 0x100}, {"Aogonek", 0x104}, {"Aring", 0xC5}, {"Aringacute", 0x1FA},
    {"Atilde", 0xC3}, {"Bdotaccent", 0x1E02}, {"Bdotbelow", 0x1E04}, {"Beta", 0x392}, {"CYRA", 0x410},
    {"CYRB", 0x411}, {"CYRC", 0x426}, {"CYRCH", 0x427}, {"CYRD", 0x414}, {"CYRE", 0x415}, {"CYREREV", 0x42D},
    {"CYRERY", 0x42B}, {"CYRF", 0x424}, {"CYRG", 0x413}, {"CYRH", 0x425}, {"CYRHRDSN", 0x42A}, {"CYRI", 0x418},
    {"CYRISHRT", 0x419}, {"CYRK", 0x41A}, {"CYRL", 0x41B}, {"CYRM", 0x41C}, {"CYRN", 0x41D}, {"CYRO", 0x41E},
    {"CYRP", 0x41F}, {"CYRR", 0x420}, {"CYRS", 0x421}, {"CYRSFTSN", 0x42C}, {"CYRSH", 0x428}, {"CYRSHCH", 0x429},
    {"CYRT", 0x422}, {"CYRU", 0x423}, {"CYRV", 0x412}, {"CYRYA", 0x42F}, {"CYRYO", 0x401}, {"CYRYU", 0x42E},
    {"CYRZ", 0x417}, {"CYRZH", 0x416}, {"Cacute", 0x106}, {"Ccaron", 0x10C}, {"Ccedilla", 0xC7},
    {"Ccircumflex", 0x108}, {"Ccommaaccent", 0xC7}, {"Cdotaccent", 0x10A}, {"Chi", 0x3A7}, {"Dcaron", 0x10E},
    {"Dcedilla", 0x1E10}, {"Dcommaaccent", 0x1E10}, {"Dcroat", 0x110}, {"Ddotaccent", 0x1E0A},
    {"Ddotbelow", 0x1E0C}, {"Delta", 0x394}, {"Dslash", 0x110}, {"Eacute", 0xC9}, {"Ebreve", 0x114},
    {"Ecaron", 0x11A}, {"Ecedilla", 0x228}, {"Ecircumflex", 0xCA}, {"Ecommaaccent", 0x228}, {"Edieresis", 0xCB},
    {"Edotaccent", 0x116}, {"Edotbelow", 0x1EB8}, {"Egrave", 0xC8}, {"Emacron", 0x112}, {"Eng", 0x14A},
    {"Eogonek", 0x118}, {"Epsilon", 0x395}, {"Epsilontonos", 0x388}, {"Eta", 0x397}, {"Etatonos", 0x389},
    {"Eth", 0xD0}, {"Etilde", 0x1EBC}, {"Euro", 0x20AC}, {"Fdotaccent", 0x1E1E}, {"Gacute", 0x1F4},
    {"Gamma", 0x393}, {"Gbreve", 0x11E}, {"Gcaron", 0x1E6}, {"Gcedilla", 0x122}, {"Gcircumflex", 0x11C},
    {"Gcommaaccent", 0x122}, {"Gdotaccent", 0x120}, {"Germandbls", 0x1E9E}, {"Gmacron", 0x1E20}, {"H18533", 0x25CF},
    {"H18543", 0x25AA}, {"H18551", 0x25AB}, {"H22073", 0x25A1}, {"Hbar", 0x126}, {"Hcaron", 0x21E},
    {"Hcedilla", 0x1E28}, {"Hcircumflex", 0x124}, {"Hcommaaccent", 0x1E28}, {"Hdieresis", 0x1E26},
    {"Hdotaccent", 0x1E22}, {"Hdotbelow", 0x1E24}, {"IJ", 0x132}, {"Iacute", 0xCD}, {"Ibreve", 0x12C},
    {"Icaron", 0x1CF}, {"Icircumflex", 0xCE}, {"Idieresis", 0xCF}, {"Idot", 0x130}, {"Idotaccent", 0x130},
    {"Idotbelow", 0x1ECA}, {"Ifractur", 0x2111}, {"Ifraktur", 0x2111}, {"Igrave", 0xCC}, {"Imacron", 0x12A},
    {"Iogonek", 0x12E}, {"Iota", 0x399}, {"Iotadieresis", 0x3AA}, {"Iotatonos", 0x38A}, {"Itilde", 0x128},
    {"Jcircumflex", 0x134}, {"Kacute", 0x1E30}, {"Kappa", 0x39A}, {"Kcaron", 0x1E8}, {"Kcedilla", 0x136},
    {"Kcommaaccent", 0x136}, {"Kdotbelow", 0x1E32}, {"Lacute", 0x139}, {"Lambda", 0x39B}, {"Lcaron", 0x13D},
    {"Lcedilla", 0x13B}, {"Lcommaaccent", 0x13B}, {"Ldot", 0x13F}, {"Ldotbelow", 0x1E36}, {"Lslash", 0x141},
    {"Macute", 0x1E3E}, {"Mdotaccent", 0x1E40}, {"Mdotbelow", 0x1E42}, {"Mu", 0x39C}, {"Nacute", 0x143},
    {"Ncaron", 0x147}, {"Ncedilla", 0x145}, {"Ncommaaccent", 0x145}, {"Ndotaccent", 0x1E44}, {"Ndotbelow", 0x1E46},
    {"Ngrave", 0x1F8}, {"Ntilde", 0xD1}, {"Nu", 0x39D}, {"OE", 0x152}, {"Oacute", 0xD3}, {"Obreve", 0x14E},
    {"Ocaron", 0x1D1}, {"Ocircumflex", 0xD4}, {"Odieresis", 0xD6}, {"Odotaccent", 0x22E}, {"Odotbelow", 0x1ECC},
    {"Ograve", 0xD2}, {"Ohungarumlaut", 0x150}, {"Omacron", 0x14C}, {"Omega", 0x3A9}, {"Omegatonos", 0x38F},
    {"Omicron", 0x39F}, {"Omicrontonos", 0x38C}, {"Oogonek", 0x1EA}, {"Oslash", 0xD8}, {"Otilde", 0xD5},
    {"Pacute", 0x1E54}, {"Pdotaccent", 0x1E56}, {"Phi", 0x3A6}, {"Pi", 0x3A0}, {"Psi", 0x3A8}, {"Racute", 0x154},
    {"Rcaron", 0x158}, {"Rcedilla", 0x156}, {"Rcommaaccent", 0x156}, {"Rdotaccent", 0x1E58}, {"Rdotbelow", 0x1E5A},
    {"Rfractur", 0x211C}, {"Rfraktur", 0x211C}, {"Rho", 0x3A1}, {"Rx", 0x211E}, {"Sacute", 0x15A},
    {"Scaron", 0x160}, {"Scedilla", 0x15E}, {"Scircumflex", 0x15C}, {"Scommaaccent", 0x218}, {"Sdotaccent", 0x1E60},
    {"Sdotbelow", 0x1E62}, {"Sigma", 0x3A3}, {"Tau", 0x3A4}, {"Tbar", 0x166}, {"Tcaron", 0x164},
    {"Tcedilla", 0x162}, {"Tcommaaccent", 0x21A}, {"Tdotaccent", 0x1E6A}, {"Tdotbelow", 0x1E6C}, {"Theta", 0x398},
    {"Thorn", 0xDE}, {"Uacute", 0xDA}, {"Ubreve", 0x16C}, {"Ucaron", 0x1D3}, {"Ucircumflex", 0xDB},
    {"Udieresis", 0xDC}, {"Udotbelow", 0x1EE4}, {"Ugrave", 0xD9}, {"Uhungarumlaut", 0x170}, {"Umacron", 0x16A},
    {"Uogonek", 0x172}, {"Upsilon", 0x3A5}, {"Upsilon1", 0x3D2}, {"Upsilondieresis", 0x3AB},
    {"Upsilontonos", 0x38E}, {"Uring", 0x16E}, {"Utilde", 0x168}, {"Vdotbelow", 0x1E7E}, {"Vtilde", 0x1E7C},
    {"Wacute", 0x1E82}, {"Wcircumflex", 0x174}, {"Wdieresis", 0x1E84}, {"Wdotaccent", 0x1E86},
    {"Wdotbelow", 0x1E88}, {"Wgrave", 0x1E80}, {"Xdieresis", 0x1E8C}, {"Xdotaccent", 0x1E8A}, {"Xi", 0x39E},
    {"Yacute", 0xDD}, {"Ycircumflex", 0x176}, {"Ydieresis", 0x178}, {"Ydotaccent", 0x1E8E}, {"Ydotbelow", 0x1EF4},
    {"Ygrave", 0x1EF2}, {"Ymacron", 0x232}, {"Ytilde", 0x1EF8}, {"Zacute", 0x179}, {"Zcaron", 0x17D},
    {"Zcircumflex", 0x1E90}, {"Zdotaccent", 0x17B}, {"Zdotbelow", 0x1E92}, {"Zeta", 0x396}, {"aacute", 0xE1},
    {"abreve", 0x103}, {"acaron", 0x1CE}, {"acircumflex", 0xE2}, {"acute", 0xB4}, {"adieresis", 0xE4},
    {"adotaccent", 0x227}, {"adotbelow", 0x1EA1}, {"ae", 0xE6}, {"afii00208", 0x2015}, {"afii10017", 0x410},
    {"afii10018", 0x411}, {"afii10019", 0x412}, {"afii10020", 0x413}, {"afii10021", 0x414}, {"afii10022", 0x415},
    {"afii10023", 0x401}, {"afii10024", 0x416}, {"afii10025", 0x417}, {"afii10026", 0x418}, {"afii10027", 0x419},
    {"afii10028", 0x41A}, {"afii10029", 0x41B}, {"afii10030", 0x41C}, {"afii10031", 0x41D}, {"afii10032", 0x41E},
    {"afii10033", 0x41F}, {"afii10034", 0x420}, {"afii10035", 0x421}, {"afii10036", 0x422}, {"afii10037", 0x423},
    {"afii10038", 0x424}, {"afii10039", 0x425}, {"afii10040", 0x426}, {"afii10041", 0x427}, {"afii10042", 0x428},
    {"afii10043", 0x429}, {"afii10044", 0x42A}, {"afii10045", 0x42B}, {"afii10046", 0x42C}, {"afii10047", 0x42D},
    {"afii10048", 0x42E}, {"afii10049", 0x42F}, {"afii10050", 0x490}, {"afii10051", 0x402}, {"afii10052", 0x403},
    {"afii10053", 0x404}, {"afii10054", 0x405}, {"afii10055", 0x406}, {"afii10056", 0x407}, {"afii10057", 0x408},
    {"afii10058", 0x409}, {"afii10059", 0x40A}, {"afii10060", 0x40B}, {"afii10061", 0x40C}, {"afii10062", 0x40E},
    {"afii10065", 0x430}, {"afii10066", 0x431}, {"afii10067", 0x432}, {"afii10068", 0x433}, {"afii10069", 0x434},
    {"afii10070", 0x435}, {"afii10071", 0x451}, {"afii10072", 0x436}, {"afii10073", 0x437}, {"afii10074", 0x438},
    {"afii10075", 0x439}, {"afii10076", 0x43A}, {"afii10077", 0x43B}, {"afii10078", 0x43C}, {"afii10079", 0x43D},
    {"afii10080", 0x43E}, {"afii10081", 0x43F}, {"afii10082", 0x440}, {"afii10083", 0x441}, {"afii10084", 0x442},
    {"afii10085", 0x443}, {"afii10086", 0x444}, {"afii10087", 0x445}, {"afii10088", 0x446}, {"afii10089", 0x447},
    {"afii10090", 0x448}, {"afii10091", 0x449}, {"afii10092", 0x44A}, {"afii10093", 0x44B}, {"afii10094", 0x44C},
    {"afii10095", 0x44D}, {"afii10096", 0x44E}, {"afii10097", 0x44F}, {"afii10098", 0x491}, {"afii10099", 0x452},
    {"afii10100", 0x453}, {"afii10101", 0x454}, {"afii10102", 0x455}, {"afii10103", 0x456}, {"afii10104", 0x457},
    {"afii10105", 0x458}, {"afii10106", 0x459}, {"afii10107", 0x45A}, {"afii10108", 0x45B}, {"afii10109", 0x45C},
    {"afii10110", 0x45E}, {"afii10145", 0x40F}, {"afii10193", 0x45F}, {"afii61352", 0x2116}, {"agrave", 0xE0},
    {"aleph", 0x2135}, {"alpha", 0x3B1}, {"alphatonos", 0x3AC}, {"amacron", 0x101}, {"ampersand", 0x26},
    {"angbracketleft", 0x27E8}, {"angbracketright", 0x27E9}, {"angle", 0x2220}, {"angleleft", 0x27E8},
    {"angleright", 0x27E9}, {"anoteleia", 0x387}, {"aogonek", 0x105}, {"approxequal", 0x2248}, {"aring", 0xE5},
    {"aringacute", 0x1FB}, {"arrowboth", 0x2194}, {"arrowbothv", 0x2195}, {"arrowdblboth", 0x21D4},
    {"arrowdblbothv", 0x21D5}, {"arrowdbldown", 0x21D3}, {"arrowdblleft", 0x21D0}, {"arrowdblright", 0x21D2},
    {"arrowdblup", 0x21D1}, {"arrowdown", 0x2193}, {"arrowhookleft", 0x21AA}, {"arrowhookright", 0x21A9},
    {"arrowleft", 0x2190}, {"arrownortheast", 0x2197}, {"arrownorthwest", 0x2196}, {"arrowright", 0x2192},
    {"arrowsoutheast", 0x2198}, {"arrowsouthwest", 0x2199}, {"arrowup", 0x2191}, {"arrowupdn", 0x2195},
    {"asciicircum", 0x5E}, {"asciitilde", 0x7E}, {"asterisk", 0x2A}, {"asteriskmath", 0x2217},
    {"asymptoticallyequal", 0x224D}, {"at", 0x40}, {"atilde", 0xE3}, {"backslash", 0x5C}, {"bar", 0x7C},
    {"bardbl", 0x2225}, {"bdotaccent", 0x1E03}, {"bdotbelow", 0x1E05}, {"because", 0x2235}, {"beta", 0x3B2},
    {"braceleft", 0x7B}, {"braceright", 0x7D}, {"bracketleft", 0x5B}, {"bracketright", 0x5D}, {"breve", 0x2D8},
    {"brokenbar", 0xA6}, {"bullet", 0x2022}, {"bulletoperator", 0x2219}, {"cacute", 0x107}, {"caron", 0x2C7},
    {"carriagereturn", 0x21B5}, {"ccaron", 0x10D}, {"ccedilla", 0xE7}, {"ccircumflex", 0x109},
    {"ccommaaccent", 0xE7}, {"cdotaccent", 0x10B}, {"cedilla", 0xB8}, {"ceilingleft", 0x2308},
    {"ceilingright", 0x2309}, {"cent", 0xA2}, {"check", 0x2713}, {"checkmark", 0x2713}, {"chi", 0x3C7},
    {"circle", 0x25CB}, {"circlecopyrt", 0x25CB}, {"circledivide", 0x2298}, {"circledot", 0x2299},
    {"circleminus", 0x2296}, {"circlemultiply", 0x2297}, {"circleplus", 0x2295}, {"circumflex", 0x2C6},
    {"club", 0x2663}, {"colon", 0x3A}, {"colonmonetary", 0x20A1}, {"comma", 0x2C}, {"commaaccent", 0x2C},
    {"congruent", 0x2245}, {"contintegral", 0x222E}, {"coproduct", 0x2210}, {"copyright", 0xA9}, {"currency", 0xA4},
    {"cyra", 0x430}, {"cyrb", 0x431}, {"cyrc", 0x446}, {"cyrch", 0x447}, {"cyrd", 0x434}, {"cyre", 0x435},
    {"cyrerev", 0x44D}, {"cyrery", 0x44B}, {"cyrf", 0x444}, {"cyrg", 0x433}, {"cyrh", 0x445}, {"cyrhrdsn", 0x44A},
    {"cyri", 0x438}, {"cyrishrt", 0x439}, {"cyrk", 0x43A}, {"cyrl", 0x43B}, {"cyrm", 0x43C}, {"cyrn", 0x43D},
    {"cyro", 0x43E}, {"cyrp", 0x43F}, {"cyrr", 0x440}, {"cyrs", 0x441}, {"cyrsftsn", 0x44C}, {"cyrsh", 0x448},
    {"cyrshch", 0x449}, {"cyrt", 0x442}, {"cyru", 0x443}, {"cyrv", 0x432}, {"cyrya", 0x44F}, {"cyryo", 0x451},
    {"cyryu", 0x44E}, {"cyrz", 0x437}, {"cyrzh", 0x436}, {"dagger", 0x2020}, {"daggerdbl", 0x2021},
    {"dcaron", 0x10F}, {"dcedilla", 0x1E11}, {"dcommaaccent", 0x1E11}, {"dcroat", 0x111}, {"ddotaccent", 0x1E0B},
    {"ddotbelow", 0x1E0D}, {"degree", 0xB0}, {"delta", 0x3B4}, {"diamond", 0x2666}, {"diamondmath", 0x22C4},
    {"dieresis", 0xA8}, {"dieresistonos", 0x385}, {"divide", 0xF7}, {"dmacron", 0x111}, {"dollar", 0x24},
    {"dong", 0x20AB}, {"dotaccent", 0x2D9}, {"dotlessi", 0x131}, {"dotlessj", 0x237}, {"dotmath", 0x22C5},
    {"eacute", 0xE9}, {"ebreve", 0x115}, {"ecaron", 0x11B}, {"ecedilla", 0x229}, {"ecircumflex", 0xEA},
    {"ecommaaccent", 0x229}, {"edieresis", 0xEB}, {"edotaccent", 0x117}, {"edotbelow", 0x1EB9}, {"egrave", 0xE8},
    {"eight", 0x38}, {"eightinferior", 0x2088}, {"eightsuperior", 0x2078}, {"element", 0x2208},
    {"ellipsis", 0x2026}, {"ellipsisvertical", 0x22EE}, {"emacron", 0x113}, {"emdash", 0x2014},
    {"emptyset", 0x2205}, {"endash", 0x2013}, {"eng", 0x14B}, {"eogonek", 0x119}, {"epsilon", 0x3B5},
    {"epsilon1", 0x3F5}, {"epsilontonos", 0x3AD}, {"equal", 0x3D}, {"equivalence", 0x2261},
    {"equivasymptotic", 0x224D}, {"estimated", 0x212E}, {"eta", 0x3B7}, {"etatonos", 0x3AE}, {"eth", 0xF0},
    {"etilde", 0x1EBD}, {"euro", 0x20AC}, {"exclam", 0x21}, {"exclamdbl", 0x203C}, {"exclamdown", 0xA1},
    {"existential", 0x2203}, {"fdotaccent", 0x1E1F}, {"female", 0x2640}, {"ff", 0xFB00}, {"ffi", 0xFB03},
    {"ffl", 0xFB04}, {"fi", 0xFB01}, {"figuredash", 0x2012}, {"filledbox", 0x25A0}, {"five", 0x35},
    {"fiveeighths", 0x215D}, {"fiveinferior", 0x2085}, {"fivesuperior", 0x2075}, {"fl", 0xFB02}, {"flat", 0x266D},
    {"floorleft", 0x230A}, {"floorright", 0x230B}, {"florin", 0x192}, {"follows", 0x227B}, {"followsequal", 0x2AB0},
    {"four", 0x34}, {"fourinferior", 0x2084}, {"foursuperior", 0x2074}, {"fraction", 0x2044},
    {"fractionslash", 0x2215}, {"franc", 0x20A3}, {"gacute", 0x1F5}, {"gamma", 0x3B3}, {"gbreve", 0x11F},
    {"gcaron", 0x1E7}, {"gcedilla", 0x123}, {"gcircumflex", 0x11D}, {"gcommaaccent", 0x123}, {"gdotaccent", 0x121},
    {"germandbls", 0xDF}, {"gmacron", 0x1E21}, {"gradient", 0x2207}, {"grave", 0x60}, {"greater", 0x3E},
    {"greaterequal", 0x2265}, {"greatermuch", 0x226B}, {"guillemotleft", 0xAB}, {"guillemotright", 0xBB},
    {"guilsinglleft", 0x2039}, {"guilsinglright", 0x203A}, {"harpoonleftdown", 0x21BD}, {"harpoonleftup", 0x21BC},
    {"harpoonrightdown", 0x21C1}, {"harpoonrightup", 0x21C0}, {"hat", 0x2C6}, {"hbar", 0x127}, {"hcaron", 0x21F},
    {"hcedilla", 0x1E29}, {"hcircumflex", 0x125}, {"hcommaaccent", 0x1E29}, {"hdieresis", 0x1E27},
    {"hdotaccent", 0x1E23}, {"hdotbelow", 0x1E25}, {"heart", 0x2665}, {"horizontalbar", 0x2015},
    {"hungarumlaut", 0x2DD}, {"hyphen", 0x2D}, {"iacute", 0xED}, {"ibreve", 0x12D}, {"icaron", 0x1D0},
    {"icircumflex", 0xEE}, {"idieresis", 0xEF}, {"idotbelow", 0x1ECB}, {"igrave", 0xEC}, {"ij", 0x133},
    {"imacron", 0x12B}, {"increment", 0x2206}, {"infinity", 0x221E}, {"integral", 0x222B}, {"intersection", 0x2229},
    {"intersectionsq", 0x2293}, {"iogonek", 0x12F}, {"iota", 0x3B9}, {"iotadieresis", 0x3CA},
    {"iotadieresistonos", 0x390}, {"iotatonos", 0x3AF}, {"itilde", 0x129}, {"jcaron", 0x1F0},
    {"jcircumflex", 0x135}, {"kacute", 0x1E31}, {"kappa", 0x3BA}, {"kappa1", 0x3F0}, {"kcaron", 0x1E9},
    {"kcedilla", 0x137}, {"kcommaaccent", 0x137}, {"kdotbelow", 0x1E33}, {"kgreenlandic", 0x138}, {"lacute", 0x13A},
    {"lambda", 0x3BB}, {"latticetop", 0x22A4}, {"lcaron", 0x13E}, {"lcedilla", 0x13C}, {"lcommaaccent", 0x13C},
    {"ldot", 0x140}, {"ldotbelow", 0x1E37}, {"less", 0x3C}, {"lessequal", 0x2264}, {"lessmuch", 0x226A},
    {"lira", 0x20A4}, {"logicaland", 0x2227}, {"logicalnot", 0xAC}, {"logicalor", 0x2228}, {"longs", 0x17F},
    {"lozenge", 0x25CA}, {"lscript", 0x2113}, {"lslash", 0x142}, {"macron", 0xAF}, {"macute", 0x1E3F},
    {"male", 0x2642}, {"mapsto", 0x21A6}, {"mdotaccent", 0x1E41}, {"mdotbelow", 0x1E43}, {"middot", 0xB7},
    {"minus", 0x2212}, {"minusplus", 0x2213}, {"minute", 0x2032}, {"mu", 0x3BC}, {"mu1", 0xB5}, {"multiply", 0xD7},
    {"musicalnote", 0x266A}, {"nabla", 0x2207}, {"nacute", 0x144}, {"napostrophe", 0x149}, {"natural", 0x266E},
    {"nbspace", 0xA0}, {"ncaron", 0x148}, {"ncedilla", 0x146}, {"ncommaaccent", 0x146}, {"ndotaccent", 0x1E45},
    {"ndotbelow", 0x1E47}, {"ngrave", 0x1F9}, {"nine", 0x39}, {"nineinferior", 0x2089}, {"ninesuperior", 0x2079},
    {"nonbreakingspace", 0xA0}, {"notelement", 0x2209}, {"notequal", 0x2260}, {"notsubset", 0x2284},
    {"nsuperior", 0x207F}, {"ntilde", 0xF1}, {"nu", 0x3BD}, {"numbersign", 0x23}, {"numero", 0x2116},
    {"oacute", 0xF3}, {"obreve", 0x14F}, {"ocaron", 0x1D2}, {"ocircumflex", 0xF4}, {"odieresis", 0xF6},
    {"odotaccent", 0x22F}, {"odotbelow", 0x1ECD}, {"oe", 0x153}, {"ogonek", 0x2DB}, {"ograve", 0xF2},
    {"ohungarumlaut", 0x151}, {"omacron", 0x14D}, {"omega", 0x3C9}, {"omega1", 0x3D6}, {"omegatonos", 0x3CE},
    {"omicron", 0x3BF}, {"omicrontonos", 0x3CC}, {"one", 0x31}, {"onedotenleader", 0x2024}, {"oneeighth", 0x215B},
    {"onehalf", 0xBD}, {"oneinferior", 0x2081}, {"onequarter", 0xBC}, {"onesuperior", 0xB9}, {"onethird", 0x2153},
    {"oogonek", 0x1EB}, {"openbullet", 0x2218}, {"ordfeminine", 0xAA}, {"ordmasculine", 0xBA},
    {"orthogonal", 0x221F}, {"oslash", 0xF8}, {"otilde", 0xF5}, {"overscore", 0xAF}, {"owner", 0x220B},
    {"pacute", 0x1E55}, {"paragraph", 0xB6}, {"parenleft", 0x28}, {"parenright", 0x29}, {"partialdiff", 0x2202},
    {"pdotaccent", 0x1E57}, {"percent", 0x25}, {"period", 0x2E}, {"periodcentered", 0xB7},
    {"perpendicular", 0x22A5}, {"perthousand", 0x2030}, {"perthousandzero", 0x2031}, {"peseta", 0x20A7},
    {"phi", 0x3C6}, {"phi1", 0x3D5}, {"pi", 0x3C0}, {"pi1", 0x3D6}, {"planckover2pi", 0x210F},
    {"planckover2pi1", 0x210F}, {"plus", 0x2B}, {"plusminus", 0xB1}, {"precedes", 0x227A},
    {"precedesequal", 0x2AAF}, {"prime", 0x2032}, {"primereversed", 0x2035}, {"product", 0x220F},
    {"propersubset", 0x2282}, {"propersuperset", 0x2283}, {"proportional", 0x221D}, {"psi", 0x3C8},
    {"published", 0x2117}, {"question", 0x3F}, {"questiondown", 0xBF}, {"quotedbl", 0x22}, {"quotedblbase", 0x201E},
    {"quotedblleft", 0x201C}, {"quotedblright", 0x201D}, {"quoteleft", 0x2018}, {"quotereversed", 0x201B},
    {"quoteright", 0x2019}, {"quotesinglbase", 0x201A}, {"quotesingle", 0x27}, {"racute", 0x155},
    {"radical", 0x221A}, {"rcaron", 0x159}, {"rcedilla", 0x157}, {"rcommaaccent", 0x157}, {"rdotaccent", 0x1E59},
    {"rdotbelow", 0x1E5B}, {"reflexsubset", 0x2286}, {"reflexsuperset", 0x2287}, {"registered", 0xAE},
    {"rho", 0x3C1}, {"rho1", 0x3F1}, {"ring", 0x2DA}, {"sacute", 0x15B}, {"scaron", 0x161}, {"scedilla", 0x15F},
    {"schwa", 0x259}, {"scircumflex", 0x15D}, {"scommaaccent", 0x219}, {"sdotaccent", 0x1E61},
    {"sdotbelow", 0x1E63}, {"second", 0x2033}, {"section", 0xA7}, {"semicolon", 0x3B}, {"seven", 0x37},
    {"seveneighths", 0x215E}, {"seveninferior", 0x2087}, {"sevensuperior", 0x2077}, {"sfthyphen", 0xAD},
    {"sharp", 0x266F}, {"sigma", 0x3C3}, {"sigma1", 0x3C2}, {"similar", 0x223C}, {"similarequal", 0x2243},
    {"six", 0x36}, {"sixinferior", 0x2086}, {"sixsuperior", 0x2076}, {"slash", 0x2F}, {"smileface", 0x263A},
    {"softhyphen", 0xAD}, {"space", 0x20}, {"spade", 0x2660}, {"square", 0x25A1}, {"squaresolid", 0x25A0},
    {"star", 0x22C6}, {"sterling", 0xA3}, {"subsetsqequal", 0x2291}, {"suchthat", 0x220B}, {"summation", 0x2211},
    {"supersetsqequal", 0x2292}, {"tau", 0x3C4}, {"tbar", 0x167}, {"tcaron", 0x165}, {"tcedilla", 0x163},
    {"tcommaaccent", 0x21B}, {"tdieresis", 0x1E97}, {"tdotaccent", 0x1E6B}, {"tdotbelow", 0x1E6D},
    {"therefore", 0x2234}, {"theta", 0x3B8}, {"theta1", 0x3D1}, {"thorn", 0xFE}, {"three", 0x33},
    {"threeeighths", 0x215C}, {"threeinferior", 0x2083}, {"threequarters", 0xBE}, {"threesuperior", 0xB3},
    {"tie", 0x2040}, {"tilde", 0x2DC}, {"tonos", 0x384}, {"trademark", 0x2122}, {"triagdn", 0x25BC},
    {"triaglf", 0x25C4}, {"triagrt", 0x25BA}, {"triagup", 0x25B2}, {"triangle", 0x25B3}, {"triangleinv", 0x25BD},
    {"triangleleft", 0x25C1}, {"triangleleftsld", 0x25C0}, {"triangleright", 0x25B7}, {"trianglerightsld", 0x25B6},
    {"turnstileleft", 0x22A2}, {"turnstileright", 0x22A3}, {"two", 0x32}, {"twodotenleader", 0x2025},
    {"twoinferior", 0x2082}, {"twosuperior", 0xB2}, {"twothirds", 0x2154}, {"uacute", 0xFA}, {"ubreve", 0x16D},
    {"ucaron", 0x1D4}, {"ucircumflex", 0xFB}, {"udieresis", 0xFC}, {"udotbelow", 0x1EE5}, {"ugrave", 0xF9},
    {"uhungarumlaut", 0x171}, {"umacron", 0x16B}, {"underscore", 0x5F}, {"underscoredbl", 0x2017},
    {"union", 0x222A}, {"unionmulti", 0x228E}, {"unionsq", 0x2294}, {"universal", 0x2200}, {"uogonek", 0x173},
    {"upsilon", 0x3C5}, {"upsilondieresis", 0x3CB}, {"upsilondieresistonos", 0x3B0}, {"upsilontonos", 0x3CD},
    {"uring", 0x16F}, {"utilde", 0x169}, {"varsigma", 0x3C2}, {"vdotbelow", 0x1E7F}, {"vector", 0x20D7},
    {"vee", 0x2228}, {"vextenddouble", 0x2225}, {"vextendsingle", 0x7C}, {"visiblespace", 0x20}, {"vtilde", 0x1E7D},
    {"wacute", 0x1E83}, {"wcircumflex", 0x175}, {"wdieresis", 0x1E85}, {"wdotaccent", 0x1E87},
    {"wdotbelow", 0x1E89}, {"wedge", 0x2227}, {"weierstrass", 0x2118}, {"wgrave", 0x1E81}, {"won", 0x20A9},
    {"wreathproduct", 0x2240}, {"wring", 0x1E98}, {"xdieresis", 0x1E8D}, {"xdotaccent", 0x1E8B}, {"xi", 0x3BE},
    {"yacute", 0xFD}, {"ycircumflex", 0x177}, {"ydieresis", 0xFF}, {"ydotaccent", 0x1E8F}, {"ydotbelow", 0x1EF5},
    {"yen", 0xA5}, {"ygrave", 0x1EF3}, {"ymacron", 0x233}, {"yring", 0x1E99}, {"ytilde", 0x1EF9}, {"zacute", 0x17A},
    {"zcaron", 0x17E}, {"zcircumflex", 0x1E91}, {"zdotaccent", 0x17C}, {"zdotbelow", 0x1E93}, {"zero", 0x30},
    {"zeroinferior", 0x2080}, {"zerosuperior", 0x2070}, {"zeta", 0x3B6},
};
static_assert(std::is_sorted(std::begin(kNames), std::end(kNames),
    [](const Named& a, const Named& b) { return a.name < b.name; }));

// The encodings, from the first code on that differs from ASCII or Latin-1. U+FFFD: no letter.
constexpr char16_t kWindows[] = u""
    u"\u20AC\uFFFD\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\uFFFD\u017D\uFFFD"
    u"\uFFFD\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\uFFFD\u017E\u0178";
constexpr char16_t kMac[] = u""
    u"\u00C4\u00C5\u00C7\u00C9\u00D1\u00D6\u00DC\u00E1\u00E0\u00E2\u00E4\u00E3\u00E5\u00E7\u00E9\u00E8"
    u"\u00EA\u00EB\u00ED\u00EC\u00EE\u00EF\u00F1\u00F3\u00F2\u00F4\u00F6\u00F5\u00FA\u00F9\u00FB\u00FC"
    u"\u2020\u00B0\u00A2\u00A3\u00A7\u2022\u00B6\u00DF\u00AE\u00A9\u2122\u00B4\u00A8\u2260\u00C6\u00D8"
    u"\u221E\u00B1\u2264\u2265\u00A5\u00B5\u2202\u2211\u220F\u03C0\u222B\u00AA\u00BA\u03A9\u00E6\u00F8"
    u"\u00BF\u00A1\u00AC\u221A\u0192\u2248\u2206\u00AB\u00BB\u2026\u00A0\u00C0\u00C3\u00D5\u0152\u0153"
    u"\u2013\u2014\u201C\u201D\u2018\u2019\u00F7\u25CA\u00FF\u0178\u2044\u00A4\u2039\u203A\uFB01\uFB02"
    u"\u2021\u00B7\u201A\u201E\u2030\u00C2\u00CA\u00C1\u00CB\u00C8\u00CD\u00CE\u00CF\u00CC\u00D3\u00D4"
    u"\uFFFD\u00D2\u00DA\u00DB\u00D9\u0131\u02C6\u02DC\u00AF\u02D8\u02D9\u02DA\u00B8\u02DD\u02DB\u02C7";
constexpr char16_t kStandard[] = u""
    u"\uFFFD\u00A1\u00A2\u00A3\u2044\u00A5\u0192\u00A7\u00A4\u0027\u201C\u00AB\u2039\u203A\uFB01\uFB02"
    u"\uFFFD\u2013\u2020\u2021\u00B7\uFFFD\u00B6\u2022\u201A\u201E\u201D\u00BB\u2026\u2030\uFFFD\u00BF"
    u"\uFFFD\u0060\u00B4\u02C6\u02DC\u00AF\u02D8\u02D9\u00A8\uFFFD\u02DA\u00B8\uFFFD\u02DD\u02DB\u02C7"
    u"\u2014\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD"
    u"\uFFFD\u00C6\uFFFD\u00AA\uFFFD\uFFFD\uFFFD\uFFFD\u0141\u00D8\u0152\u00BA\uFFFD\uFFFD\uFFFD\uFFFD"
    u"\uFFFD\u00E6\uFFFD\uFFFD\uFFFD\u0131\uFFFD\uFFFD\u0142\u00F8\u0153\u00DF\uFFFD\uFFFD\uFFFD\uFFFD";
constexpr char16_t kSymbol[] = u""
    u"\u0020\u0021\u2200\u0023\u2203\u0025\u0026\u220B\u0028\u0029\u2217\u002B\u002C\u2212\u002E\u002F"
    u"\u0030\u0031\u0032\u0033\u0034\u0035\u0036\u0037\u0038\u0039\u003A\u003B\u003C\u003D\u003E\u003F"
    u"\u2245\u0391\u0392\u03A7\u0394\u0395\u03A6\u0393\u0397\u0399\u03D1\u039A\u039B\u039C\u039D\u039F"
    u"\u03A0\u0398\u03A1\u03A3\u03A4\u03A5\u03C2\u03A9\u039E\u03A8\u0396\u005B\u2234\u005D\u22A5\u005F"
    u"\uFFFD\u03B1\u03B2\u03C7\u03B4\u03B5\u03C6\u03B3\u03B7\u03B9\u03D5\u03BA\u03BB\u03BC\u03BD\u03BF"
    u"\u03C0\u03B8\u03C1\u03C3\u03C4\u03C5\u03D6\u03C9\u03BE\u03C8\u03B6\u007B\u007C\u007D\u223C\uFFFD"
    u"\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD"
    u"\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD"
    u"\u20AC\u03D2\u2032\u2264\u2044\u221E\u0192\u2663\u2666\u2665\u2660\u2194\u2190\u2191\u2192\u2193"
    u"\u00B0\u00B1\u2033\u2265\u00D7\u221D\u2202\u2022\u00F7\u2260\u2261\u2248\u2026\uFFFD\uFFFD\u21B5"
    u"\u2135\u2111\u211C\u2118\u2297\u2295\u2205\u2229\u222A\u2283\u2287\u2284\u2282\u2286\u2208\u2209"
    u"\u2220\u2207\u00AE\u00A9\u2122\u220F\u221A\u22C5\u00AC\u2227\u2228\u21D4\u21D0\u21D1\u21D2\u21D3"
    u"\u25CA\u3008\u00AE\u00A9\u2122\u2211\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD"
    u"\uFFFD\u3009\u222B\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD";
constexpr char16_t kDocumentLow[] = u""
    u"\u02D8\u02C7\u02C6\u02D9\u02DD\u02DB\u02DA\u02DC";
constexpr char16_t kDocument[] = u""
    u"\u2022\u2020\u2021\u2026\u2014\u2013\u0192\u2044\u2039\u203A\u2212\u2030\u201E\u201C\u201D\u2018"
    u"\u2019\u201A\u2122\uFB01\uFB02\u0141\u0152\u0160\u0178\u017D\u0131\u0142\u0153\u0161\u017E\uFFFD"
    u"\u20AC";

// Widths of the codes 32 to 126, in thousandths of the size.
constexpr short kHelvetica[] = {
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556,
    556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667,
    556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556,
    556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722,
    500, 500, 500, 334, 260, 334, 584};
constexpr short kHelveticaBold[] = {
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556,
    556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722,
    611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556,
    611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778,
    556, 556, 500, 389, 280, 389, 584};
constexpr short kTimes[] = {
    250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500,
    500, 500, 500, 500, 278, 278, 564, 564, 564, 444, 921, 722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722,
    611, 889, 722, 722, 556, 722, 667, 556, 611, 722, 722, 944, 722, 722, 611, 333, 278, 333, 469, 500, 333, 444,
    500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500, 500, 500, 500, 333, 389, 278, 500, 500, 722,
    500, 500, 444, 480, 200, 480, 541};
constexpr short kTimesBold[] = {
    250, 333, 555, 500, 500, 1000, 833, 278, 333, 333, 500, 570, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500,
    500, 500, 500, 500, 333, 333, 570, 570, 570, 500, 930, 722, 667, 722, 722, 667, 611, 778, 778, 389, 500, 778,
    667, 944, 722, 778, 611, 778, 722, 556, 667, 722, 722, 1000, 722, 722, 667, 333, 278, 333, 581, 500, 333, 500,
    556, 444, 556, 444, 333, 500, 556, 278, 333, 556, 278, 833, 556, 500, 556, 556, 444, 389, 333, 556, 500, 722,
    500, 500, 444, 394, 220, 394, 520};
constexpr short kTimesItalic[] = {
    250, 333, 420, 500, 500, 833, 778, 214, 333, 333, 500, 675, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500,
    500, 500, 500, 500, 333, 333, 675, 675, 675, 500, 920, 611, 611, 667, 722, 611, 611, 722, 722, 333, 444, 667,
    556, 833, 667, 722, 611, 722, 611, 500, 556, 722, 611, 833, 611, 556, 556, 389, 278, 389, 422, 500, 333, 500,
    500, 444, 500, 444, 278, 500, 500, 278, 278, 444, 278, 722, 500, 500, 500, 500, 389, 389, 278, 500, 444, 667,
    444, 444, 389, 400, 275, 400, 541};

char32_t hexNumber(std::string_view digits) {
  char32_t n = 0;
  for (const char c : digits) {
    const int v = c >= '0' && c <= '9' ? c - '0' : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
    if (v < 0) return 0;
    n = n * 16 + static_cast<char32_t>(v);
  }
  return n;
}

}  // namespace

void append(std::string& out, char32_t c) {
  if (c == 0 || c == 0xFFFD || c > 0x10FFFF || (c >= 0xD800 && c < 0xE000)) return;
  if (c < 0x80) {
    out += static_cast<char>(c);
    return;
  }
  const int more = c < 0x800 ? 1 : c < 0x10000 ? 2 : 3;
  constexpr unsigned first[] = {0, 0xC0, 0xE0, 0xF0};
  out += static_cast<char>(first[more] | c >> (6 * more));
  for (int k = more - 1; k >= 0; k--) out += static_cast<char>(0x80 | (c >> (6 * k) & 63));
}

std::string utf16(std::string_view bytes) {
  std::string out;
  const auto byte = [&](size_t at) { return static_cast<char32_t>(static_cast<unsigned char>(bytes[at])); };
  const auto unit = [&](size_t at) { return byte(at) << 8 | byte(at + 1); };
  for (size_t k = 0; k + 1 < bytes.size(); k += 2) {
    char32_t c = unit(k);
    if (c >= 0xD800 && c < 0xDC00 && k + 3 < bytes.size()) {
      const char32_t low = unit(k + 2);
      if (low >= 0xDC00 && low < 0xE000) {
        c = 0x10000 + ((c - 0xD800) << 10) + (low - 0xDC00);
        k += 2;
      }
    }
    append(out, c);
  }
  return out;
}

char32_t letterNamed(std::string_view glyph) {
  const auto* const at = std::lower_bound(std::begin(kNames), std::end(kNames), glyph,
      [](const Named& n, std::string_view name) { return n.name < name; });
  if (at != std::end(kNames) && at->name == glyph) return at->letter;
  return glyph.size() == 1 && std::isalpha(static_cast<unsigned char>(glyph[0])) ? glyph[0] : 0;
}

std::string lettersNamed(std::string_view glyph) {
  glyph = glyph.substr(0, glyph.find('.'));  // what follows a dot says only which drawing of the letter it is
  std::string out;
  if (glyph.empty() || glyph.size() > 100) return out;
  if (const char32_t c = letterNamed(glyph)) {
    append(out, c);
    return out;
  }
  if (const size_t part = glyph.find('_'); part != std::string_view::npos && part > 0) {
    return lettersNamed(glyph.substr(0, part)) + lettersNamed(glyph.substr(part + 1));
  }
  if (glyph.starts_with("uni") && glyph.size() >= 7 && glyph.size() % 4 == 3) {
    for (size_t k = 3; k < glyph.size(); k += 4) append(out, hexNumber(glyph.substr(k, 4)));
    if (!out.empty()) return out;
  }
  if (glyph[0] == 'u' && glyph.size() >= 5 && glyph.size() <= 7) {
    append(out, hexNumber(glyph.substr(1)));
    if (!out.empty()) return out;
  }
  for (const std::string_view size : {"display", "text", "bigg", "Bigg", "big", "Big", "oldstyle", "superior", "inferior"}) {
    if (glyph.ends_with(size)) return lettersNamed(glyph.substr(0, glyph.size() - size.size()));
  }
  return out;
}

char32_t letterAt(Encoding encoding, int code) {
  if (code < 32 || code > 255 || code == 127) return 0;
  char32_t c = static_cast<char32_t>(code);
  switch (encoding) {
    case Encoding::windows:
      if (code >= 0x80 && code < 0xA0) c = kWindows[code - 0x80];
      break;
    case Encoding::mac:
      if (code >= 0x80) c = kMac[code - 0x80];
      break;
    case Encoding::standard:
      if (code == 0x27) c = 0x2019;
      if (code == 0x60) c = 0x2018;
      if (code >= 0x80) c = code < 0xA0 ? 0xFFFD : kStandard[code - 0xA0];
      break;
    case Encoding::symbol:
      c = kSymbol[code - 0x20];
      break;
  }
  return c == 0xFFFD ? 0 : c;
}

std::string documentText(std::string_view bytes) {
  if (bytes.starts_with("\xFE\xFF")) return utf16(bytes.substr(2));
  if (bytes.starts_with("\xEF\xBB\xBF")) return std::string(bytes.substr(3));
  std::string out;
  for (const char b : bytes) {
    const auto c = static_cast<unsigned char>(b);
    if (c >= 0x18 && c < 0x20) {
      append(out, kDocumentLow[c - 0x18]);
    } else if (c >= 0x80 && c <= 0xA0) {
      append(out, kDocument[c - 0x80]);
    } else {
      append(out, c);
    }
  }
  return out;
}

double knownWidth(std::string_view font, int code) {
  if (const size_t subset = font.find('+'); subset == 6) font.remove_prefix(7);
  const bool times = font.starts_with("Times");
  if (font.starts_with("Courier")) return 600;
  if (!times && !font.starts_with("Helvetica") && !font.starts_with("Arial")) return -1;
  if (code < 32 || code > 126) return 500;
  const bool bold = font.find("Bold") != std::string_view::npos;
  if (!times) return (bold ? kHelveticaBold : kHelvetica)[code - 32];
  if (bold) return kTimesBold[code - 32];
  return (font.find("Italic") != std::string_view::npos ? kTimesItalic : kTimes)[code - 32];
}

}  // namespace pdf
