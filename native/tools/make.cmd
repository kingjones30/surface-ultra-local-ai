@echo off
rem Compiles what changed: tools\make.cmd [targets]. Needs Node, the Visual C++ Build Tools for Arm64 with CMake and
rem Ninja, and `npm ci` in app\ once (for the tool that reads the wording). SU_BUILD: another folder than .build.
rem SU_ANALYZE=1 also runs the compiler's own analysis.
setlocal
if "%SU_BUILD%"=="" set SU_BUILD=%~dp0..\.build
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.ARM64 -property installationPath`) do set VS=%%i
if "%VS%"=="" echo error C0000: the Visual C++ Build Tools for Arm64 were not found& exit /b 1
call "%VS%\VC\Auxiliary\Build\vcvarsarm64.bat" >nul || exit /b 1
if not exist "%SU_BUILD%\build.ninja" (
  if not exist "%SU_BUILD%\gen" mkdir "%SU_BUILD%\gen"
  node "%~dp0assets.mjs" "%SU_BUILD%\gen" || exit /b 1
  cmake -S "%~dp0..\host" -B "%SU_BUILD%" -G Ninja -DCMAKE_BUILD_TYPE=Release -DANALYZE=%SU_ANALYZE% || exit /b 1
)
rem The analysis goes on after a finding, so one run shows all of them.
set KEEP=& if "%SU_ANALYZE%"=="1" set KEEP=-- -k 0
if "%~1"=="" (cmake --build "%SU_BUILD%" %KEEP%) else (cmake --build "%SU_BUILD%" --target %* %KEEP%)
