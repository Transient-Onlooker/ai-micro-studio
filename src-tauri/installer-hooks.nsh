; 旧客户端不传 /D；仅在更新模式下兼容早期 Programs 安装位置。
; 新客户端显式传 /D 后始终尊重其当前目录。
!ifndef AI_MICRO_LEGACY_DIR
  !define AI_MICRO_LEGACY_DIR "$LOCALAPPDATA\Programs\${PRODUCTNAME}"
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
!macro NSIS_HOOK_PREINSTALL
  Push $R0
  Push $R1
  ${If} $UpdateMode = 1
    System::Call 'kernel32::GetCommandLineW() w.s'
    Pop $R0
    ClearErrors
    ${GetOptions} $R0 "/D=" $R1
    ${If} ${Errors}
      ${If} $INSTDIR == "${AI_MICRO_DEFAULT_DIR}"
      ${AndIf} ${FileExists} "${AI_MICRO_LEGACY_DIR}\${MAINBINARYNAME}.exe"
        StrCpy $INSTDIR "${AI_MICRO_LEGACY_DIR}"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $R1
  Pop $R0
  ; Tauri 在调用此钩子前已经 SetOutPath，目录纠正后必须同步文件输出位置。
  SetOutPath $INSTDIR
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Push $R0
  ${If} $UpdateMode = 1
    ; 只修复已存在的本产品入口，不新增用户删除的快捷方式。
    ${If} ${FileExists} "${AI_MICRO_DESKTOP_LINK}"
      !insertmacro SetShortcutTarget "${AI_MICRO_DESKTOP_LINK}" "$INSTDIR\${MAINBINARYNAME}.exe"
    ${EndIf}
    ${If} ${FileExists} "${AI_MICRO_STARTMENU_LINK}"
      !insertmacro SetShortcutTarget "${AI_MICRO_STARTMENU_LINK}" "$INSTDIR\${MAINBINARYNAME}.exe"
    ${EndIf}
    ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
    ${If} $R0 != ""
      WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --background'
    ${EndIf}
  ${EndIf}
  Pop $R0
!macroend
