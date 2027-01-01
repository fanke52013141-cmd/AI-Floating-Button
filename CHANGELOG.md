# 更新记录

## 2027-01-01：Agent 安全策略与交互优化

### 新增

- **模型展示**：Agent 输入区底部显示当前选中的模型；名称过长时单行省略，悬停可查看完整名称、来源与模型 ID。未选择时显示「沿用会话模型」。
- **运行中追加消息**：
  - Agent 运行中保留「停止」与「追加发送」两个按钮，追加消息通过 Harness `queue` 模式排队，当前轮次结束后执行。
  - 普通 DeepSeek 网页聊天生成回复期间可以继续输入或选择附件，消息进入本地队列，当前回复结束后按顺序自动提交；切换或新建对话时清空队列。
- Agent 运行状态同时参考历史事件与 Harness 会话行的 `running` 状态，长轮次中不再误隐藏停止按钮。

### 安全与稳定

- **权限策略**：移除发送前自动执行 `/permission danger-full-access` 的逻辑。Float 现在遵循 Harness 会话当前的权限与审批设置，不再自动提升权限或改写 preset。
- **WebView 来源校验**：WebView2 消息桥只接受来自 `https://chat.deepseek.com` 的消息；适配器注入前也校验当前页面 URL。
- **请求生命周期**：适配器上报 `pageId`，页面刷新后自动终止旧的活跃请求；`chat_send` 增加 5 秒未确认看门狗，避免页面未注入适配器时聊天永久卡住。
- **停止取消**：上传中、模式同步中、发送前点击停止都会取消后续提交并清理待上传状态，不再在停止后继续发出消息。
- **图片历史**：修复 Harness 图片块识别（兼容当前 DSH 的 `type: "image"`），Agent 会话中的图片可以正常显示。
- **自动启动**：缺失 `%LOCALAPPDATA%\com.deepseek.float` 时按离线处理，首次运行或目录不存在时也能触发自动启动；前端轮询持续请求自动启动，由后端节流。
- **窗口聚焦**：Tauri capability 增加 `core:window:allow-set-focus`，修复选文件、切换会话后的聚焦恢复静默失败。
- **交互修复**：
  - 修复 `@` / `/` 候选替换在光标位于 token 中间时残留尾串的问题。
  - 模型菜单按 Esc 只关闭菜单，不再同时收起面板。
  - 切换历史对话时清空上一会话的草稿与附件；点击当前会话不会误清。
  - 提示词对话框避免对已打开的 `dialog` 重复调用 `showModal()`。
  - 停止确认在轮次结束后复位；orb 拖动处理 `pointercancel` 与按键释放。
  - 模型配置损坏或格式过旧时自动回退，不再阻塞所有 Agent 发送。
  - busy 操作时关闭引用候选菜单，避免残留未选择的 `@` 文本。

### 测试

- `npm run build`（`tsc --noEmit && vite build`）：通过。
- `cargo test --lib`：2 passed，0 failed，1 ignored（`live_qa` 需要隔离的 Harness 环境）。
- `cargo build --release --features custom-protocol`：通过（链接器仍有资源清单合并警告）。
- 隔离桥接探针验证：发送不执行提权命令、preset 保持 `workspace-write`、图片块可解析、prompt 以 `mode: "queue"` 提交。

### 注意事项

- 旧的自动提权版本可能已经把某些 Harness 会话改成完全权限；升级后请在 Harness 中检查并手动恢复为需要的 preset。
- 当前从 Float 选择模型仍沿用 `sessionController.selectModel` 行为，会同步保存 Harness 的全局默认模型；如需只影响当前会话，后续可改为会话级选择。
- 本仓库根目录的 README 仍包含早期普通聊天版本的安装与功能说明；完整 Agent 使用说明以实际安装目录中的使用文档为准，后续可继续整理。
