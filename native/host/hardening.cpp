#include "hardening.h"

#include <windows.h>

namespace hardening {

void begin() {
  // Libraries come from System32 only. Not from the program's own folder either: the installer's is Downloads.
  SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);
  HeapSetInformation(nullptr, HeapEnableTerminationOnCorruption, nullptr, 0);

  // No code of other programs in this process by way of window hooks, AppInit_DLLs or old network add-ons.
  PROCESS_MITIGATION_EXTENSION_POINT_DISABLE_POLICY points{};
  points.DisableExtensionPoints = 1;
  SetProcessMitigationPolicy(ProcessExtensionPointDisablePolicy, &points, sizeof points);

  // No libraries from network shares. The rule against files of sandboxed programs (NoLowMandatoryLabelImages) would
  // hold for every program that this one starts, too, and Copilot's program loads what it unpacks inside its container.
  // This process does not need it: it loads from System32 only.
  PROCESS_MITIGATION_IMAGE_LOAD_POLICY images{};
  images.NoRemoteImages = 1;
  images.PreferSystem32Images = 1;
  SetProcessMitigationPolicy(ProcessImageLoadPolicy, &images, sizeof images);
}

std::vector<std::string> missing() {
  std::vector<std::string> out;
  const HANDLE me = GetCurrentProcess();
  const auto need = [&](bool on, const char* what) {
    if (!on) out.push_back(what);
  };
  PROCESS_MITIGATION_EXTENSION_POINT_DISABLE_POLICY points{};
  GetProcessMitigationPolicy(me, ProcessExtensionPointDisablePolicy, &points, sizeof points);
  need(points.DisableExtensionPoints, "extension points off");
  PROCESS_MITIGATION_IMAGE_LOAD_POLICY images{};
  GetProcessMitigationPolicy(me, ProcessImageLoadPolicy, &images, sizeof images);
  need(images.NoRemoteImages && images.PreferSystem32Images, "library sources");
  // These come from how the program was linked.
  PROCESS_MITIGATION_CONTROL_FLOW_GUARD_POLICY flow{};
  GetProcessMitigationPolicy(me, ProcessControlFlowGuardPolicy, &flow, sizeof flow);
  need(flow.EnableControlFlowGuard, "control flow guard");
  PROCESS_MITIGATION_ASLR_POLICY layout{};
  GetProcessMitigationPolicy(me, ProcessASLRPolicy, &layout, sizeof layout);
  need(layout.EnableBottomUpRandomization && layout.EnableHighEntropy, "random addresses");
  DWORD flags = 0;
  BOOL permanent = FALSE;
  // On Arm64 data can never be executed and there is nothing to ask; elsewhere it must be on for good.
  if (GetProcessDEPPolicy(me, &flags, &permanent)) need(flags & PROCESS_DEP_ENABLE, "data is not code");
  return out;
}

}  // namespace hardening
