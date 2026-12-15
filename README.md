# SimBrowser · C++/CEF 浏览器行为审查模拟器

SimBrowser 现在使用 **C++20 + CEF 156.0.34（Chromium 156.0.8078.129）** 实现。它是一个面向“操作留痕与问题复核”的本地桌面浏览器：在日常浏览的同时，把页面交互、导航、控制台、未捕获异常、完整网络请求/响应、响应正文与页面快照记录下来，写入可执行文件旁的 `logs/` 目录，并生成实时的 HTML 审查报告与网络请求 Markdown。

项目的主要实现在 [`cpp/`](cpp) 和 [`resources/web/`](resources/web)。较早的 Electron 实现仍保留在 [`src/`](src)、[`package.json`](package.json) 和 [`docs/legacy-electron.md`](docs/legacy-electron.md)，用于对照，但 C++/CEF 构建不依赖 Node.js 或 npm。

> **敏感数据提醒**：请求头、请求体、Cookie、Token、响应正文、截图都可能包含敏感信息。日志只保存在本机，请按敏感数据管理。密码框、隐藏字段和常见敏感字段的 DOM 值会被脱敏，但网络层的请求体仍可能包含原始内容。地址栏中未识别的输入会发送到 Bing 搜索。

## 当前功能

- **Chromium/CEF 内核**：`CEF 156.0.34`、Chromium `156.0.8078.129`，使用 Alloy 运行模式。
- **多标签浏览**：地址栏、前进/后退、刷新/停止、主页、新建/关闭标签、标签切换、`target="_blank"` 与用户触发的 `window.open` 新标签页。
- **页面交互捕获**：单击、双击、辅助点击、右键、`focusin`、`input`、`change`、`submit`、`keydown`、`scroll`、`copy`、`cut`、`paste`；记录元素几何、选择器、文本、链接和最近的交互父元素。支持 iframe 帧内事件。
  - 密码框、隐藏字段及名称/占位符中含密码、验证码、CVV、卡号、令牌等提示的字段不记录值，只记录脱敏标记。
- **网络捕获**：通过 Chrome DevTools Protocol 捕获请求/响应头、请求体、响应体、状态码、MIME、协议、远程地址、缓存/Service Worker 标记、耗时和失败原因。
- **响应正文落盘**：响应正文保存到 `bodies/`，同时记录预览、大小、Base64 标记和文件链接；单个响应正文超过 16 MB 时跳过落盘。
- **网络请求 Markdown**：每个会话自动生成 `network.md`，顶部是请求概览表，后面按请求列出请求头、请求体、响应头、响应正文预览、失败原因与正文文件链接；记录期间约每 2 秒刷新，关闭时定稿。
- **控制台与异常**：捕获 `console.*` 消息（CEF 控制台回调）以及未捕获 JS 异常（CDP `Runtime.exceptionThrown`）。
- **快照**：每次点击后约 60 ms 捕获一张页面快照，每次主文档加载完成后约 900 ms 捕获一张；快照为 PNG，保存在 `screenshots/` 并写入事件日志。
- **实时审查面板**：右侧面板展示事件流与网络请求，可按类型/状态筛选、全文搜索和展开原始 JSON。底部可打开日志目录、网络 Markdown 和审查报告。
- **离线 HTML 审查报告**：单文件报告，内嵌事件与网络数据，支持搜索、筛选、详情、响应正文预览和快照查看。
- **新建标签页**：`about:blank` 页面显示为白色，避免 CEF 默认深色空白区域看起来像渲染失败。
- **会话隔离**：每次启动生成一个独立会话目录，包含元数据、事件、网络 JSONL/Markdown、正文、截图、汇总和报告。

### 迁移自 Electron 时未移植的内容

为了避免误以为功能完全一致，以下是当前 C++/CEF 版本**尚未实现**或行为有差异的部分：

