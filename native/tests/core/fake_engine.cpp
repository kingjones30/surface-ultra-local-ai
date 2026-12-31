// Stands in for the AI engine's program in tests: says a version, or fails when its name or a file beside it says so.
#include <windows.h>
#include <cstdio>
#include <string>

int wmain() {
  wchar_t self[1024];
  GetModuleFileNameW(nullptr, self, 1024);
  std::wstring dir(self);
  dir.resize(dir.rfind(L'\\') + 1);
  const auto there = [&](const wchar_t* name) {
    return GetFileAttributesW((dir + name).c_str()) != INVALID_FILE_ATTRIBUTES;
  };
  if (there(L"broken")) return 3;
  // Starts where it was unpacked and not where it is put: the case that needs the previous engine back.
  if (there(L"broken-after-swap") && dir.find(L".engine-update") == std::wstring::npos) return 3;
  FILE* f = nullptr;
  char text[100] = "1";
  if (_wfopen_s(&f, (dir + L"version.txt").c_str(), L"rb") == 0 && f) {
    text[fread(text, 1, 99, f)] = 0;
    fclose(f);
  }
  printf("version: %s (test)\n", text);
  return 0;
}
