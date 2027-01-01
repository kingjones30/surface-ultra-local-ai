// Rules this process puts on itself at its very start. Windows keeps them until it ends; nothing can take them back.
#pragma once
#include <string>
#include <vector>

namespace hardening {
void begin();                         // first line of main
std::vector<std::string> missing();   // reads them back from Windows; empty: all in force
}  // namespace hardening