- WebSocket 握手/收发帧捕获（`webSockets` 在会话元数据中标记为 `false`）。
- 下载事件审计。
- 浏览器 `Log` 域条目（`Log.entryAdded`）；当前只捕获控制台和未捕获异常。
- 页面权限请求的授予策略与日志记录；当前遵循 CEF Alloy 默认行为，没有专门的权限授予界面。
- 页面右键菜单（标签右键关闭和标签操作仍可用）。
- 网站图标（favicon）展示。
- 依赖 `window.opener` 的弹窗流程：拦截 `window.open` 后创建的是本应用的新标签页，`opener` 关系不会保留；没有用户手势的 `window.open` 还可能被 Chromium 弹出窗口策略拦截。
-  Chromium 沙箱：使用官方 minimal CEF 分发包，没有 `cef_sandbox.lib`，应用以 `no_sandbox` 运行。请只在可信环境中使用。
- GPU 加速：当前从稳定性考虑关闭（`--disable-gpu` / `--disable-gpu-compositing`），使用软件渲染。

## 环境要求

- Windows 10/11 x64。
- Visual Studio Build Tools 2019 或 2022，安装“使用 C++ 的桌面开发”工作负载（x64 MSVC 工具链和 Windows SDK）。已在 VS 2019 Build Tools 16.11、MSVC 19.29、Windows SDK 10.0.19041 上验证；推荐 VS 2022。
- CMake **3.21+**。
- Windows PowerShell 5.1+。
- Windows 10 1803+ 内置的 `tar.exe`（解压 CEF `.tar.xz`）；有 `curl.exe` 时优先用它下载，否则回退到 `Invoke-WebRequest`。
- 不需要 Node.js/npm 即可构建和运行 C++ 版本。

CEF 版本、下载地址和 SHA1 固定写在 [`scripts/fetch-cef.ps1`](scripts/fetch-cef.ps1) 中。首次构建会下载约 143 MB 的压缩包并解压到 `third_party/cef/`；之后复用该目录。`third_party/cef/` 和 `third_party/.downloads/` 已在 `.gitignore` 中忽略。

## 一键构建（推荐）

在项目根目录双击 [`build.bat`](build.bat)，或在终端运行：

```powershell
.\build.bat
```

也可以直接运行 PowerShell 脚本：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build.ps1
```

脚本会完成以下步骤：

1. 如果 `third_party/cef/` 不存在或校验失败，下载 CEF 安装包到临时目录。
2. 校验 SHA1，解压并移动到 `third_party/cef/`。
3. 删除下载和解压用的临时目录。
4. 用 CMake 配置并构建 Release 版本。
5. 执行 CMake 安装步骤，把可运行文件和资源整理到 `dist/`。

完成后运行：

```text
dist\SimBrowser.exe
```

默认日志目录是该可执行文件旁的 `dist\logs\`，不会自动写入仓库根目录的 `logs/`。`build.bat` 在无参数（双击）运行时会暂停显示结果；传入参数时不会暂停。

### 构建脚本选项

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build.ps1 -Clean
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build.ps1 -ForceDeps
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build.ps1 -NoInstall
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build.ps1 -DepsOnly
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build.ps1 -BuildDir build\other -DistDir dist-other
```

- `-Clean`：先删除 `build\cmake`，再重新配置和构建。不会删除 `logs`、`dist` 或 `third_party`。
- `-ForceDeps`：即使 `third_party\cef` 有效也重新下载。旧的 CEF 目录会被保留为 `third_party\cef.old-*`，下载失败时不会破坏现有目录。
- `-NoInstall`：只构建，不整理 `dist`。
- `-DepsOnly`：只检查/下载 CEF，不编译。
- `-BuildDir` / `-DistDir`：指定构建目录和发布目录；相对路径相对于项目根目录。

离线或内网环境可以预先准备 CEF 压缩包，并设置：

```powershell
$env:SIM_BROWSER_CEF_ARCHIVE = 'C:\path\to\cef_binary_156.0.34+g69a489b+chromium-156.0.8078.129_windows64_minimal.tar.xz'
.\build.bat
```

脚本仍会校验该压缩包的 SHA1。

## Makefile 构建

根目录的 [`Makefile`](Makefile) 提供 GNU make 入口（Windows 上通常使用 `mingw32-make`）。它会自动选择已安装的最新 Visual Studio 生成器，再调用 CMake，因此不需要先手动打开 vcvars 命令行；它与一键脚本共用 `build\cmake`，可以互相复用构建结果。

```powershell
mingw32-make
mingw32-make install
mingw32-make clean
mingw32-make rebuild
mingw32-make help
```

