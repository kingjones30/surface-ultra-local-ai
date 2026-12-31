#pragma once
#include "core.h"

namespace core {
Build& testBuild();  // may be changed by a test, before the calls that read it
}
