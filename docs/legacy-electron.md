> **Legacy 文档**：本文档描述的是较早的 Electron 实现，保留用于对照和参考。当前主要实现已迁移为 C++20 + CEF，请阅读项目根目录的 [README.md](../README.md)。Electron 相关的源码、npm 配置和历史测试仍保留在仓库中，但 C++ 构建不依赖 Node.js/npm。

# SimBrowser · 浏览器行为审查模拟器

SimBrowser 是一个基于 **Electron + Chromium** 的桌面浏览器。它面向“操作留痕与问题复核”场景：日常浏览的同时，把用户点击、输入、表单提交、页面导航、控制台信息以及完整网络请求/响应捕获下来，写入本机 `logs/` 目录，并生成一份可直接在浏览器中查看的 HTML 审查报告。

> 本项目只保存日志到本机，不会上传到任何服务器。请把它当作敏感数据管理：日志中可能包含 Cookie、登录令牌、提交内容等。

## 功能概览

- **真正的 Chromium 内核**：使用 Electron 45 内置的 Chromium，而不是系统 WebView。
- **多标签浏览**：地址栏、前进/后退、刷新/停止、主页、新建标签页、页面右键菜单、`target="_blank"` 新标签页。
- **点击捕获**：单击、双击、辅助点击、右键；记录视口/页面/屏幕坐标、鼠标按键、修饰键、`isTrusted`、元素标签、ID、类名、文本、链接、CSS 选择器、最近的可交互父元素等。
- **输入与表单捕获**：`input`、`change`、`submit`、`focusin`、`keydown`（特殊键/快捷键）、页面滚动、复制/剪切/粘贴。支持 iframe 内的交互。
- **敏感字段脱敏**：密码框、隐藏字段以及名称/占位符中含密码、验证码、CVV、卡号、令牌等提示的字段，不记录值，只记录 `valueMasked: true`。表单提交中的隐藏字段同样脱敏。
- **网络捕获**：通过 Chrome DevTools Protocol 捕获请求和响应头、请求体、响应体、状态码、MIME、协议、远程地址、缓存/Service Worker 标记、耗时、失败原因，以及 WebSocket 握手和收发帧。
- **响应正文落盘**：文本/HTML/JSON/JS/图片等响应正文保存到 `bodies/`，并在 `network.jsonl` 中记录预览、大小、文件名与 Base64 标记。
- **网络请求 Markdown**：每个会话自动生成 `network.md`。顶部是请求概览表，后面按开始时间逐条列出请求头、请求体、响应头、响应正文预览、失败原因与正文文件链接；记录期间约每 2 秒刷新一次，关闭时生成最终版。
- **控制台捕获**：`console.log/warn/error/...`、未捕获异常、浏览器 `Log` 条目。
- **权限请求默认拒绝**：Electron 默认会自动同意所有网页权限请求；本应用改为只自动允许全屏、DRM（mediaKeySystem）、持久化存储和用户手势触发的剪贴板写入。摄像头、麦克风、定位、通知、屏幕共享、剪贴板读取、文件系统、USB/串口/HID 等请求会被拒绝，并以 `info` 事件记录到日志。
- **快照**：每次点击后延迟捕获一张页面截图，每次主文档加载完成后捕获一张页面截图。
- **实时审查面板**：右侧面板实时展示事件流与网络请求，可按类型/状态筛选和全文搜索，展开查看原始 JSON。底部可打开日志目录、生成并打开“网络 MD”以及审查报告。
- **离线 HTML 审查报告**：单文件报告，自带筛选、搜索、详情展开、响应正文预览和快照灯箱，不依赖网络或外部资源。
- **日志可追溯到会话**：每次启动生成一个独立会话目录，包含元数据、事件、网络 JSONL/Markdown、正文、截图、汇总和报告。

## 环境要求

- Windows 10/11 x64（开发与测试在 Windows 11 上完成；理论支持其他 Electron 平台，但未验证）。
- Node.js **≥ 22.12**（开发环境为 Node 22.14）。
- 首次安装依赖后，运行时会下载约 100–150 MB 的 Electron/Chromium 二进制文件；首次启动需要网络。之后可离线运行。