- `mingw32-make` / `make`：构建 Release，产物在 `build\cmake\bin\SimBrowser.exe`。
- `mingw32-make install`：构建并整理到 `dist\`。
- `mingw32-make clean`：只删除 `build\cmake`，不会删除 `logs`、`dist` 或 `third_party`。
- `mingw32-make help`：查看目标说明。

Make 依赖 PowerShell、GNU make 和 CMake。Makefile 是 CMake 的前端：编译参数、CEF 依赖和安装规则都集中在 `CMakeLists.txt`，避免 Makefile 和 CMake 出现两套不一致的配置。

## 直接使用 CMake

Visual Studio 生成器（无需先运行 vcvars64.bat）：

```powershell
cmake -S . -B build\cmake -G "Visual Studio 16 2019" -A x64 -DUSE_SANDBOX=OFF
cmake --build build\cmake --config Release --parallel
cmake --install build\cmake --prefix dist --config Release
```

VS 2022 使用：

```powershell
cmake -S . -B build\cmake -G "Visual Studio 17 2022" -A x64 -DUSE_SANDBOX=OFF
```

如果使用 Ninja（需要先执行 `vcvars64.bat`）：

```cmd
cmake -S . -B build\ninja -G Ninja -DCMAKE_BUILD_TYPE=Release -DUSE_SANDBOX=OFF
cmake --build build\ninja
```

如果 `third_party\cef` 缺失，先运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\fetch-cef.ps1
```

也可以使用 `-DCEF_ROOT=<已有 CEF 分发包路径>`。

> CEF 156 的默认编译定义使用了较新的 `NTDDI_WIN10_FE`。在当前验证的 VS 2019 + Windows SDK 10.0.19041 组合中，`CMakeLists.txt` 会把 `NTDDI_VERSION` 调整为 `NTDDI_WIN10_VB`，使 CEF 的 C++ wrapper 和客户端都能用旧一些的 SDK 编译。

## 日志与审查产物

默认日志根目录是可执行文件旁的 `logs`：

- 从 `dist\SimBrowser.exe` 运行：`dist\logs\`
- 从构建目录运行：`build\cmake\bin\logs\`
- 可用 `SIM_BROWSER_LOG_DIR` 覆盖

每次启动创建：

```text
logs/
└── session-YYYYMMDD-HHmmss/
    ├── session.json        # 应用、运行时、OS、捕获配置、会话状态
    ├── summary.json        # 关闭时生成的统计汇总
    ├── events.jsonl        # 页面交互、导航、控制台、异常、快照等事件
    ├── network.jsonl       # 网络请求/响应记录，一行一个 JSON
    ├── network.md          # 网络请求 Markdown
    ├── report.html         # 离线 HTML 审查报告
    ├── bodies/             # 响应正文
    └── screenshots/        # click-evt-*.png / page-evt-*.png
