Unicode true
!include "MUI2.nsh"
!include "x64.nsh"

Name "SourceryOffice"
OutFile "${SETUP}"
InstallDir "$LOCALAPPDATA\Programs\SourceryOffice"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "SourceryOffice ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "SourceryOffice"
VIAddVersionKey "FileDescription" "SourceryOffice Windows x64 Installer"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "SourceryOffice contributors"

!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\SourceryOffice.Public.Windows"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${IsNativeAMD64}
    MessageBox MB_OK|MB_ICONSTOP "SourceryOffice requires x64 Windows." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  ; Only manage this per-user directory. Ignore external /D overrides.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\SourceryOffice"
FunctionEnd

Section "SourceryOffice"
  SetShellVarContext current
  SetOutPath "$INSTDIR\application"
  File /r "${PAYLOAD}\*"
  WriteUninstaller "$INSTDIR\Uninstall SourceryOffice.exe"
  CreateShortcut "$SMPROGRAMS\SourceryOffice.lnk" "$INSTDIR\application\SourceryOffice.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "SourceryOffice"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\application\SourceryOffice.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall SourceryOffice.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall SourceryOffice.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  SetOutPath "$TEMP"
  ; Keep the registration and uninstaller available if a running copy locks files.
  ClearErrors
  RMDir /r "$INSTDIR\application"
  IfErrors 0 removed
    MessageBox MB_OK|MB_ICONSTOP "Close SourceryOffice and retry uninstalling." /SD IDOK
    SetErrorLevel 1
    Abort
  removed:
  Delete "$SMPROGRAMS\SourceryOffice.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  Delete "$INSTDIR\Uninstall SourceryOffice.exe"
  RMDir "$INSTDIR"
SectionEnd
