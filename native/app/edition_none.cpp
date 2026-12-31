// The public app: nothing beyond the pages in pages.cpp.
#include "edition_ui.h"
#include "page.h"

namespace app {

Edition& edition() {
  static Edition none;
  return none;
}

}  // namespace app
