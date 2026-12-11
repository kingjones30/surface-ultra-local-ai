; Super Ultra's additions to electron-builder's assisted installer (electron-builder.config.cjs, nsis.include).
; Three screens: Welcome (Install) > Installing > Finish (Start Super Ultra). No "who is it for" question and no
; folder question. Updates from inside the app run silently and skip every screen.

; Crisp at 125-200% display scaling. Without this Windows stretches the whole window and blurs text and art.
ManifestDPIAware true

!ifndef BUILD_UNINSTALLER
  ; Install for this Windows account (no administrator prompt). A copy installed earlier for all users is updated
  ; in place instead, so a PC never ends up with two copies.
  !macro customInstallMode
    ${if} $hasPerMachineInstallation == "1"
      StrCpy $isForceMachineInstall "1"
    ${else}
      StrCpy $isForceCurrentInstall "1"
    ${endif}
  !macroend

  !macro customWelcomePage
    Function superUltraWelcomePre
      ; Skipped for in-app updates, and in the second, elevated copy Windows starts for an all-users install.
      ${if} ${isUpdated}
      ${orIf} ${UAC_IsInnerInstance}
        Abort
      ${endif}
    FunctionEnd
    Function superUltraWelcomeShow
      ; The welcome page leads straight to installing, so its button says so.
      GetDlgItem $0 $HWNDPARENT 1
      SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
    FunctionEnd
    !define MUI_PAGE_CUSTOMFUNCTION_PRE superUltraWelcomePre
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW superUltraWelcomeShow
    !define MUI_WELCOMEPAGE_TITLE "Welcome to ${PRODUCT_NAME}"
    !define MUI_WELCOMEPAGE_TEXT "Fast, private AI that runs on your own PC.$\r$\n$\r$\nSetup installs ${PRODUCT_NAME} ${VERSION} for your Windows account. It needs no administrator rights.$\r$\n$\r$\nAfter this, ${PRODUCT_NAME} updates itself. Your models and settings stay where they are.$\r$\n$\r$\nClick Install to start."
    !insertmacro MUI_PAGE_WELCOME
  !macroend

  !define MUI_FINISHPAGE_TITLE "${PRODUCT_NAME} is installed"
  ; Four lines at most: the "Start now" box sits right under this text.
  !define MUI_FINISHPAGE_TEXT "${PRODUCT_NAME} ${VERSION} is ready. You'll find it on the Start menu and the desktop.$\r$\n$\r$\nFrom now on it updates itself in the background."
  !define MUI_FINISHPAGE_RUN_TEXT "Start ${PRODUCT_NAME} now"
!endif
