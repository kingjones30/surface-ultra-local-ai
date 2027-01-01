// Launch rules: report names and the build entry calls.
#include "build/support.h"

using std::string;
using std::vector;
using std::wstring;

void testLaunch() {
  using namespace core::deploy;
  // One token, trimmed; anything else is not a model id.
  check(validModelId(Json(" gpt-5.6-sol ")) == "gpt-5.6-sol", "launch: model trims");
  check(validModelId(Json("--help")).empty(), "launch: model rejects a flag");
  check(validModelId(Json("model with spaces")).empty(), "launch: model rejects spaces");
  check(validModelId(Json(5)).empty(), "launch: model rejects a number");
  check(validModelId(Json("")).empty(), "launch: model rejects empty");
  string longId(201, 'a');
  check(validModelId(Json(longId)).empty(), "launch: model rejects a long id");
  // A catalog id from the known list; anything else is not a recipe.
  check(validRecipeId(Json("gemma-4-26b-a4b-fast"), {"gemma-4-26b-a4b-fast"}) == "gemma-4-26b-a4b-fast",
        "launch: known recipe");
  check(validRecipeId(Json("../gemma"), {"../gemma"}).empty(), "launch: recipe rejects dots");
  check(validRecipeId(Json("other"), {"gemma-4-26b-a4b-fast"}).empty(), "launch: recipe rejects unknown");
  check(validRecipeId(Json(7), {"7"}).empty(), "launch: recipe rejects a number");
  // Whole numbers, as the page sends them.
  long long n = -1;
  check(wholeNumber(Json("5"), n) && n == 5, "launch: whole string");
  n = -1;
  check(wholeNumber(Json(5), n) && n == 5, "launch: whole number");
  check(!wholeNumber(Json("5.5"), n), "launch: rejects a fraction string");
  check(!wholeNumber(Json(-1), n), "launch: rejects a negative");
  check(!wholeNumber(Json("90m"), n), "launch: rejects a unit");
  check(!wholeNumber(Json("99999999999999999999"), n), "launch: rejects an overflow");
  check(!wholeNumber(Json(true), n), "launch: rejects a bool");
  // A report file name only. Rejects paths.
  check(safeReportName(Json("gemma-4-26b-a4b-fast-2026-01-01T00-00-00-000Z.json")) ==
            "gemma-4-26b-a4b-fast-2026-01-01T00-00-00-000Z.json",
        "launch: report name ok");
  check(safeReportName(Json("../secret.json")).empty(), "launch: report rejects dot-dot");
  check(safeReportName(Json("notes.txt")).empty(), "launch: report rejects txt");
  check(safeReportName(Json("a/b.json")).empty(), "launch: report rejects a slash");
}