## 安装与启动

```powershell
cd F:\DevelopProject\WebBrowserSimulator
npm install
npm start
```

`npm start` 会清除环境中的 `ELECTRON_RUN_AS_NODE`（某些 IDE/终端会自动设置它），再启动 Electron 窗口。

首次执行 `npm start` 时，如果 Electron 的 Chromium 运行时尚未下载，Electron 会先自动下载，期间终端会显示 `Downloading Electron binary...`。

如果 GitHub 下载较慢，可以在当前终端临时使用镜像再启动（Electron 会按依赖包内的校验和验证文件）：

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
npm start
```

也可以直接运行：

```powershell
node scripts/start.js
```

### 首次使用建议

1. 启动后地址栏已聚焦，直接输入网址并回车。
2. 在页面中点击、输入、提交表单，右侧“审查日志”会实时增加。
3. 点击面板底部“审查报告”，用默认浏览器查看离线 HTML 报告。
4. 点击“网络 MD”，用默认 Markdown 查看器打开网络请求 Markdown；点击“日志目录”可直接查看原始 JSONL、`network.md`、响应正文与截图。
5. 关闭窗口时，应用会把剩余请求标记为完成/未完成，生成最终的 `summary.json`、`network.md` 与 `report.html` 后再退出。

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl+L` | 聚焦地址栏并全选 |
| `Enter`（地址栏） | 打开网址或使用 Bing 搜索 |
| `Esc`（地址栏） | 还原当前网址并取消编辑 |
| `Ctrl+T` | 新建标签页并聚焦地址栏 |
| `Ctrl+W` | 关闭当前标签页；关闭最后一个标签页会关闭窗口 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 下一个 / 上一个标签页 |
| `F5` / `Ctrl+R` | 重新加载 |
| `Ctrl+Shift+R` | 忽略缓存重新加载 |
| `Alt+←` / `Alt+→` | 后退 / 前进 |
| `Ctrl+Shift+L` | 打开或收起审查面板 |
| 地址栏中按 `Esc` | 放弃未提交的输入 |

地址栏规则：

- `https://…`、`http://…`、`file:///…`、`about:blank` 直接打开。
- `localhost:3000`、`127.0.0.1:8080`、`[::1]:5173` 自动按 `http://` 打开。
- 含空格的输入、普通单词、中文内容会用 Bing 搜索。
- 不支持 `javascript:`、`data:`、`chrome://`、`mailto:` 等地址；页面里的这类新窗口请求也会被拦截并记入日志。

## 日志目录

默认位置：

- 源码运行：`F:\DevelopProject\WebBrowserSimulator\logs\`
- 可用环境变量 `SIM_BROWSER_LOG_DIR` 覆盖
- 未来若打包成便携应用：`<exe目录>\logs\`（可用 `PORTABLE_EXECUTABLE_DIR`）

每次启动都会创建：

```text
logs/
└── session-YYYYMMDD-HHmmss/
    ├── session.json        # 应用/运行时/OS/捕获配置/会话状态
    ├── summary.json        # 关闭时生成的统计汇总
    ├── events.jsonl        # 交互、导航、控制台、快照等结构化事件（一行一个 JSON）
    ├── network.jsonl       # 网络请求/响应（一行一个 JSON，机器可读的完整数据）
    ├── network.md          # 网络请求 Markdown（记录中刷新，关闭时定稿）
    ├── report.html         # 离线 HTML 审查报告
    ├── bodies/
    │   └── net-000001.json # 响应正文（扩展名由 MIME/URL 推断）
    └── screenshots/
        ├── click-evt-000012.png
        └── page-evt-000009.png
