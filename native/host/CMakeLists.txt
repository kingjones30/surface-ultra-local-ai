cmake_minimum_required(VERSION 3.25)
project(SuperUltraHost LANGUAGES CXX RC)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded")   # no redistributable to install
# Debug information in files of its own, which are kept and never shipped: tools/where.py turns the address of a crash
# into a line. PDBALTPATH: the program itself says only the name of that file, not the folder it was built in.
add_compile_options(/Zi)
if(ANALYZE)  # the compiler reads the code for overruns, leaks and forgotten checks; Windows' own headers are left out
  add_compile_options(/analyze /analyze:external- /analyze:stacksize65536 /external:W0 /external:anglebrackets)
endif()
add_link_options(/DEBUG:FULL /OPT:REF /OPT:ICF /PDBALTPATH:%_PDB%)

# What the app takes from the Electron app's own files (colours, wording, icons) and what is fixed at build time
# (version, addresses, SHA-256 of the shipped files). Checked on every build; written only when something changed.
set(GEN ${CMAKE_BINARY_DIR}/gen)
set(TOOLS ${CMAKE_CURRENT_SOURCE_DIR}/../tools)
add_custom_target(facts BYPRODUCTS ${GEN}/assets.h ${GEN}/build_info.cpp ${GEN}/version.h
  COMMAND node ${TOOLS}/assets.mjs ${GEN}
  COMMAND node ${TOOLS}/build-info.mjs ${GEN}/build_info.cpp --stage ${CMAKE_BINARY_DIR})