```

会话状态在正常关闭时变为 `closed`，同时生成最终的 `summary.json`、`network.md` 和 `report.html`。如果进程被强制终止，当前会话可能保留为 `recording` 且没有最终报告；`session.json`、`events.jsonl`、`network.jsonl` 等已写入内容仍会保留。

### 事件记录

`events.jsonl` 中的每条记录包含：

```json
{
  "id": "evt-000012",
  "type": "click",
  "ts": "2026-12-15T11:22:33.456Z",
  "tabId": "tab-01",
  "pageUrl": "https://example.com/form",
  "pageTitle": "示例表单",
  "data": {}
}
```

常见 `type`：`click`、`dblclick`、`auxclick`、`contextmenu`、`focusin`、`input`、`change`、`submit`、`keydown`、`scroll`、`copy`、`cut`、`paste`、`navigation`、`page-load`、`page-error`、`address`、`window-open`、`console`、`exception`、`screenshot`。

- 点击/输入事件由注入的页面脚本产生，`screenshot` 事件由 CDP 截图结果产生。
- `console` 的 `data.level` 可能为 `log`、`warn`、`error` 等；`exception` 记录未捕获异常的文本、描述和栈。
- `page-error` 记录主文档加载失败，`data.errorDescription` 是可读错误描述。
- `window-open` 记录页面请求打开新窗口的 URL 以及是否被协议策略拦截。

### 网络记录

`network.jsonl` 中的记录主要包含：

- 请求：`id`、`requestId`、`method`、`url`、`resourceType`、`pageUrl`、`documentURL`、`frameId`、`initiatorType`、`initiatorUrl`、`requestHeaders`、`postData`、`hasPostData`。
- 响应：`status`、`statusText`、`mimeType`、`protocol`、`responseHeaders`、`remoteIPAddress`、`remotePort`、`fromDiskCache`、`fromServiceWorker`、`encodedDataLength`。
- 正文与状态：`state`（`complete`、`failed`、`redirect`、`incomplete`）、`failure`、`durationMs`、`bodyFile`、`bodySize`、`bodyBase64`、`bodyPreview`、`bodyPreviewTruncated`、`bodyError`。

### 快照

快照通过 CDP `Page.captureScreenshot` 捕获，保存为 PNG：

```text
screenshots/click-evt-000012.png
screenshots/page-evt-000009.png
```

快照事件 `data` 中包含 `kind`（`click`/`page`）、关联的 `eventId`、`file`、`width`、`height` 和 `bytes`。页面快照只在捕获时该标签页仍为活动标签时保存。

## 使用说明

1. 启动后地址栏默认获得焦点，可以输入网址或搜索内容。
2. 点击工具栏的新建标签按钮，或使用快捷键打开多个标签。
3. 页面中的交互、导航、控制台和网络请求会实时出现在右侧审查面板。
4. 面板底部按钮分别用于打开当前日志目录、生成并打开网络 Markdown、生成并打开 HTML 审查报告。
5. 关闭窗口或关闭最后一个标签页时，应用会完成当前会话并生成最终报告后退出。

快捷键：

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl+L` | 聚焦地址栏并全选 |
| `Ctrl+T` | 新建标签页并聚焦地址栏 |
| `Ctrl+W` | 关闭当前标签页；关闭最后一个标签页会关闭应用 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 下一个 / 上一个标签页 |
| `F5` / `Ctrl+R` | 重新加载 |
| `Ctrl+Shift+R` | 忽略缓存重新加载 |
| `Alt+←` / `Alt+→` | 后退 / 前进 |
| `Ctrl+Shift+L` | 打开或收起审查面板 |
| 地址栏中按 `Esc` | 放弃未提交的输入 |

地址栏规则：

- `http://`、`https://`、`file:///` 和 `about:blank` 可以直接打开。
- `localhost:3000`、`127.0.0.1:8080`、`[::1]:5173` 等无协议地址会自动补全为 `http://`。
- 普通域名自动补全协议；含空格或无法识别为域名/地址的文本使用 Bing 搜索。
- 不支持 `javascript:`、`data:`、`chrome://`、`mailto:` 等地址。
- 页面请求的新窗口协议限制更宽松一些（额外允许 `blob:`），但仍会经过策略检查并记录 `window-open` 事件。

## 运行时配置

| 环境变量 | 作用 |
| --- | --- |
| `SIM_BROWSER_LOG_DIR` | 覆盖日志根目录。默认是 `<exe目录>\logs`。 |
| `SIM_BROWSER_USER_DATA` | 覆盖 CEF 用户数据目录。默认是 `%LOCALAPPDATA%\SimBrowser`。 |
| `SIM_BROWSER_NATIVE_UA` | 设为 `1` 时保留 CEF 原生 User-Agent，不伪装成桌面 Chrome UA。 |
| `SIM_BROWSER_NO_DIALOG` | 设为 `1` 时不要在启动错误时弹出消息框，便于自动化。 |
| `SIM_BROWSER_CEF_ARCHIVE` | 供 `fetch-cef.ps1` 使用的本地 CEF 压缩包路径。 |

CEF 的用户数据、缓存和日志（`cef.log`）位于 `%LOCALAPPDATA%\SimBrowser`（或 `SIM_BROWSER_USER_DATA`）下。调试时也可以给 `SimBrowser.exe` 传入 `--remote-debugging-port=<port>` 打开 Chromium 调试端口。

## 架构说明

- `cpp/main.cc`：CEF 初始化、命令开关、浏览器进程/渲染进程消息路由。
- `cpp/browser_manager.*`：Win32 主窗口、标签页、子 CEF 浏览器窗口、UI 消息处理、导航和关闭流程。
- `cpp/clients.*`：壳页面和目标页面各自的 CEF Client（生命周期、加载、显示、键盘、DevTools 观察器）。
- `cpp/browser_ui_queries.cc`：CEF message router 的 `shell:` 与 `capture:` 协议处理、状态快照和 UI 操作。
- `cpp/browser_network.cc`：CDP 网络事件状态机、正文读取、网络记录和截图结果处理。
- `cpp/session_logger.*`：会话目录、JSONL、统计、网络 Markdown、报告和截图落盘。
- `cpp/network_markdown.*`、`cpp/report_writer.*`：Markdown 与离线 HTML 报告生成。
- `resources/web/shell/`：壳页面 UI、CEF 桥接（`bridge.js`）、注入采集脚本（`capture.js`）和空白页背景脚本（`blank.js`）。
- `resources/web/report/template.html`：审查报告模板。