```

### `events.jsonl` 字段

```json
{
  "id": "evt-000012",
  "type": "click",
  "ts": "2026-12-15T11:22:33.456Z",
  "tabId": "tab-01",
  "pageUrl": "https://example.com/form",
  "pageTitle": "示例表单",
  "pageTs": "2026-12-15T19:22:33.456+08:00",
  "data": {
    "isTrusted": true,
    "button": 0,
    "clientX": 481.5,
    "clientY": 322,
    "selector": "#submit-order",
    "target": { "tag": "button", "id": "submit-order", "text": "提交订单" },
    "nearestAction": { "tag": "form", "id": "order-form" }
  }
}
```

事件 `type` 包括：`click`、`dblclick`、`auxclick`、`contextmenu`、`input`、`change`、`submit`、`focusin`、`keydown`、`scroll`、`copy`、`cut`、`paste`、`navigation`、`page-load`、`page-error`、`address`、`window-open`、`download`、`console`、`exception`、`log`、`screenshot`、`websocket`、`debugger`、`info`、`error`。

注意：

- `ts` 是主进程接收事件的时间；`pageTs` 是页面上下文的时间（如果页面提供了）。
- 点击事件里的 `isTrusted: false` 表示事件由页面脚本合成，不是真实用户操作。
- `pageUrl` 为发生事件的文档地址；iframe 内发生事件时它是 iframe 地址，`data.tabUrl` 会额外记录顶层页面地址。
- `screenshot` 事件是二阶事件，`data.eventId` 指向触发的点击/页面加载事件，`data.file` 指向 `screenshots/` 下的文件。

### `network.jsonl` 字段

每个请求一条记录，主要字段：

- 基本：`id`、`ts`、`finishedAt`、`durationMs`、`tabId`、`requestId`、`method`、`url`、`resourceType`
- 请求：`requestHeaders`、`postData`、`hasPostData`、`initiatorType`、`initiatorUrl`
- 响应：`status`、`statusText`、`responseHeaders`、`mimeType`、`protocol`、`remoteIPAddress`、`remotePort`
- 状态：`state`（`complete` / `failed` / `redirect` / `incomplete`）、`failure`（`errorText`、`canceled`、`blockedReason`）
- 正文：`bodyFile`、`bodySize`、`bodyBase64`、`bodyPreview`、`bodyPreviewTruncated`、`bodyError`
- 其他：`fromDiskCache`、`fromServiceWorker`、`encodedDataLength`、`blockedCookies`、`assetTiming`

`bodyFile` 是相对会话目录的路径。`bodyPreview` 只保存前 3000 个字符，完整内容在 `bodies/` 文件中。

### `network.md` 网络请求 Markdown

每个会话目录里都有 `network.md`，用于直接阅读和分享（也适合粘贴到支持 Markdown 的笔记/工单系统）：

- **会话信息**：会话 ID、状态、开始/结束时间、应用与 Chromium/Electron 版本、请求总数、失败数、响应正文总量、生成时间。
- **请求概览**：按请求开始时间排序的表格，包含序号、开始时间、方法、状态、类型、URL、正文大小、耗时。
- **请求明细**：每条请求一个三级标题（`### 1. POST /api/order`），下方列出：
  - 完整 URL、请求 ID、开始/结束时间、耗时、状态（成功/失败/未完成）、资源类型、MIME、协议、远程地址、缓存/Service Worker 标记、大小、来源页面、发起者；
  - 响应正文文件链接、正文错误/失败信息；
  - 请求头、请求体、响应头，以及带语言标注的响应正文预览（或二进制正文提示）。
- 若请求/响应正文含三个以上的连续反引号，生成器会自动使用更长的代码围栏，避免 Markdown 结构被内容破坏。
- Markdown 中的 URL 和普通文本会做 Markdown 转义；请求/响应正文始终放在代码块中。请求体过长时在 Markdown 中截断为约 32,000 个字符，完整内容仍以 `network.jsonl` 为准。

更新时机：

- 初始化会话时立即创建空文件（状态为“记录中”）；
- 每当网络请求完成，最多每 2 秒刷新一次（写入任务串行执行，避免多个 Markdown 导出同时写文件）；
- 点击面板“审查报告”或“网络 MD”时立即刷新；
- 窗口关闭时生成最终版本，状态变为“已结束”。

若历史会话目录标记为 `recovered`（恢复会话），`network.md` 会显示“已恢复（数据不完整）”，并列出数据截至时间。缺失的 `bodies/` 正文不会被伪造或生成坏链接，而会明确标注“原文件缺失”；`report.html` 的状态徽标也会显示“已恢复（不完整）”。

