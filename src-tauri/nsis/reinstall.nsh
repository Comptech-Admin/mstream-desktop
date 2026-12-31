; Custom page shown only when an older or same-version install is found.
;
; The page gives two clear choices:
;   1. Update: install this version over the existing one and keep settings.
;   2. Uninstall: run the uninstaller, then close this installer.
;
; Used by `installer.nsi` with `Page custom PageReinstall PageLeaveReinstall`.
; `installer.nsi` also calls `FindWixInstall` from `.onInit`.

Var ReinstallPageCheck
Var ReinstallMessage
Var ReinstallFirstOptionText
Var ReinstallSecondOptionText
Var ReinstallDialog
Var ReinstallLabel
Var ReinstallFirstOption
Var ReinstallSecondOption
Var ReinstallSelection

Var WixSearchIndex
Var WixSearchKey
Var WixDisplayName
Var WixPublisher
Var WixUninstallString
Var WixMsiexecOffset
Var WixSearchResult

Var ExistingUninstallKeyValue
Var ExistingUninstallString

Var UninstallCommand
Var UninstallExitCode

; Finds a previous WiX installation (old installer type), if any.
Function FindWixInstall
  StrCpy $WixSearchResult ""
  StrCpy $WixSearchIndex 0
  wix_loop:
    EnumRegKey $WixSearchKey HKLM "${WINDOWSUNINSTKEY}" $WixSearchIndex
    StrCmp $WixSearchKey "" wix_loop_done
    IntOp $WixSearchIndex $WixSearchIndex + 1
    ReadRegStr $WixDisplayName HKLM "${WINDOWSUNINSTKEY}\$WixSearchKey" "DisplayName"
    ReadRegStr $WixPublisher HKLM "${WINDOWSUNINSTKEY}\$WixSearchKey" "Publisher"
    StrCmp "$WixDisplayName$WixPublisher" "${PRODUCTNAME}${MANUFACTURER}" 0 wix_loop
    ReadRegStr $WixUninstallString HKLM "${WINDOWSUNINSTKEY}\$WixSearchKey" "UninstallString"
    ${StrCase} $WixUninstallString $WixUninstallString "L"
    ${StrLoc} $WixMsiexecOffset $WixUninstallString "msiexec" ">"
    StrCmp $WixMsiexecOffset 0 0 wix_loop_done
    StrCpy $WixSearchResult "${WINDOWSUNINSTKEY}\$WixSearchKey"
  wix_loop_done:
FunctionEnd

