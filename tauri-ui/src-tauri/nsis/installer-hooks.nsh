!macro NSIS_HOOK_POSTINSTALL
  CreateShortCut "$DESKTOP\OneSync.lnk" "$INSTDIR\OneSync.exe" "" "$INSTDIR\OneSync.exe" 0 "" "" "OneSync"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Use Tauri's explicit uninstall choice and never clear data during an update.
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    Push $0
    ClearErrors
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --uninstall-delete-onesync-data' $0
    ${If} ${Errors}
    ${OrIf} $0 != 0
      Pop $0
      MessageBox MB_OK|MB_ICONSTOP "OneSync could not safely delete your data. Close OneSync and run the uninstaller again from your Windows account. To keep your data, uncheck the option to delete it." /SD IDOK
      SetErrorLevel 2
      Abort
    ${EndIf}
    Pop $0
  ${EndIf}
  Delete "$DESKTOP\OneSync.lnk"
!macroend