# The app: the window (host/), the pages (app/) and everything below them.
# An edition: a folder with an engine of its own beside core/ (core/edition.h). Without one this is the public app.
file(GLOB EDITIONS CONFIGURE_DEPENDS ../*/edition.cmake)
foreach(e ${EDITIONS})
  include(${e})
endforeach()
file(GLOB APP_FILES CONFIGURE_DEPENDS ../app/*.cpp)
if(EDITIONS)
  list(FILTER APP_FILES EXCLUDE REGEX edition_none)
endif()
add_executable(SuperUltra WIN32 main.cpp flyout.cpp hardening.cpp icon.cpp looks.cpp shortcut.cpp sound.cpp system.cpp tray.cpp app.rc ${APP_FILES} ${EDITION_APP} ${GEN}/build_info.cpp)
target_include_directories(SuperUltra PRIVATE . ../app ${GEN})
set_property(SOURCE app.rc ../setup/setup.rc ../setup/setup_full.rc APPEND PROPERTY OBJECT_DEPENDS "${GEN}/version.h;${CMAKE_CURRENT_SOURCE_DIR}/version.rc;${CMAKE_CURRENT_SOURCE_DIR}/app.ico")
# DEPENDENTLOADFLAG: the libraries this program is linked with come from System32 only, not from its own folder.
target_link_options(SuperUltra PRIVATE /guard:cf /MANIFEST:NO /DEPENDENTLOADFLAG:0x800 /DYNAMICBASE /HIGHENTROPYVA /NXCOMPAT)
target_link_libraries(SuperUltra PRIVATE uikit core dwmapi imm32 iphlpapi)

# The drawing kit (ui/). Colours, icons and wording are generated from the app's own files by tools/assets.mjs.
add_library(uikit STATIC ../ui/access.cpp ../ui/canvas.cpp ../ui/flow.cpp ../ui/skin.cpp ../ui/ui.cpp)
target_include_directories(uikit PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/../ui ${CMAKE_BINARY_DIR}/gen)
target_link_libraries(uikit PUBLIC d2d1 d3d11 dwrite dxgi windowscodecs mscms gdi32 ole32 oleaut32 uiautomationcore user32)

# The engine layer (engine/CONTRACT.md): the interface, the llama.cpp driver, and the check any engine must pass.
set(ENGINE ${CMAKE_CURRENT_SOURCE_DIR}/../engine)
set(CORE ${CMAKE_CURRENT_SOURCE_DIR}/../core)
add_library(engine STATIC ${ENGINE}/engine.cpp ${ENGINE}/llama_router.cpp ${ENGINE}/loopback.cpp ${ENGINE}/chat_stream.cpp)
target_include_directories(engine PUBLIC ${ENGINE} ${CORE})
target_link_libraries(engine PUBLIC ws2_32 iphlpapi advapi32)
add_library(llama_router SHARED ${ENGINE}/llama_router.cpp ${ENGINE}/loopback.cpp ${ENGINE}/chat_stream.cpp)   # the same driver as a DLL, to prove engines load that way
target_compile_definitions(llama_router PRIVATE SU_ENGINE_DLL)
target_include_directories(llama_router PRIVATE ${CORE})
target_link_libraries(llama_router PRIVATE ws2_32 iphlpapi advapi32)
add_executable(engine_check ${ENGINE}/check.cpp)
target_link_libraries(engine_check PRIVATE engine)

# The app's rules (core/logic.cpp) and their test against the Electron edition.
add_library(logic STATIC ${CORE}/logic.cpp)
target_include_directories(logic PUBLIC ${CMAKE_BINARY_DIR}/gen ${CORE})
target_link_libraries(logic PUBLIC ole32)
add_executable(logic_test ../tests/logic_test.cpp)
target_link_libraries(logic_test PRIVATE core logic engine)
add_executable(sound_test ../tests/sound_test.cpp sound.cpp)   # WAV files, without a microphone or a speaker
target_include_directories(sound_test PRIVATE ${CORE} ${CMAKE_BINARY_DIR}/gen)
target_link_libraries(sound_test PRIVATE ole32)
add_executable(ui_test ../tests/ui_test.cpp icon.cpp)
target_link_libraries(ui_test PRIVATE uikit)
add_executable(guard_test ../tests/guard_test.cpp hardening.cpp)   # the security properties
target_include_directories(guard_test PRIVATE ${CMAKE_BINARY_DIR}/gen)
target_link_libraries(guard_test PRIVATE engine)

# Everything the app can do, without a window. Build Mode has a folder of its own.
file(GLOB CORE_FILES CONFIGURE_DEPENDS ${CORE}/*.cpp ${CORE}/build/*.cpp ${CORE}/pdf/*.cpp)
list(REMOVE_ITEM CORE_FILES ${CORE}/logic.cpp)
if(EDITIONS)
  list(FILTER CORE_FILES EXCLUDE REGEX edition_none)
endif()
add_library(core STATIC ${CORE_FILES} ${EDITION_CORE})
target_include_directories(core PUBLIC ${CORE} PRIVATE ${GEN})
target_link_libraries(core PUBLIC logic engine winhttp bcrypt crypt32 wintrust version userenv shell32 ole32 user32 advapi32)
# The protected reader (core/sandbox.h) is this same program with the window part of Windows' kernel closed to it. A
# library that needs that part would end it at the start, so those are loaded by their first use, which it never makes.
target_link_libraries(core PUBLIC delayimp)
foreach(d user32 gdi32 shell32 ole32 oleaut32 dwmapi imm32 mscms d2d1 d3d11 dwrite uiautomationcore crypt32 wintrust winhttp userenv version)
  target_link_options(core INTERFACE /DELAYLOAD:${d}.dll)
endforeach()
target_link_options(core INTERFACE /IGNORE:4199)  # a program that uses none of one library
add_executable(core_ask ../tests/core/ask.cpp ../tests/core/build_info.cpp)
target_link_libraries(core_ask PRIVATE core)
add_executable(core_test ../tests/core/core_test.cpp ../tests/core/pattern_test.cpp ../tests/core/build_info.cpp)
target_link_libraries(core_test PRIVATE core)
add_executable(watch_test ../tests/core/watch_test.cpp ../tests/core/build_info.cpp)
target_link_libraries(watch_test PRIVATE core)
add_executable(fake_engine ../tests/core/fake_engine.cpp)
add_executable(state_test ../tests/core/state_test.cpp ../tests/core/build_info.cpp icon.cpp shortcut.cpp)
target_include_directories(state_test PRIVATE ${GEN})
target_link_libraries(state_test PRIVATE core)
add_executable(library_test ../tests/core/library_test.cpp ../tests/core/build_info.cpp)   # library, voice and chats
target_link_libraries(library_test PRIVATE core ws2_32)
add_executable(copilot_test ../tests/core/copilot_test.cpp ../tests/core/build_info.cpp)
target_link_libraries(copilot_test PRIVATE core)
file(GLOB BUILD_TEST_FILES CONFIGURE_DEPENDS ../tests/core/build/*.cpp)
add_executable(build_test ../tests/core/build_test.cpp ${BUILD_TEST_FILES} ../tests/core/build_info.cpp)
target_include_directories(build_test PRIVATE ../tests/core)
target_link_libraries(build_test PRIVATE core ws2_32)
add_executable(docs_test ../tests/core/docs_test.cpp ../tests/core/build_info.cpp)   # with a played server for the AI services
target_link_libraries(docs_test PRIVATE core ws2_32)
add_executable(pdf_test ../tests/core/pdf_test.cpp ../tests/core/build_info.cpp)
target_link_libraries(pdf_test PRIVATE core gdi32)
add_executable(contain_test ../tests/core/contain_test.cpp hardening.cpp ../tests/core/build_info.cpp)
target_link_libraries(contain_test PRIVATE core ws2_32)
add_executable(sandbox_test ../tests/core/sandbox_test.cpp ../tests/core/build_info.cpp)
target_link_libraries(sandbox_test PRIVATE core)

foreach(t ${EDITION_TESTS})
  add_executable(${t} ${EDITION_TESTS_${t}} ../tests/core/build_info.cpp)
  target_link_libraries(${t} PRIVATE core)
endforeach()

# The installer (setup/): one program with the app's files inside, and the same one without them to remove the app.
set(SETUP ${CMAKE_CURRENT_SOURCE_DIR}/../setup)
set(STRICT /guard:cf /MANIFEST:NO /DEPENDENTLOADFLAG:0x800 /DYNAMICBASE /HIGHENTROPYVA /NXCOMPAT)
add_executable(Uninstall WIN32 ${SETUP}/main.cpp ${SETUP}/install.cpp hardening.cpp ${GEN}/build_info.cpp ${SETUP}/setup.rc)
target_link_options(Uninstall PRIVATE ${STRICT})
add_custom_command(OUTPUT ${CMAKE_BINARY_DIR}/payload.zip
  COMMAND node ${TOOLS}/pack.mjs ${CMAKE_BINARY_DIR}/payload.zip ${CMAKE_BINARY_DIR} SuperUltra.exe Uninstall.exe Licences.txt repo
  DEPENDS SuperUltra Uninstall facts ${TOOLS}/pack.mjs)
set_property(SOURCE ${SETUP}/setup_full.rc APPEND PROPERTY OBJECT_DEPENDS ${CMAKE_BINARY_DIR}/payload.zip)
add_executable(Setup WIN32 ${SETUP}/main.cpp ${SETUP}/install.cpp hardening.cpp ${GEN}/build_info.cpp ${SETUP}/setup_full.rc)
target_link_options(Setup PRIVATE ${STRICT})
add_executable(setup_test ../tests/setup_test.cpp ${SETUP}/install.cpp ../tests/core/build_info.cpp)
foreach(t Uninstall Setup setup_test)
  target_include_directories(${t} PRIVATE . ${SETUP} ${GEN})
  target_link_libraries(${t} PRIVATE uikit core dwmapi)
endforeach()

# The large headers of Windows and the library, read once: a full build takes a third of the time.
foreach(t core SuperUltra)
  target_precompile_headers(${t} PRIVATE <winsock2.h> <windows.h> <functional> <map> <memory> <string> <vector>)
endforeach()
add_executable(drive ../tests/window/drive.cpp)   # uses the window like a screen reader, for the tests of the pages
target_link_libraries(drive PRIVATE gdiplus gdi32 ole32 oleaut32 uiautomationcore user32)
add_executable(awake ../tests/window/awake.cpp)   # keeps the graphics driver awake while something is measured
target_link_libraries(awake PRIVATE d3d11)
foreach(t SuperUltra Uninstall Setup setup_test drive awake core core_ask ui_test core_test state_test library_test build_test copilot_test sound_test sandbox_test contain_test docs_test pdf_test fake_engine engine llama_router engine_check uikit logic logic_test guard_test ${EDITION_TESTS})
  target_compile_definitions(${t} PRIVATE UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN)
  target_compile_options(${t} PRIVATE /W4 /WX /EHsc /permissive- /guard:cf /guard:signret /sdl /utf-8)
  target_link_options(${t} PRIVATE /guard:cf)
  add_dependencies(${t} facts)
endforeach()