### 关闭时的收尾

窗口关闭或应用退出时：

1. 所有标签页的抓包器 detach，尚未完成的请求以 `state: "incomplete"` 写入。
2. 事件/网络写入队列刷新，文件关闭。
3. `session.json` 标记 `status: "closed"`、写入 `endedAt`。
4. 写出 `summary.json`。
5. 生成定稿的 `network.md`（状态“已结束”）。
6. 从完整 JSONL 生成 `report.html`。报告内嵌最近 3000 条事件/请求；更长的会话在报告里只显示最近的记录，完整数据始终保留在 JSONL 中。报告页脚提供 `network.jsonl`、`events.jsonl` 和 `network.md` 的链接。

## 捕获范围、隐私与限制

- **密码脱敏只在交互日志中**：`network.jsonl`、`network.md`、`bodies/` 和 HTML 报告中的请求体/响应体是浏览器实际发送/接收的内容，仍可能包含密码、Cookie、Token、身份证号、支付信息等。请勿把日志目录共享给不可信的人。
- **权限提示**：不提供权限授予界面；除允许列表外全部自动拒绝。需要测试摄像头、麦克风、定位、通知、屏幕共享等流程时，当前版本无法完成这些授权步骤。
- **网络正文大小限制**：CDP 每个资源缓冲区上限 16 MB、总缓冲区上限 128 MB；保存到磁盘的单条正文上限 16 MB。超过上限或浏览器不提供正文（如 204、HEAD、部分缓存/重定向/跨源场景）时，`bodyFile` 为空并记录 `bodyError`。
- **请求体大小**：`requestWillBeSent` 中最多带 64 KB 的 `postData`；更大的上传会尝试用 `Network.getRequestPostData` 补取，但流式上传/Blob 可能不可得。
- **覆盖范围**：抓包器挂在页面主目标的 CDP 会话上，覆盖常规文档、Fetch/XHR、脚本、样式、图片、字体、WebSocket 等；由独立 Worker、Service Worker 内部或浏览器自身产生的个别流量可能不完整。Service Worker 转发的请求通常仍会出现，并带 `fromServiceWorker: true`。
- **iframe**：已开启受限子框架预加载脚本以捕获 iframe 内的点击/输入；跨域 iframe 同样会记录（其事件中的 `pageUrl` 是 iframe 地址）。
- **后台标签页**：为保证审查一致性，标签页关闭了 Chromium 的后台节流（`backgroundThrottling: false`）。后台标签页的计时器、动画与网络行为会更接近活动标签页，代价是资源占用略高。
- **快照为尽力而为**：`capturePage` 依赖页面当前可见区域；切换标签页或页面快速导航时，60 ms 后的点击截图可能已经变成新页面或失败。页面加载快照在加载完成约 900 ms 后捕获，且仅对当前活动标签页执行。
- **窗口/弹窗**：页面通过 `window.open` / `target="_blank"` 打开的新窗口会变成应用内的新标签页。依赖真实弹出窗口、`window.opener`、弹窗内 `document.write` 的 OAuth/支付流程可能表现不同；不允许的协议会被拦截并记录。
- **下载**：下载文件沿用 Electron 默认下载行为，应用只在 `events.jsonl` 里记录 `download` 的开始/结束事件（包括文件名、URL、最终保存路径），不会把文件内容存进日志。
- **User-Agent**：默认把 Electron 自带 UA 归一化为同版本的 Chrome UA（便于站点正常渲染）；设置 `SIM_BROWSER_NATIVE_UA=1` 可保留 Electron 原始 UA。会话元数据里始终记录真实的 Electron/Chromium 版本。
- **不做的事**：不提供 DevTools 面板、不提供扩展、不做云端同步、不做 HAR 导出、不做录屏。需要更细粒度的交互分析时，请直接读取 JSONL。

## 审查面板与报告

