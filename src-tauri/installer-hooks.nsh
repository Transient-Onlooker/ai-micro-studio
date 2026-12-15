; AI Micro Studio 沿用旧版可执行文件、应用标识和 Run 值名。
!ifndef AI_MICRO_OLD_NAME
  !define AI_MICRO_OLD_NAME "AI Micro"
!endif
!ifndef AI_MICRO_LEGACY_DIR
  !define AI_MICRO_LEGACY_DIR "$LOCALAPPDATA\Programs\${AI_MICRO_OLD_NAME}"
!endif
!ifndef AI_MICRO_DEFAULT_DIR
  !define AI_MICRO_DEFAULT_DIR "$LOCALAPPDATA\${PRODUCTNAME}"
!endif
!ifndef AI_MICRO_DESKTOP_LINK
  !define AI_MICRO_DESKTOP_LINK "$DESKTOP\${PRODUCTNAME}.lnk"
!endif
!ifndef AI_MICRO_STARTMENU_LINK
  !define AI_MICRO_STARTMENU_LINK "$SMPROGRAMS\${PRODUCTNAME}.lnk"
!endif
!ifndef AI_MICRO_OLD_DESKTOP_LINK
  !define AI_MICRO_OLD_DESKTOP_LINK "$DESKTOP\${AI_MICRO_OLD_NAME}.lnk"
!endif
!ifndef AI_MICRO_OLD_STARTMENU_LINK
  !define AI_MICRO_OLD_STARTMENU_LINK "$SMPROGRAMS\${AI_MICRO_OLD_NAME}.lnk"
!endif
!define AI_MICRO_OLD_UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\${AI_MICRO_OLD_NAME}"
!define AI_MICRO_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
Var AiMicroOldDir

!macro NSIS_HOOK_PREINSTALL
  Push $R0
  Push $R1
  Push $R2
  StrCpy $AiMicroOldDir ""
  ReadRegStr $R0 HKCU "Software\${MANUFACTURER}\${AI_MICRO_OLD_NAME}" ""
  ReadRegStr $R1 HKCU "${AI_MICRO_OLD_UNINSTALL}" "Publisher"
  ReadRegStr $R2 HKCU "${AI_MICRO_OLD_UNINSTALL}" "MainBinaryName"
  ${If} $R0 != ""
  ${AndIf} $R1 == "${MANUFACTURER}"
  ${AndIf} $R2 == "${MAINBINARYNAME}.exe"
  ${AndIf} ${FileExists} "$R0\${MAINBINARYNAME}.exe"
    ReadRegStr $R1 HKCU "${AI_MICRO_OLD_UNINSTALL}" "InstallLocation"
    ReadRegStr $R2 HKCU "${AI_MICRO_OLD_UNINSTALL}" "UninstallString"
    ${If} $R1 == '"$R0"'
    ${AndIf} $R2 == '"$R0\uninstall.exe"'
      StrCpy $AiMicroOldDir $R0
    ${EndIf}
  ${EndIf}

  ; 显式 /D 和手动选择的自定义目录优先。更新旧安装时复用原目录。
  System::Call 'kernel32::GetCommandLineW() w.s'
  Pop $R0
  ClearErrors
  ${GetOptions} $R0 "/D=" $R1
  ${If} ${Errors}
  ${AndIf} $INSTDIR == "${AI_MICRO_DEFAULT_DIR}"
    ReadRegStr $R2 HKCU "${MANUPRODUCTKEY}" ""
    ${If} $R2 == ""
      ${If} $AiMicroOldDir != ""
        StrCpy $INSTDIR $AiMicroOldDir
      ${ElseIf} $UpdateMode = 1
      ${AndIf} ${FileExists} "${AI_MICRO_LEGACY_DIR}\${MAINBINARYNAME}.exe"
        StrCpy $INSTDIR "${AI_MICRO_LEGACY_DIR}"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $R2
  Pop $R1
  Pop $R0
  SetOutPath $INSTDIR
!macroend

!macro AiMicroMigrateShortcut oldLink newLink
  ; 旧名称的快捷方式只有目标确认属于本次安装时才迁移。
  ${If} ${FileExists} "${oldLink}"
    !insertmacro IsShortcutTarget "${oldLink}" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $R0
    ${If} $R0 = 1
      ${If} ${FileExists} "${newLink}"
        !insertmacro IsShortcutTarget "${newLink}" "$INSTDIR\${MAINBINARYNAME}.exe"
        Pop $R0
        ${If} $R0 = 1
          Delete "${oldLink}"
        ${EndIf}
      ${Else}
        Rename "${oldLink}" "${newLink}"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ; 兼容很早版本遗留的默认安装路径，保留用户自行删除或另作他用的入口。
  ${If} $UpdateMode = 1
  ${AndIf} ${FileExists} "${newLink}"
    !insertmacro IsShortcutTarget "${newLink}" "${AI_MICRO_DEFAULT_DIR}\${MAINBINARYNAME}.exe"
    Pop $R0
    ${If} $R0 = 1
      !insertmacro SetShortcutTarget "${newLink}" "$INSTDIR\${MAINBINARYNAME}.exe"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Push $R0
  Push $R1
  !insertmacro AiMicroMigrateShortcut "${AI_MICRO_OLD_DESKTOP_LINK}" "${AI_MICRO_DESKTOP_LINK}"
  !insertmacro AiMicroMigrateShortcut "${AI_MICRO_OLD_STARTMENU_LINK}" "${AI_MICRO_STARTMENU_LINK}"
  ${If} $UpdateMode = 1
    ReadRegStr $R0 HKCU "${AI_MICRO_RUN_KEY}" "${AI_MICRO_OLD_NAME}"
    ${If} $R0 == '"$INSTDIR\${MAINBINARYNAME}.exe"'
      WriteRegStr HKCU "${AI_MICRO_RUN_KEY}" "${AI_MICRO_OLD_NAME}" '"$INSTDIR\${MAINBINARYNAME}.exe" --background'
    ${EndIf}
  ${EndIf}
  ; 新卸载登记已写入同一目录后才移除旧登记。保留配置及其他目录的安装。
  ReadRegStr $R0 HKCU "${UNINSTKEY}" "InstallLocation"
  ReadRegStr $R1 HKCU "${UNINSTKEY}" "MainBinaryName"
  ${If} $AiMicroOldDir == $INSTDIR
  ${AndIf} $R0 == '"$INSTDIR"'
  ${AndIf} $R1 == "${MAINBINARYNAME}.exe"
    DeleteRegKey HKCU "${AI_MICRO_OLD_UNINSTALL}"
    DeleteRegValue HKCU "Software\${MANUFACTURER}\${AI_MICRO_OLD_NAME}" ""
    DeleteRegKey /ifempty HKCU "Software\${MANUFACTURER}\${AI_MICRO_OLD_NAME}"
  ${EndIf}
  ClearErrors
  Pop $R1
  Pop $R0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Push $R0
  ${If} $UpdateMode <> 1
    ReadRegStr $R0 HKCU "${AI_MICRO_RUN_KEY}" "${AI_MICRO_OLD_NAME}"
    ${If} $R0 == '"$INSTDIR\${MAINBINARYNAME}.exe" --background'
    ${OrIf} $R0 == '"$INSTDIR\${MAINBINARYNAME}.exe"'
      DeleteRegValue HKCU "${AI_MICRO_RUN_KEY}" "${AI_MICRO_OLD_NAME}"
    ${EndIf}
  ${EndIf}
  Pop $R0
!macroend
