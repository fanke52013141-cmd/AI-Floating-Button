# DeepSeek Float（DeepSeek 桌面悬浮助手）

在 Windows 桌面上常驻一个透明背景的「鲸鱼娘」悬浮球，点一下或按 `Ctrl+Alt+H`，就地唤起一个紧凑聊天面板，直接复用浏览器里已登录的 DeepSeek 网页端能力，获得和网页端一致的流式回复速度。

![主面板预览](preview/主面板.png)

## 直接使用

解压 `release/DeepSeek-Float-0.1.0-win-x64.zip` 后，双击运行 `deepseek-float.exe`（需保证 `WebView2Loader.dll` 与它在同一目录）。

- 系统要求：Windows 10/11 x64，已安装 Microsoft Edge WebView2 Runtime（Windows 11 通常自带），可访问 `chat.deepseek.com`。
- 首次运行会自动弹出 DeepSeek 网页登录窗口，登录一次即可；登录状态保存在本机独立 WebView2 数据目录，后续直接复用。
- 悬浮球默认停靠在主屏右下角、任务栏上方。

## 操作说明

| 操作 | 效果 |
| --- | --- |
| 单击悬浮球 | 展开聊天面板（右下角锚点放大 + 淡入动效） |
| 按 `Ctrl+Alt+H` | 全局快捷键：面板与悬浮球之间丝滑切换（展开淡入、收起淡出后缩回悬浮球） |
| 点击面板以外区域 / 按 `Esc` | 自动收起并回到右下角悬浮球；选择本地文档、切换历史对话期间不会被误收起 |
| 按住标题栏拖动 | 移动悬浮弹窗到任意位置；拖动期间屏蔽失焦自动收起 |
| 标题栏「对话历史」（三横线图标，位于「添加对话」右侧） | 打开「对话历史」抽屉，查看 DeepSeek 账号的历史会话、标记当前对话，点击即可切换并载入消息（不显示对话数量与底部统计文字） |
| 输入文字后按 `Enter` | 发送消息；`Shift+Enter` 换行（界面不展示底部提示） |
| 点击输入区回形针 | 打开系统文件选择器，选择文档后随问题一起发送给 DeepSeek 网页端 |
| 点击输入区脑形图标（深度思考） | 开/关深度思考，实时同步 DeepSeek 网页端；悬停显示当前状态 |
| 点击输入区地球图标（联网搜索） | 开/关联网搜索，实时同步 DeepSeek 网页端；悬停显示当前状态 |
| 标题栏「添加对话」（`+`，标题栏第一个按钮） | 在 DeepSeek 网页端新建对话 |
| 标题栏 ↗ | 在系统浏览器中打开 DeepSeek 网页端 |
| 标题栏波形 | 打开诊断信息（排查连接/页面结构问题用） |
| 标题栏 `−` | 收起为悬浮球 |
| 标题栏电源 | 退出程序 |

## 已实现与验证（真实环境）

- 真实 `chat.deepseek.com` 登录态复用、文字发送与流式增量回复（含思考过程折叠展示）。
- 「深度思考」「联网搜索」为底部两个图标按钮（开启态为金色渐变实心、关闭态为白底暖金描边），与网页端状态双向同步；每次启动默认关闭深度思考、开启联网搜索。
- 文档上传闭环：真实系统文件选择器 → 附件条显示 → DeepSeek 上传解析 → 流式回答（实测上传 `dsf-test-doc.txt` 后回答出文档内项目代号「蓝鲸-2026」）。
- 全局快捷键 `Ctrl+Alt+H` 展开/收起、失焦自动收起、右下角停靠；收起前先播放 130ms 淡出缩小动效，窗口缩回时悬浮球弹入，不再闪烁。
- 暖黄色聊天面板（整体主题由浅紫切换为奶油暖黄）：圆角奶油黄面板（无外边框、无外层阴影，窗口四周完全透明、只显示圆角面板本体）、蜂蜜黄渐变标题栏（高度 47px，约为早期 78px 头部的 3/5：鲸鱼娘 Logo + 分隔线 + DeepSeek 与右侧绿色连接状态圆点 + 六个线性图标：添加对话、对话历史、打开网页、诊断、收起、退出）、暖黄渐变用户气泡、带金色圆框鲸鱼头像的助手消息、纯文字可展开「深度思考过程」、输入框右上角暖黄鲸鱼娘与金色漂浮小气泡、输入区左下角两个模式图标按钮（开启态金色实心、关闭态白底暖金描边）与圆形金色纸飞机发送按钮。
- 暖黄色鲸鱼娘毛绒造型 Logo：悬浮球、标题栏、头像、欢迎页、应用图标与桌面图标统一使用暖黄配色（原薰衣草色素材已整体转为奶油暖黄）；鼻尖「呼噜泡」围绕鼻尖连接点做 2.2s 呼吸式忽大忽小动画（0.48×↔1.32×），透明背景、无悬浮提示语。
- 对话历史：读取 DeepSeek 网页端真实历史会话（实测 100 条），当前对话高亮并带「当前」标记；点击任意对话后，隐藏网页端切换线程，面板同步载入该对话的历史用户/助手消息并保持展开，不再因切换失焦而缩回悬浮球。抽屉标题右侧不显示对话数量，底部不显示「共 N 条对话」统计文字。
- 界面精简：标题栏顺序为「添加对话」在前、「对话历史」在后；聊天区「回到底部」改为纯向下箭头圆形图标按钮，不显示文字。
- 弹窗拖动：标题栏按下时显式调用 `startDragging()` 并在拖动期间屏蔽失焦自动收起，实测真实鼠标拖动可移动窗口且保持展开。
- 已移除欢迎副标题与底部输入提示。
- release 版独立运行（内嵌前端，无 Vite/控制台窗口），支持 Win32 运行环境。