实现中有两个需要维护者注意的 CEF 约定：

1. **CEF 值的所有权**：`CefDictionaryValue` / `CefListValue` 第一次插入另一个 CEF 容器时，所有权通常会发生转移；此后继续使用原引用可能导致悬空引用。本实现把事件、网络记录放入 UI 快照或报告前都会先 `Copy()`，确保长期保存的数据仍然有效。修改这里的数据流时不要直接把长期保存的 CEF 值插入临时结果容器。
2. **子浏览器关闭**：目标页面浏览器的 `DoClose` 返回 `true`，自身关闭请求通过销毁父级 pane 窗口完成，避免 CEF 把 `WM_CLOSE` 发给共享主窗口而连带关闭整个应用。壳页面是主界面的生命周期入口。

## 目录结构

```text
.
├── cpp/                      C++20/CEF 主实现
├── resources/web/            壳页面、采集脚本、报告模板
├── scripts/                  构建脚本、旧版 Electron 脚本
├── third_party/cef/          下载的 CEF 分发包（已被 .gitignore 忽略）
├── build/                    CMake 构建目录（已被 .gitignore 忽略）
├── dist/                     一键构建产出的可运行目录（已被 .gitignore 忽略）
├── CMakeLists.txt            CMake 构建定义
├── Makefile                  GNU make 构建入口
├── build.bat                 一键构建脚本
├── src/                      旧版 Electron 源码（参考）
├── test/                     旧版 Electron 单元测试
├── logs/                     旧版 Electron 会话日志（运行时敏感数据）
└── docs/legacy-electron.md   旧版 Electron 说明
```

## 开发、验证与已知限制

本次迁移的验证环境为 Windows、VS 2019 Build Tools、MSVC 19.29、Windows SDK 10.0.19041、CMake 3.31，并分别测试了 Ninja 和 Visual Studio 生成器。`scripts/build.ps1` 的完整构建/安装、`build.bat -DepsOnly`、`mingw32-make` 和 `mingw32-make install` 均验证通过；另外用 `-DCEF_ROOT` 指向未经修改、仍使用 `NTDDI_WIN10_FE` 的 CEF 156 分发包进行配置，确认 wrapper 和 SimBrowser 工程的实际编译定义都被改写为 `NTDDI_WIN10_VB`。使用本地 HTTP 测试页面验证了：

- 地址栏导航、标签页新建/切换/关闭、`target="_blank"` 用户手势弹窗、后退和关闭最后一个标签页。
- 点击、输入、提交、控制台、未捕获异常、网络请求/响应、请求体、响应正文、响应正文落盘和截图。
- 网络 Markdown、汇总 JSON 和离线 HTML 报告生成；应用在带事件和截图的情况下可正常关闭。
- `about:blank` 初始标签页和新建标签页显示为白色背景。

进一步开发时请注意：

- `CefRegisterExtension` 在 CEF 156 中已移除，页面采集脚本通过 CDP `Page.addScriptToEvaluateOnNewDocument` 注入。
- CEF 的弹窗、沙箱、GPU 和跨进程资源行为在不同机器上可能有差异；调整这些行为后应重新跑一遍含页面事件、网络和截图的关闭流程。
- 应用没有签名或自动更新机制。发布前请自行处理可执行文件签名、CEF/Chromium 许可文件和敏感日志的清理。
- 仓库根目录的 `logs/` 和 `RECOVERY.md` 保留了之前 Electron 会话及恢复记录；C++ 版本默认不会修改它们。

## 许可

SimBrowser 自身使用 MIT License，见 [LICENSE](LICENSE)。CEF/Chromium 的许可和第三方组件说明随 CEF 分发包提供；`cmake --install` 会把这些文件复制到 `dist\licenses\CEF\`，并同时放入 `dist\licenses\SimBrowser\LICENSE`。分发可执行文件时请保留这些许可文件。
