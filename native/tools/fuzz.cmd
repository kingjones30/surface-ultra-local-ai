@echo off
rem Builds .build\fuzz\fuzz.exe (tests\fuzz\fuzz.cpp) with the address checker. Called by tools\fuzz.sh.
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do set VS=%%i
call "%VS%\VC\Auxiliary\Build\vcvarsarm64.bat" >nul
cd /d "%~dp0.."
if not exist .build\fuzz mkdir .build\fuzz
set FLAGS=/nologo /std:c++20 /EHsc /permissive- /utf-8 /O1 /Zi /MT /MP8 /DUNICODE /D_UNICODE /DWIN32_LEAN_AND_MEAN /DNOMINMAX /fsanitize=address /fsanitize=fuzzer /Icore /Iengine /I.build\gen
rem Folders of their own, because two parts have files with the same name.
if not exist .build\fuzz\engine mkdir .build\fuzz\engine
if not exist .build\fuzz\build mkdir .build\fuzz\build
if not exist .build\fuzz\pdf mkdir .build\fuzz\pdf
cl %FLAGS% /c /Fo.build\fuzz\engine\ /Fd.build\fuzz\engine.pdb engine\engine.cpp engine\llama_router.cpp engine\loopback.cpp engine\chat_stream.cpp
if errorlevel 1 exit /b 1
cl %FLAGS% /c /Fo.build\fuzz\build\ /Fd.build\fuzz\build.pdb core\build\*.cpp
if errorlevel 1 exit /b 1
cl %FLAGS% /c /Fo.build\fuzz\pdf\ /Fd.build\fuzz\pdf.pdb core\pdf\*.cpp
if errorlevel 1 exit /b 1
cl %FLAGS% /Fo.build\fuzz\ /Fd.build\fuzz\fuzz.pdb /Fe.build\fuzz\fuzz.exe tests\fuzz\fuzz.cpp tests\core\build_info.cpp core\*.cpp .build\fuzz\engine\*.obj .build\fuzz\build\*.obj .build\fuzz\pdf\*.obj ^
  /link winhttp.lib bcrypt.lib crypt32.lib wintrust.lib version.lib userenv.lib shell32.lib ole32.lib user32.lib advapi32.lib ws2_32.lib gdi32.lib iphlpapi.lib shlwapi.lib windowscodecs.lib
if errorlevel 1 exit /b 1
copy /y "%VCToolsInstallDir%bin\Hostarm64\arm64\clang_rt.asan_dynamic-aarch64.dll" .build\fuzz\ >nul 2>nul
exit /b 0
