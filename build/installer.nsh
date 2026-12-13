; Lo que el Setup de Orquesta añade a la plantilla NSIS de electron-builder (app-builder-lib/templates/nsis/).
; Lo incluye electron-builder.yml (nsis.include). makensis lo lee como UTF-8 y con -WX: un aviso rompe la compilación.

; Al instalar:
; - Orquesta.exe es el electron.exe oficial sin modificar (build/afterPack.cjs) y la plantilla saca de él el icono de
;   los accesos: el de Electron. Los que acaba de crear o de conservar se rehacen con el de Orquesta
;   (resources\icon.ico) y el mismo AppUserModelID. Si el usuario borró uno, no se vuelve a crear.
; - La plantilla deja una copia del instalador (unos 100 MB) en %LOCALAPPDATA%\orquesta-updater para las
;   actualizaciones diferenciales de electron-updater, que Orquesta no usa: se actualiza con el ZIP.
!macro customInstall
  ${if} ${FileExists} "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\resources\icon.ico" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endIf}
  ${if} ${FileExists} "$newDesktopLink"
    CreateShortCut "$newDesktopLink" "$appExe" "" "$INSTDIR\resources\icon.ico" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${endIf}
  !ifdef APP_INSTALLER_STORE_FILE
    Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
    Push $R0
    ${StdUtils.GetParentPath} $R0 "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
    RMDir $R0
    Pop $R0
  !endif
  ClearErrors
!macroend

; Al desinstalar del todo (no cuando el Setup de otra versión sustituye a este): fuera el arranque con Windows del
; anfitrión, si es el de esta carpeta. Lo escribe la app con app.setLoginItemSettings (src/main/host/autostart/
; windows.ts): «"<carpeta>\Orquesta.exe" --host ...». Si se vuelve a instalar, la app lo registra otra vez al abrirse
; si sigue activado en sus ajustes.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Orquesta (anfitrión)"
    StrCpy $1 "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\""
    StrLen $2 $1
    StrCpy $3 $0 $2
    ${if} $3 == $1
    ${orIf} $0 == "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Orquesta (anfitrión)"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Orquesta (anfitrión)"
    ${endIf}
    ClearErrors
  ${endIf}
!macroend