Function PageReinstall
  Call FindWixInstall
  ${If} $WixSearchResult != ""
    StrCpy $WixUninstallKey "$WixSearchResult"
    Goto compare_version
  ${EndIf}

  ; No previous install? Skip this page.
  ReadRegStr $ExistingUninstallKeyValue SHCTX "${UNINSTKEY}" ""
  ReadRegStr $ExistingUninstallString SHCTX "${UNINSTKEY}" "UninstallString"
  ${IfThen} "$ExistingUninstallKeyValue$ExistingUninstallString" == "" ${|} Abort ${|}

  compare_version:
  StrCpy $ExistingVersion ""
  ${If} $WixUninstallKey != ""
    ReadRegStr $ExistingVersion HKLM "$WixUninstallKey" "DisplayVersion"
  ${Else}
    ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${EndIf}

  nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
  Pop $VersionCompareResult

  ; Default choice is Update, so pressing Enter is safe.
  StrCpy $ReinstallPageCheck 1
  StrCpy $ReinstallFirstOptionText "Update ${PRODUCTNAME} to version ${VERSION} (keep settings)"
  StrCpy $ReinstallSecondOptionText "Uninstall ${PRODUCTNAME}"

  ${If} $ExistingVersion == ""
    StrCpy $ReinstallMessage "${PRODUCTNAME} is already installed on this computer. Choose Update to install version ${VERSION} and keep your settings. Choose Uninstall to remove ${PRODUCTNAME} from this computer."
  ${ElseIf} $VersionCompareResult = 0
    StrCpy $ReinstallMessage "${PRODUCTNAME} $ExistingVersion is already installed. Choose Update to install version ${VERSION} again and keep your settings. Choose Uninstall to remove ${PRODUCTNAME} from this computer."
  ${ElseIf} $VersionCompareResult = 1
    StrCpy $ReinstallMessage "${PRODUCTNAME} $ExistingVersion is already installed. Choose Update to install version ${VERSION} and keep your settings. Choose Uninstall to remove ${PRODUCTNAME} from this computer."
  ${ElseIf} $VersionCompareResult = -1
    StrCpy $ReinstallMessage "${PRODUCTNAME} $ExistingVersion is already installed. This installer has the older version ${VERSION}. Choose Update to replace it with ${VERSION} and keep your settings. Choose Uninstall to remove ${PRODUCTNAME} from this computer."
    StrCpy $ReinstallFirstOptionText "Replace with version ${VERSION} (keep settings)"
  ${Else}
    StrCpy $ReinstallMessage "${PRODUCTNAME} is already installed on this computer. Choose Update to install version ${VERSION} and keep your settings. Choose Uninstall to remove ${PRODUCTNAME} from this computer."
  ${EndIf}

  ; Silent, passive and update installs always update without asking.
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Goto reinst_done
  ${EndIf}

  !insertmacro MUI_HEADER_TEXT "Update or uninstall ${PRODUCTNAME}" "Choose what you want to do, then click Next."

  nsDialogs::Create 1018
  Pop $ReinstallDialog
  ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

  ${NSD_CreateLabel} 0 0 100% 46u $ReinstallMessage
  Pop $ReinstallLabel

  ${NSD_CreateRadioButton} 30u 54u -30u 10u $ReinstallFirstOptionText
  Pop $ReinstallFirstOption
  ${NSD_OnClick} $ReinstallFirstOption PageReinstallUpdateSelection

  ${NSD_CreateRadioButton} 30u 76u -30u 10u $ReinstallSecondOptionText
  Pop $ReinstallSecondOption
  ${NSD_OnClick} $ReinstallSecondOption PageReinstallUpdateSelection

  ${NSD_Check} $ReinstallFirstOption
  ${NSD_SetFocus} $ReinstallFirstOption
  nsDialogs::Show
  reinst_done:
FunctionEnd

Function PageReinstallUpdateSelection
  ${NSD_GetState} $ReinstallFirstOption $ReinstallSelection
  ${If} $ReinstallSelection == ${BST_CHECKED}
    StrCpy $ReinstallPageCheck 1
  ${Else}
    StrCpy $ReinstallPageCheck 2
  ${EndIf}
FunctionEnd

Function PageLeaveReinstall
  ; Update mode, passive mode and silent installs always update.
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Goto reinst_done
  ${EndIf}

  ; Update is the first option.
  ${If} $ReinstallPageCheck <> 2
    Goto reinst_done
  ${EndIf}

  ; User chose Uninstall: run the uninstaller, then close this installer.
  HideWindow
  ClearErrors

  ${If} $WixUninstallKey != ""
    ReadRegStr $UninstallCommand HKLM "$WixUninstallKey" "UninstallString"
    ExecWait '$UninstallCommand' $UninstallExitCode
  ${Else}
    Call GetPreviousInstallLocation
    ReadRegStr $UninstallCommand SHCTX "${UNINSTKEY}" "UninstallString"
    StrCpy $UninstallCommand "$UninstallCommand _?=$PreviousInstallDir"
    ExecWait '$UninstallCommand' $UninstallExitCode
  ${EndIf}

  BringToFront

  ${IfThen} ${Errors} ${|} StrCpy $UninstallExitCode 2 ${|} ; ExecWait failed

  ${If} $UninstallExitCode <> 0
  ${OrIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    ; User cancelled the uninstaller? Go back to this page.
    ${If} $WixUninstallKey != ""
    ${AndIf} $UninstallExitCode = 1602
      Abort
    ${EndIf}
    ${If} $UninstallExitCode = 1
      Abort
    ${EndIf}
    MessageBox MB_ICONEXCLAMATION "$(unableToUninstall)"
    Abort
  ${EndIf}

  ; The uninstaller was run in place, so remove what it left behind.
  ${If} $WixUninstallKey == ""
  ${AndIf} $PreviousInstallDir != ""
    Delete "$PreviousInstallDir\uninstall.exe"
    RMDir "$PreviousInstallDir"
  ${EndIf}

  MessageBox MB_OK "${PRODUCTNAME} was uninstalled from this computer."
  Quit

  reinst_done:
FunctionEnd
