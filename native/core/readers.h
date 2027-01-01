// What the reader process (sandbox.h) can do. One list, used by the app and by the tests.
#pragma once
#include "sandbox.h"

bool reader(int& exitCode);  // main() calls it before anything else; false: this process is the app itself