## 文件结构

```
deepseek-float/
├─ src/                     前端界面（React + TypeScript + Vite）
│  ├─ App.tsx               面板、气泡、动效、失焦收起、快捷键事件
│  ├─ styles.css            透明悬浮球与面板动效样式
│  └─ types.ts
├─ src-tauri/               Tauri 2 / Rust 后端
│  ├─ src/lib.rs            窗口几何、停靠、全局热键、文档选择、命令
│  ├─ src/bridge.rs         与 WebView2 DeepSeek 窗口的 JS 桥
│  ├─ src/adapter.js        DeepSeek 网页端适配脚本（发送/流式/模式/附件）
│  ├─ tauri.conf.json
│  └─ Cargo.toml
├─ public/
│  ├─ whale-body.png        鲸鱼娘底图（已去除呼噜泡，透明背景）
│  ├─ whale-bubble.png      独立呼噜泡图层（用于呼吸缩放动画）
│  └─ whale-logo.png        静态合成版 Logo
├─ app-icon.png             应用图标源文件（1024，薰衣草蓝鲸女孩）
├─ preview/                 实机预览截图与呼噜泡动画 GIF
└─ README.md
```

## 从源码构建

环境：Node.js 18+、Rust GNU 工具链（`stable-x86_64-pc-windows-gnu`）与 MinGW-w64 GCC（把下面的 `<MinGW-w64 bin 目录>` 换成本机 MinGW 的 `bin` 路径）。

```powershell
cd deepseek-float
npm install
npm run build

$env:PATH = "<MinGW-w64 bin 目录>;$env:PATH"
cd src-tauri
cargo +stable-x86_64-pc-windows-gnu build --release --features custom-protocol
# 产物：src-tauri\target\release\deepseek-float.exe（同目录复制 WebView2Loader.dll）
```

说明：`custom-protocol` 特性让 release 版内嵌 `dist` 前端资源，独立运行不依赖 Vite；调试构建仍加载 `http://127.0.0.1:1420`，需先运行 `npm run dev`。

## 数据与排查

- 窗口位置：`%APPDATA%\com.deepseek.float\window.json`
- 运行日志：`%LOCALAPPDATA%\com.deepseek.float\dsf.log`
- DeepSeek 登录态：`%LOCALAPPDATA%\com.deepseek.float\webview2-deepseek\`
- 诊断信息：点击面板标题栏波形按钮，生成 `%LOCALAPPDATA%\com.deepseek.float\probe.json`

## 已知限制与注意

- 本项目通过本机 WebView2 承载 DeepSeek 网页端并复用个人登录态，请勿公开传播登录数据；请合理控制请求频率，遵守 DeepSeek 服务条款。
- 文本发送、模式同步、文档附件与历史对话依赖 DeepSeek 网页端 DOM 结构，若官方改版可能需要更新 `src-tauri/src/adapter.js`；届时可通过诊断按钮导出 `probe.json` 辅助定位。
- 对话历史来自 DeepSeek 网页端侧栏当前渲染的会话链接；切换对话后载入的是网页端当前已渲染的消息（DeepSeek 采用虚拟列表，极长对话可能需要网页端滚动后才会渲染更早的消息）。
- 文档类型与大小上限以 DeepSeek 网页端当前支持为准。
- 暂无系统托盘图标；关闭面板请用标题栏电源按钮或任务管理器结束 `deepseek-float.exe`。

## 更新记录

- 2026-12-31
  - 整体切换为奶油暖黄主题（面板、标题栏、气泡、模式按钮、发送按钮、鲸鱼娘素材与应用图标）。
  - 修复悬浮弹窗无法拖动的问题：按住标题栏即可移动，拖动期间不会被失焦误收起。
  - 新增「对话历史」抽屉：读取 DeepSeek 真实历史会话并支持点击切换、载入历史消息。
  - 按使用反馈精简界面：标题栏改为「添加对话」在前、「对话历史」在后；对话历史标题右侧不再显示数量；移除抽屉底部「共 N 条对话」提示；「回到底部」改为无文字纯图标按钮。
