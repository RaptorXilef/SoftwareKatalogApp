!ifndef SHORTCUT_NAME
  !define SHORTCUT_NAME "Software Katalog"
!endif

!ifndef APP_ID
  !define APP_ID "io.github.raptorxilef.softwarekatalogapp"
!endif

; Zuverlaessige Erkennung & zweistufiges Beenden laufender Instanzen (auch im Tray-Hibernate)
!macro customCheckAppRunning
  !define SK_CHK_ID ${__LINE__}
  Push $R0
  Push $R1
  Push $R2
  Push $R3

  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
  ${If} $R0 == 0
    ; Passive Vorab-Warteschleife (~2 Sekunden in 250ms-Schritten):
    ; Gibt einer per "Jetzt updaten" gerade schliessenden App Zeit, ruhig ohne Dialog oder taskkill zu beenden.
    StrCpy $R1 0
    sk_prewait_${SK_CHK_ID}:
      ${If} $R1 >= 8
        Goto sk_still_running_${SK_CHK_ID}
      ${EndIf}
      Sleep 250
      IntOp $R1 $R1 + 1
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${If} $R0 != 0
        Goto sk_wait_locks_${SK_CHK_ID}
      ${EndIf}
      Goto sk_prewait_${SK_CHK_ID}

    sk_still_running_${SK_CHK_ID}:
    IfSilent sk_close_app_${SK_CHK_ID} 0
    ${If} $LANGUAGE == ${LANG_GERMAN}
      StrCpy $R1 "${PRODUCT_NAME} läuft derzeit noch (ggf. im Infobereich/Tray).$\r$\n$\r$\nKlicken Sie auf OK, um die Anwendung automatisch zu beenden und die Aktualisierung fortzusetzen, oder auf Abbrechen."
    ${Else}
      StrCpy $R1 "${PRODUCT_NAME} is currently running (possibly in the system tray).$\r$\n$\r$\nClick OK to close the application automatically and continue the update, or Cancel."
    ${EndIf}
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$R1" /SD IDOK IDOK sk_close_app_${SK_CHK_ID}
    ${nsProcess::Unload}
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
    Quit

    sk_close_app_${SK_CHK_ID}:
    ${If} $LANGUAGE == ${LANG_GERMAN}
      DetailPrint "Laufende Anwendung ${PRODUCT_NAME} wird beendet..."
    ${Else}
      DetailPrint "Closing running ${PRODUCT_NAME}..."
    ${EndIf}

    ; Stufe 1 (Graceful): Installierte App mit --quit sauber beenden (funktioniert auch im Tray-Hibernate)
    StrCpy $R2 ""
    ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      StrCpy $R2 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${ElseIf} $perUserInstallationFolder != ""
      ${If} ${FileExists} "$perUserInstallationFolder\${APP_EXECUTABLE_FILENAME}"
        StrCpy $R2 "$perUserInstallationFolder\${APP_EXECUTABLE_FILENAME}"
      ${EndIf}
    ${EndIf}
    ${If} $R2 == ""
      ${If} $perMachineInstallationFolder != ""
        ${If} ${FileExists} "$perMachineInstallationFolder\${APP_EXECUTABLE_FILENAME}"
          StrCpy $R2 "$perMachineInstallationFolder\${APP_EXECUTABLE_FILENAME}"
        ${EndIf}
      ${EndIf}
    ${EndIf}

    ${If} $R2 != ""
      nsExec::Exec '"$R2" --quit'
      Pop $R3
    ${EndIf}

    ; Zusaetzliches sanftes Beenden per taskkill ohne /F, falls Prozess noch laeuft
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 == 0
      nsExec::Exec '"$SYSDIR\taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}"'
      Pop $R3
    ${EndIf}

    ; Warteschleife Stufe 1 (~5 Sekunden in 250ms-Schritten)
    StrCpy $R1 0
    sk_wait_graceful_${SK_CHK_ID}:
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${If} $R0 != 0
        Goto sk_wait_locks_${SK_CHK_ID}
      ${EndIf}
      ${If} $R1 >= 20
        Goto sk_force_kill_${SK_CHK_ID}
      ${EndIf}
      Sleep 250
      IntOp $R1 $R1 + 1
      Goto sk_wait_graceful_${SK_CHK_ID}

    ; Stufe 2 (Fallback): Erzwingendes Beenden inklusive Kindprozessen (/F /T)
    sk_force_kill_${SK_CHK_ID}:
    nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}" /T'
    Pop $R3

    ; Warteschleife Stufe 2 (~3 Sekunden in 250ms-Schritten)
    StrCpy $R1 0
    sk_wait_force_${SK_CHK_ID}:
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${If} $R0 != 0
        Goto sk_wait_locks_${SK_CHK_ID}
      ${EndIf}
      ${If} $R1 >= 12
        Goto sk_cannot_close_${SK_CHK_ID}
      ${EndIf}
      Sleep 250
      IntOp $R1 $R1 + 1
      Goto sk_wait_force_${SK_CHK_ID}

    ; Admin-Sonderfall: Prozess laeuft weiterhin (z. B. App als Admin, Setup als Standardnutzer)
    sk_cannot_close_${SK_CHK_ID}:
    IfSilent sk_abort_running_${SK_CHK_ID} 0
    ${If} $LANGUAGE == ${LANG_GERMAN}
      StrCpy $R1 "${PRODUCT_NAME} konnte nicht automatisch beendet werden (z. B. wenn die App mit Administratorrechten läuft).$\r$\n$\r$\nBitte beenden Sie ${PRODUCT_NAME} manuell über das Tray-Icon (Rechtsklick -> Beenden) und starten Sie das Setup erneut."
    ${Else}
      StrCpy $R1 "${PRODUCT_NAME} could not be closed automatically (for example if it is running as administrator).$\r$\n$\r$\nPlease close ${PRODUCT_NAME} manually via the system tray icon (Right-click -> Quit completely) and run Setup again."
    ${EndIf}
    MessageBox MB_OK|MB_ICONSTOP "$R1"
    sk_abort_running_${SK_CHK_ID}:
    ${nsProcess::Unload}
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
    SetErrorLevel 1
    Quit

    ; Kurze Nachlaufpause, damit Windows alle Datei-Locks (EXE/DLL/ASAR) sicher freigibt
    sk_wait_locks_${SK_CHK_ID}:
    Sleep 500
  ${EndIf}

  ${nsProcess::Unload}
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  !undef SK_CHK_ID
!macroend

