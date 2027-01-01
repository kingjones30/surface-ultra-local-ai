// The public app: nothing beyond what core/ has.
#include "edition.h"

namespace core {

const Edition& edition() {
  static const Edition none;
  return none;
}

}  // namespace core
