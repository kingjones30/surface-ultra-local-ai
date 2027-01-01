// The recipe files: pinning a download by its saved name, and refusing what is not there.
#include "build/support.h"

#include "build/recipe_files.h"

using std::string;
using std::vector;

using namespace core::deploy;

void testRecipeFiles() {
  Fixture f = makeFixture(L"recipe-files", 9977);
  core::Core core = makeCore(f);
  bool threw = false;
  try {
    (void)checkRecipeFilesText(core, "no-such-recipe");
  } catch (const std::exception&) {
    threw = true;
  }
  check(threw, "recipe-files: unknown recipe throws");
  // No network needed: the saveAs lookup misses however Hugging Face answered.
  Json pin;
  check(Json::parse(useRecipeFileText(core, "test-recipe", "m-missing.gguf"), pin),
        "recipe-files: unknown saveAs parses");
  check(pin["ok"].boolean(true) == false, "recipe-files: unknown saveAs does not pin");
  check(pin["detail"].string().find("test-recipe has no file saved as m-missing.gguf") !=
            string::npos,
        "recipe-files: unknown saveAs names the recipe and file");
}
