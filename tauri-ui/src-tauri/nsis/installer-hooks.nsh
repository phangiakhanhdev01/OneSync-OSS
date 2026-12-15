!macro NSIS_HOOK_POSTINSTALL
  CreateShortCut "$DESKTOP\OneSync.lnk" "$INSTDIR\OneSync.exe" "" "$INSTDIR\OneSync.exe" 0 "" "" "OneSync"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$DESKTOP\OneSync.lnk"
!macroend