- 右侧面板有“事件 / 网络”两个 Tab。事件可按点击、输入/表单、页面/导航、控制台、快照、其他筛选；网络可按 2xx/3xx/4xx/5xx/失败/未完成筛选。搜索框对当前 Tab 的完整 JSON 做全文匹配（多个词为 AND）。
- 面板实时列表只保留最近 400 条事件、300 条网络请求；完整数据在 JSONL 中，面板会用一行提示说明截断。
- HTML 报告顶部有统计卡片，事件与网络列表支持同样的筛选、搜索和详情展开。报告完全自包含，可复制到任何位置离线打开。
- 报告生成时若会话仍在记录，则状态显示为“记录中”；关闭应用后会生成最终版。
- 面板底部三个按钮：**日志目录**、**网络 MD**、**审查报告**。网络 Markdown 与 HTML 报告都可随时生成；建议关闭应用后再归档最终版本。

## 开发与测试

```powershell
npm test       # Node 单元测试：URL 解析、MIME/扩展名、日志、Markdown 与报告生成
npm run smoke  # 端到端冒烟测试：启动真实应用，用 CDP 输入事件驱动本地测试页
```

冒烟测试（`scripts/smoke.js` + `src/main/smoke.js`）会：

1. 启动真实 Electron 应用与本地 127.0.0.1 测试页；
2. 通过地址栏导航到测试页；
3. 用 CDP `Input.dispatchMouseEvent` 点击按钮与输入框，通过 `Input.insertText` 输入姓名和测试密码；
4. 校验点击事件（`isTrusted: true`、目标与选择器）、输入事件（姓名值、密码 `valueMasked` 且无值/长度泄漏）、网络请求（GET 200、POST 201、请求体、响应正文文件）、控制台日志、点击/页面快照；
5. 驱动右侧审查面板切换“事件/网络”Tab、展开详情，检查底部三个按钮的布局，确认面板使用的是真实捕获数据；
6. 退出后校验 `summary.json`、`report.html`、`network.md` 的内容，以及整个会话目录中没有出现测试密码明文。

`node scripts/smoke.js --keep` 会保留临时会话目录并在输出中给出路径，便于人工检查。常规运行会使用系统临时目录，不会污染项目的 `logs/`。

### 目录结构

```text
src/
  main/
    main.js               Electron 生命周期、日志初始化、退出收尾
    browser-controller.js 窗口、标签页、地址栏、快捷键、截图、IPC
    network-recorder.js   每标签页 CDP 网络/控制台/WebSocket 抓包
    session-logger.js     会话目录、JSONL、正文、截图、统计、收尾
    network-markdown.js   从 network.jsonl 生成网络请求 Markdown
    report.js             从 JSONL 生成 HTML 报告
    smoke.js              冒烟测试页面与自动化驱动
    url-utils.js          地址栏解析
    mime.js               MIME → 文件扩展名
  preload/
    shell-preload.js      浏览器外壳的最小 IPC 桥
    guest-preload.js      页面/iframe 中的交互事件观察器
  renderer/
    index.html            浏览器外壳 DOM
    shell.css             界面样式
    renderer.js           标签栏、地址栏、审查面板逻辑
  report/template.html    离线报告模板（CSS/JS 自包含）
scripts/
  start.js                启动器（清除 ELECTRON_RUN_AS_NODE）
  smoke.js                端到端冒烟测试脚本
test/                     Node 单元测试（含 network.md 生成与转义测试）
logs/                     运行日志（由应用创建；.gitignore 忽略会话文件，保留 .gitkeep）
```

### 环境变量

| 变量 | 说明 |
| --- | --- |
| `SIM_BROWSER_LOG_DIR` | 覆盖日志根目录（会话目录仍在其下创建） |
| `SIM_BROWSER_USER_DATA` | 覆盖 Electron 用户数据目录（用于隔离运行/测试） |
| `SIM_BROWSER_NATIVE_UA=1` | 保留 Electron 原始 User-Agent |
| `SIM_BROWSER_REPORT_MAX_EVENTS` | 报告内嵌的最大事件条数（默认 3000） |
| `SIM_BROWSER_REPORT_MAX_NETWORK` | 报告内嵌的最大网络记录条数（默认 3000） |
| `SIM_BROWSER_SMOKE=1` | 启动后执行内置冒烟测试（一般用 `npm run smoke`） |

## 许可

MIT
