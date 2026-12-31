#include "docs_rules.h"

#include <algorithm>
#include <cmath>
#include <limits>
#if defined(_M_ARM64)
#include <arm_neon.h>
#endif

namespace docs_rules {

const char* const kDocsRule = "If the answer is not in the passages, say you cannot find it in these documents.";

// JavaScript's \s without the unicode flag, and what its trim removes.
bool isSpace(char16_t c) {
  if (c <= 0x20) return c == 0x09 || c == 0x0A || c == 0x0B || c == 0x0C || c == 0x0D || c == 0x20;
  if (c < 0xA0) return false;
  if (c == 0xA0 || c == 0x1680 || c == 0x2028 || c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000 ||
      c == 0xFEFF)
    return true;
  return c >= 0x2000 && c <= 0x200A;
}

std::wstring trim(std::wstring_view s) {
  size_t from = 0, to = s.size();
  while (from < to && isSpace(s[from])) from++;
  while (to > from && isSpace(s[to - 1])) to--;
  return std::wstring(s.substr(from, to - from));
}

std::vector<TokenSpan> approximateTokenSpans(std::wstring_view text) {
  std::vector<TokenSpan> out;
  for (size_t i = 0; i < text.size();) {
    if (isSpace(text[i])) {
      i++;
      continue;
    }
    size_t end = i;
    while (end < text.size() && !isSpace(text[end])) end++;
    if (end - i <= 4) {
      out.push_back({i, end});
    } else {
      for (size_t at = i; at < end; at += 4) out.push_back({at, std::min(at + 4, end)});
    }
    i = end;
  }
  return out;
}

std::vector<RawChunk> chunkText(std::wstring_view text, const ChunkOptions& opts) {
  const long long wanted = std::min(static_cast<long long>(opts.targetTokens), static_cast<long long>(opts.maxTokens));
  const auto size = static_cast<size_t>(std::max(1ll, wanted));
  const auto overlap = static_cast<size_t>(std::max(0ll,
      std::min(static_cast<long long>(opts.overlapTokens), wanted - 1)));
  const size_t step = size > overlap ? size - overlap : 1;
  const std::vector<TokenSpan> spans = approximateTokenSpans(text);
  std::vector<RawChunk> out;
  if (spans.empty()) return out;
  for (size_t i = 0;;) {
    const size_t to = std::min(i + size, spans.size());
    if (to <= i) break;
    const size_t start = spans[i].start, end = spans[to - 1].end;
    const std::wstring body = trim(text.substr(start, end - start));
    if (!body.empty()) out.push_back({body, start, end});
    if (i + size >= spans.size()) break;
    i += step;
  }
  return out;
}

std::vector<DraftChunk> chunkDocument(const std::vector<TextPart>& parts, const ChunkOptions& opts) {
  struct Range {
    int page = 0;
    size_t start = 0, end = 0;
  };
  std::wstring combined;
  std::vector<Range> ranges;
  for (const TextPart& part : parts) {
    const std::wstring piece = trim(part.text);
    if (piece.empty()) continue;
    if (!combined.empty()) combined += L"\n\n";
    const size_t start = combined.size();
    combined += piece;
    ranges.push_back({part.page, start, combined.size()});
  }
  std::vector<DraftChunk> out;
  for (const RawChunk& chunk : chunkText(combined, opts)) {
    const Range* first = nullptr;
    const Range* last = nullptr;
    for (const Range& range : ranges) {
      if (range.end > chunk.start && range.start < chunk.end) {
        if (!first) first = &range;
        last = &range;
      }
    }
    DraftChunk draft;
    draft.text = chunk.text;
    draft.page = first ? first->page : 0;
    draft.pageEnd = last ? last->page : 0;
    out.push_back(std::move(draft));
  }
  return out;
}

namespace {

// One row dotted with the normalised query. A plain loop: the compiler turns it into NEON on Arm.
float dotRow(const float* query, const float* row, size_t dim) {
#if defined(_M_ARM64)
  float32x4_t sum = vdupq_n_f32(0);
  size_t i = 0;
  for (; i + 4 <= dim; i += 4) sum = vfmaq_f32(sum, vld1q_f32(query + i), vld1q_f32(row + i));
  float out = vaddvq_f32(sum);
  for (; i < dim; i++) out += query[i] * row[i];
  return out;
#else
  double out = 0;
  for (size_t i = 0; i < dim; i++) out += static_cast<double>(query[i]) * row[i];
  return static_cast<float>(out);
#endif
}

}  // namespace

std::vector<ScoredIndex> cosineTopK(const std::vector<float>& query, const std::vector<float>& vectors, size_t dim,
                                    size_t k) {
  std::vector<ScoredIndex> out;
  if (k == 0 || dim == 0 || query.size() != dim) return out;
  double norm = 0;
  for (float v : query) norm += static_cast<double>(v) * v;
  norm = std::sqrt(norm);
  std::vector<float> unit(dim);
  for (size_t j = 0; j < dim; j++) unit[j] = norm == 0 ? 0 : static_cast<float>(query[j] / norm);
  const size_t rows = vectors.size() / dim;
  for (size_t i = 0; i < rows; i++) {
    const float* row = vectors.data() + i * dim;
    double rowNorm = 0;
    for (size_t j = 0; j < dim; j++) rowNorm += static_cast<double>(row[j]) * row[j];
    const double denom = std::sqrt(rowNorm);  // the query is already unit length
    out.push_back({i, denom == 0 ? 0 : static_cast<double>(dotRow(unit.data(), row, dim)) / denom});
  }
  std::stable_sort(out.begin(), out.end(), [](const ScoredIndex& a, const ScoredIndex& b) {
    return a.score != b.score ? a.score > b.score : a.index < b.index;
  });
  if (out.size() > k) out.resize(k);
  return out;
}

std::vector<MappedRank> mapRerank(const std::vector<size_t>& candidates, const std::vector<RerankRow>& results,
                                  size_t keep) {
  std::vector<MappedRank> out;
  if (keep == 0) return out;
  std::vector<RerankRow> sorted = results;
  // A NaN score compares like JavaScript's sort (no order either way): the index decides, as for equal scores.
  std::stable_sort(sorted.begin(), sorted.end(), [](const RerankRow& a, const RerankRow& b) {
    if (a.score > b.score) return true;
    if (a.score < b.score) return false;
    return a.index < b.index;
  });
  for (const RerankRow& row : sorted) {
    if (!std::isfinite(row.index) || std::floor(row.index) != row.index) continue;
    if (row.index < 0 || row.index >= static_cast<double>(candidates.size())) continue;
    const size_t chunk = candidates[static_cast<size_t>(row.index)];
    bool duplicate = false;
    for (const MappedRank& done : out) duplicate = duplicate || done.chunkIndex == chunk;
    if (duplicate) continue;
    out.push_back({chunk, row.score});
    if (out.size() >= keep) break;
  }
  return out;
}

std::vector<int> parseCitations(std::wstring_view text, size_t passages) {
  std::vector<int> out;
  if (passages < 1) return out;
  for (size_t i = 0; i < text.size(); i++) {
    if (text[i] != L'[') continue;
    size_t end = i + 1;
    while (end < text.size() && end < i + 5 && text[end] >= L'0' && text[end] <= L'9') end++;
    if (end == i + 1 || end >= text.size() || text[end] != L']') continue;
    int n = 0;
    for (size_t d = i + 1; d < end; d++) n = n * 10 + (text[d] - L'0');
    if (n >= 1 && static_cast<size_t>(n) <= passages) out.push_back(n);
    i = end;
  }
  std::sort(out.begin(), out.end());
  out.erase(std::unique(out.begin(), out.end()), out.end());
  return out;
}

std::string passageWhere(const std::string& fileName, int page, int pageEnd) {
  if (page == 0) return fileName;
  if (pageEnd != 0 && pageEnd != page) return fileName + ", pages " + std::to_string(page) + "-"
      + std::to_string(pageEnd);
  return fileName + ", page " + std::to_string(page);
}

std::vector<DocsMessage> buildDocsMessages(const std::string& question, const std::vector<Passage>& passages) {
  std::string body;
  for (const Passage& passage : passages) {
    if (!body.empty()) body += "\n\n";
    body += "[" + std::to_string(passage.n) + "] (" + passageWhere(passage.fileName, passage.page, passage.pageEnd) +
            ")\n" + passage.text;
  }
  const std::string system =
      std::string("You answer questions about the user's own documents.") +
      " Use only the numbered passages in the question." +
      " When you use a passage, cite its number in square brackets, like [1]." + " " + kDocsRule +
      " Do not use anything you were not given.";
  return {{"system", system}, {"user", body + "\n\nQuestion: " + question}};
}

}  // namespace docs_rules
