; 资源管理器「用 Folio 打开」文件夹（v2.1，2026-12-04）
; 安装期写 HKCU；卸载在 POSTUNINSTALL 执行——此时 CheckIfAppIsRunning 已通过，
; 用户取消关闭应用不会先丢菜单。command 值比较避免误删便携版覆盖的键。

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\Directory\shell\Folio.OpenFolder" "" "用 Folio 打开"
  WriteRegStr HKCU "Software\Classes\Directory\shell\Folio.OpenFolder" "Icon" '"$INSTDIR\folio-app.exe",0'
  WriteRegStr HKCU "Software\Classes\Directory\shell\Folio.OpenFolder\command" "" '"$INSTDIR\folio-app.exe" "%1"'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ReadRegStr $0 HKCU "Software\Classes\Directory\shell\Folio.OpenFolder\command" ""
  StrCmp $0 '"$INSTDIR\folio-app.exe" "%1"' 0 +2
    DeleteRegKey HKCU "Software\Classes\Directory\shell\Folio.OpenFolder"
!macroend