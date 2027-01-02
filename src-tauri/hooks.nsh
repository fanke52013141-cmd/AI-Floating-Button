!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIfNot} ${Silent}
    MessageBox MB_YESNO "同时移除 Float 的 Harness 连接插件和已记住的绑定？请先关闭全部悬浮窗。" IDNO dsf_done
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --detach-harness' $0
    ${If} $0 != 0
      MessageBox MB_OK "插件暂未移除。请关闭悬浮窗并检查 Harness 配置后重试。"
      Abort
    ${EndIf}
    dsf_done:
  ${EndIf}
!macroend
