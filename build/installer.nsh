!ifndef SHORTCUT_NAME
  !define SHORTCUT_NAME "Software Katalog"
!endif

!ifndef APP_ID
  !define APP_ID "io.github.raptorxilef.softwarekatalogapp"
!endif

!ifndef BUILD_UNINSTALLER
  !include "LogicLib.nsh"
  !include "nsDialogs.nsh"

  Var ShortcutDialog
  Var CheckboxDesktop
  Var CheckboxStartMenu
  Var CreateDesktopShortcut
  Var CreateStartMenuShortcut

  !macro customInit
    ReadRegStr $CreateDesktopShortcut HKCU "Software\SoftwareKatalog" "CreateDesktopShortcut"

    ${If} $CreateDesktopShortcut == ""
      StrCpy $CreateDesktopShortcut "1"
    ${EndIf}

    ReadRegStr $CreateStartMenuShortcut HKCU "Software\SoftwareKatalog" "CreateStartMenuShortcut"

    ${If} $CreateStartMenuShortcut == ""
      StrCpy $CreateStartMenuShortcut "1"
    ${EndIf}
  !macroend

  !macro customPageAfterChangeDir
    Page custom ShortcutsPageCreate ShortcutsPageLeave

    Function ShortcutsPageCreate
      ${If} $LANGUAGE == 1031
        !insertmacro MUI_HEADER_TEXT "Verknüpfungen auswählen" "Lege fest, welche Verknüpfungen für ${SHORTCUT_NAME} erstellt werden sollen."
      ${Else}
        !insertmacro MUI_HEADER_TEXT "Select Shortcuts" "Choose which shortcuts should be created for ${SHORTCUT_NAME}."
      ${EndIf}

      nsDialogs::Create 1018
      Pop $ShortcutDialog

      ${If} $ShortcutDialog == error
        Abort
      ${EndIf}

      ${If} $LANGUAGE == 1031
        ${NSD_CreateLabel} 0 0 100% 24u "Wähle die gewünschten Verknüpfungen aus:"
        Pop $0
        ${NSD_CreateCheckbox} 0 32u 100% 14u "Desktop-Verknüpfung erstellen"
        Pop $CheckboxDesktop
        ${NSD_CreateCheckbox} 0 54u 100% 14u "Startmenü-Verknüpfung erstellen"
        Pop $CheckboxStartMenu
      ${Else}
        ${NSD_CreateLabel} 0 0 100% 24u "Select the shortcuts you want to create:"
        Pop $0
        ${NSD_CreateCheckbox} 0 32u 100% 14u "Create Desktop shortcut"
        Pop $CheckboxDesktop
        ${NSD_CreateCheckbox} 0 54u 100% 14u "Create Start Menu shortcut"
        Pop $CheckboxStartMenu
      ${EndIf}

      ${If} $CreateDesktopShortcut == "1"
        ${NSD_Check} $CheckboxDesktop
      ${EndIf}

      ${If} $CreateStartMenuShortcut == "1"
        ${NSD_Check} $CheckboxStartMenu
      ${EndIf}

      nsDialogs::Show
    FunctionEnd

    Function ShortcutsPageLeave
      ${NSD_GetState} $CheckboxDesktop $0

      ${If} $0 == ${BST_CHECKED}
        StrCpy $CreateDesktopShortcut "1"
      ${Else}
        StrCpy $CreateDesktopShortcut "0"
      ${EndIf}

      ${NSD_GetState} $CheckboxStartMenu $0

      ${If} $0 == ${BST_CHECKED}
        StrCpy $CreateStartMenuShortcut "1"
      ${Else}
        StrCpy $CreateStartMenuShortcut "0"
      ${EndIf}
    FunctionEnd
  !macroend

  !macro customInstall
    WriteRegStr HKCU "Software\SoftwareKatalog" "CreateDesktopShortcut" "$CreateDesktopShortcut"
    WriteRegStr HKCU "Software\SoftwareKatalog" "CreateStartMenuShortcut" "$CreateStartMenuShortcut"

    ; AppUserModelId explizit auf Name & Icon binden
    WriteRegStr SHCTX "Software\Classes\AppUserModelId\${APP_ID}" "DisplayName" "${SHORTCUT_NAME}"
    WriteRegStr SHCTX "Software\Classes\AppUserModelId\${APP_ID}" "IconUri" "$INSTDIR\resources\icon.ico"

    SetOutPath "$INSTDIR"

    ${If} $CreateStartMenuShortcut == "1"
      CreateShortcut "$SMPROGRAMS\${SHORTCUT_NAME}.lnk" "$INSTDIR\${APP_FILENAME}.exe" "" "$INSTDIR\${APP_FILENAME}.exe" 0
      WinShell::SetLnkAUMI "$SMPROGRAMS\${SHORTCUT_NAME}.lnk" "${APP_ID}"
    ${Else}
      WinShell::UninstShortcut "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
      Delete "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
    ${EndIf}

    ${If} $CreateDesktopShortcut == "1"
      CreateShortcut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$INSTDIR\${APP_FILENAME}.exe" "" "$INSTDIR\${APP_FILENAME}.exe" 0
      WinShell::SetLnkAUMI "$DESKTOP\${SHORTCUT_NAME}.lnk" "${APP_ID}"
    ${Else}
      WinShell::UninstShortcut "$DESKTOP\${SHORTCUT_NAME}.lnk"
      Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
    ${EndIf}

    System::Call 'shell32::SHChangeNotify(i 0x00001000, i 0x0005, t "$SMPROGRAMS", p 0)'
    System::Call "shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)"
  !macroend
!endif

!macro customUnInstall
  WinShell::UninstShortcut "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
  Delete "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
  WinShell::UninstShortcut "$DESKTOP\${SHORTCUT_NAME}.lnk"
  Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"

  ; Temporaere Laufzeitdaten und lokalen Icon-Cache entfernen (Nutzerdaten in %APPDATA%\SoftwareKatalog bleiben erhalten)
  RMDir /r "$TEMP\SoftwareKatalog_Data"
  RMDir /r "$LOCALAPPDATA\SoftwareKatalog\icon-cache"
  RMDir "$LOCALAPPDATA\SoftwareKatalog"

  DeleteRegKey SHCTX "Software\Classes\AppUserModelId\${APP_ID}"
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\${APP_ID}"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\${APP_ID}"
  DeleteRegValue HKCU "Software\SoftwareKatalog" "CreateDesktopShortcut"
  DeleteRegValue HKCU "Software\SoftwareKatalog" "CreateStartMenuShortcut"

  System::Call 'shell32::SHChangeNotify(i 0x00001000, i 0x0005, t "$SMPROGRAMS", p 0)'
  System::Call "shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)"
!macroend