!ifndef BUILD_UNINSTALLER
  !include "LogicLib.nsh"
  !include "nsDialogs.nsh"

  Var ShortcutDialog
  Var CheckboxDesktop
  Var CheckboxStartMenu
  Var CreateDesktopShortcut
  Var CreateStartMenuShortcut

  !macro customInit
    ; Pruefe laufende App direkt beim Start (fuer Per-User / Admin) sowie in der erhoehten UAC-Inner-Instanz,
    ; da electron-builders installSection.nsh CHECK_APP_RUNNING bei UAC_IsInnerInstance ueberspringt.
    ${If} ${UAC_IsInnerInstance}
    ${OrIf} ${UAC_IsAdmin}
    ${OrIf} $hasPerMachineInstallation != "1"
      !insertmacro customCheckAppRunning
    ${EndIf}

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

!ifdef BUILD_UNINSTALLER
  !include "LogicLib.nsh"
  !include "nsDialogs.nsh"

  Var UnUserDataDialog
  Var UnCheckboxDeleteUserData
  Var DeleteUserData

  !macro customUnInit
    StrCpy $DeleteUserData "0"
    ClearErrors
    ${GetParameters} $R0
    ${GetOptions} $R0 "--delete-app-data" $R1

    ${IfNot} ${Errors}
      StrCpy $DeleteUserData "1"
    ${EndIf}
  !macroend

  !macro customUnWelcomePage
    !insertmacro MUI_UNPAGE_WELCOME
    UninstPage custom un.UserDataPageCreate un.UserDataPageLeave

    Function un.UserDataPageCreate
      ${If} $LANGUAGE == 1031
        !insertmacro MUI_HEADER_TEXT "Benutzerdaten" "Lege fest, ob deine persönlichen Einstellungen und Daten erhalten bleiben sollen."
      ${Else}
        !insertmacro MUI_HEADER_TEXT "User Data" "Choose whether to keep your personal settings and data."
      ${EndIf}

      nsDialogs::Create 1018
      Pop $UnUserDataDialog

      ${If} $UnUserDataDialog == error
        Abort
      ${EndIf}

      ${If} $LANGUAGE == 1031
        ${NSD_CreateLabel} 0 0 100% 34u "Standardmäßig bleiben deine Einstellungen, Favoriten und Benutzerdaten in %APPDATA%\SoftwareKatalog erhalten und werden bei einer Neuinstallation automatisch wiederhergestellt."
        Pop $0
        ${NSD_CreateCheckbox} 0 42u 100% 16u "Alle Benutzerdaten und gesicherten Einstellungen ebenfalls löschen"
        Pop $UnCheckboxDeleteUserData
      ${Else}
        ${NSD_CreateLabel} 0 0 100% 34u "By default, your settings, favorites, and user data in %APPDATA%\SoftwareKatalog are kept and automatically restored if you reinstall later."
        Pop $0
        ${NSD_CreateCheckbox} 0 42u 100% 16u "Also delete all user data and backed-up settings"
        Pop $UnCheckboxDeleteUserData
      ${EndIf}

      ${If} $DeleteUserData == "1"
        ${NSD_Check} $UnCheckboxDeleteUserData
      ${EndIf}

      nsDialogs::Show
    FunctionEnd

    Function un.UserDataPageLeave
      ${NSD_GetState} $UnCheckboxDeleteUserData $0

      ${If} $0 == ${BST_CHECKED}
        StrCpy $DeleteUserData "1"
      ${Else}
        StrCpy $DeleteUserData "0"
      ${EndIf}
    FunctionEnd
  !macroend

  !macro customUnInstall
    WinShell::UninstShortcut "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
    Delete "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
    WinShell::UninstShortcut "$DESKTOP\${SHORTCUT_NAME}.lnk"
    Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"

    ${IfNot} ${isUpdated}
      ${If} $installMode == "all"
        SetShellVarContext current
      ${EndIf}

      ; Temporaere Laufzeitdaten und lokalen Icon-Cache immer aufraeumen
      RMDir /r "$TEMP\SoftwareKatalog_Data"
      RMDir /r "$LOCALAPPDATA\SoftwareKatalog\icon-cache"
      RMDir "$LOCALAPPDATA\SoftwareKatalog"

      ${If} $DeleteUserData == "1"
        ; Benutzerdaten & Electron-Profil auf Wunsch komplett entfernen
        RMDir /r "$APPDATA\SoftwareKatalog"
        RMDir /r "$APPDATA\${APP_FILENAME}"
        RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
        RMDir /r "$LOCALAPPDATA\SoftwareKatalog"
      ${Else}
        ; Einstellungen aus $INSTDIR\data vor dem Loeschen als Backup in %APPDATA%\SoftwareKatalog\data-backup sichern
        ${If} ${FileExists} "$INSTDIR\data\*.*"
          CreateDirectory "$APPDATA\SoftwareKatalog\data-backup"
          CopyFiles /SILENT /FILESONLY "$INSTDIR\data\*.*" "$APPDATA\SoftwareKatalog\data-backup"
        ${EndIf}

        ${If} ${FileExists} "$INSTDIR\data\locales\*.*"
          CreateDirectory "$APPDATA\SoftwareKatalog\data-backup\locales"
          CopyFiles /SILENT "$INSTDIR\data\locales\*.*" "$APPDATA\SoftwareKatalog\data-backup\locales"
        ${EndIf}
      ${EndIf}

      ${If} $installMode == "all"
        SetShellVarContext all

        ${If} $DeleteUserData == "1"
          ; Bei System-Installation ggf. auch ProgramData\SoftwareKatalog entfernen
          RMDir /r "$APPDATA\SoftwareKatalog"
        ${EndIf}
      ${EndIf}

      DeleteRegKey SHCTX "Software\Classes\AppUserModelId\${APP_ID}"
      DeleteRegKey HKCU "Software\Classes\AppUserModelId\${APP_ID}"
      DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\${APP_ID}"
      DeleteRegValue HKCU "Software\SoftwareKatalog" "CreateDesktopShortcut"
      DeleteRegValue HKCU "Software\SoftwareKatalog" "CreateStartMenuShortcut"

      ${If} $DeleteUserData == "1"
        DeleteRegKey HKCU "Software\SoftwareKatalog"
      ${EndIf}
    ${EndIf}

    System::Call 'shell32::SHChangeNotify(i 0x00001000, i 0x0005, t "$SMPROGRAMS", p 0)'
    System::Call "shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)"
  !macroend
!endif
