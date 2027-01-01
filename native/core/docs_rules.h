// The shape of document collections, without any I/O: chunking, vector search, re-rank order, citations and the
// question sent to the model. Text is UTF-16, so positions match the files of both editions.
#pragma once
#include <cstddef>
#include <string>
#include <vector>

namespace docs_rules {

// A chunk stays under the embedder's real tokenizer (the default NPU embedder rejects inputs over 512 tokens).
constexpr int kChunkTargetTokens = 800;
constexpr int kChunkOverlapTokens = 100;
constexpr int kChunkMaxTokens = 480;
// Safety cap so a huge file is not read into memory. This is not a measured speed.
constexpr long long kMaxDocumentBytes = 80ll * 1024 * 1024;
constexpr size_t kCosineK = 40;
constexpr size_t kRerankK = 6;
extern const char* const kDocsRule;  // said to the model when the passages do not contain the answer

// JavaScript's \s without the unicode flag, and what its trim removes.
bool isSpace(char16_t c);
std::wstring trim(std::wstring_view s);

// Offsets in UTF-16 units, like JavaScript string indexes.
struct TokenSpan {
  size_t start = 0, end = 0;
};
std::vector<TokenSpan> approximateTokenSpans(std::wstring_view text);

struct ChunkOptions {
  int targetTokens = kChunkTargetTokens, overlapTokens = kChunkOverlapTokens, maxTokens = kChunkMaxTokens;
};
struct RawChunk {
  std::wstring text;
  size_t start = 0, end = 0;
};
std::vector<RawChunk> chunkText(std::wstring_view text, const ChunkOptions& opts = {});

struct TextPart {
  int page = 0;  // 0: no page (anything but a PDF)
  std::wstring text;
};
struct DraftChunk {
  std::wstring text;
  int page = 0, pageEnd = 0;
};
std::vector<DraftChunk> chunkDocument(const std::vector<TextPart>& parts, const ChunkOptions& opts = {});

// One flat float array of rows; the query is normalised once and each row is dotted with it (NEON on Arm).
struct ScoredIndex {
  size_t index = 0;
  double score = 0;
};
std::vector<ScoredIndex> cosineTopK(const std::vector<float>& query, const std::vector<float>& vectors, size_t dim,
                                    size_t k);

// `results` indexes the candidate list, not the whole collection; raw JSON numbers, NaN when not a number.
struct RerankRow {
  double index = 0, score = 0;
};
struct MappedRank {
  size_t chunkIndex = 0;
  double score = 0;
};
std::vector<MappedRank> mapRerank(const std::vector<size_t>& candidates, const std::vector<RerankRow>& results,
                                  size_t keep);

// [n] in the answer that names a passage, each once, in order.
std::vector<int> parseCitations(std::wstring_view text, size_t passages);

std::string passageWhere(const std::string& fileName, int page, int pageEnd);

struct Passage {
  int n = 0;
  std::string chunkId, fileName, text;
  int page = 0, pageEnd = 0;
  bool hasScore = false;
  double score = 0;
};
struct DocsMessage {
  std::string role, content;
};
std::vector<DocsMessage> buildDocsMessages(const std::string& question, const std::vector<Passage>& passages);

}  // namespace docs_rules
