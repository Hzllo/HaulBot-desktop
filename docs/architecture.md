# AstrBot Desktop 架构说明

本文档描述当前桌面端（Tauri）运行时的子系统边界、共享状态和主要流程。
详细文件清单见 `docs/repository-structure.md`；本文只关注当前架构，不记录迁移历史。

## 1. 总体结构

系统由三层组成：

1. 桌面壳层（`src-tauri`，Tauri + Rust）
2. WebUI 资源层（`resources/webui`）
3. 后端运行时层（`resources/backend` + CPython runtime）

桌面壳层负责：

- 后端启动、探活、重启、停止
- 托盘、窗口和启动壳层行为
- WebView bridge 注入与 IPC 命令
- 日志、配置、退出和 updater 流程编排

## 2. Rust 子系统边界

当前 Rust 代码采用“子系统目录 + 顶层共享模块”的布局。

### 2.1 编排层

- `main.rs`
  - 进程入口与模块声明。
- `app_runtime.rs`
  - Tauri builder、插件、事件绑定和 invoke handler 编排。
- `app_runtime_events.rs`
  - 窗口、页面加载和退出事件的纯决策逻辑。

这一层负责把各子系统接起来，不承载具体业务细节。

### 2.2 backend 子系统

- `backend/`
  - 后端配置、PATH 组装、启动、HTTP 探测、readiness、restart 和进程生命周期。
- `launch_plan.rs`
  - custom / packaged / dev 三类启动计划解析。
- `runtime_paths.rs`
  - packaged root、resource 路径、开发态源码根目录探测。
- `process_control.rs`
  - graceful / force stop 与等待策略。
- `packaged_webui.rs`、`webui_paths.rs`
  - 打包 WebUI 与 fallback 资源路径决策。

backend 子系统对上提供统一的“后端可否管理、如何启动、何时算 ready”的运行时边界。

### 2.3 window / tray 子系统

- `window/`
  - 主窗口 show/hide/reload、startup loading 注入和窗口动作编排。
- `tray/`
  - 托盘菜单、文案刷新、重启事件和初始化。
- `shell_locale.rs`
  - 壳层 locale 归一化、托盘文案映射和 locale 缓存读写。
- `startup_mode.rs`
  - `loading` / `panel-update` 启动模式判定。

这一层负责桌面交互体验，不直接处理 backend 细节。

### 2.4 lifecycle 子系统

- `lifecycle/`
  - ExitRequested / Exit 分支、清理流程和退出状态包装。
- `exit_state.rs`
  - 退出状态机。
- `restart_backend_flow.rs`
  - bridge / tray 共用的重启任务入口与并发门禁。

这一层保证退出和重启流程串行、可追踪、可降级。

### 2.5 bridge 与桌面更新

- bridge/desktop.rs 与 bridge/commands.rs：Desktop Bridge 和本机能力调用。
- bridge/plugin_ui_extensions.rs：插件界面权限与安全边界。
- `bridge/updater.rs` 负责自有发行版检查、安装包选择、流式下载和 SHA-256 校验。
- `bridge/updater_messages.rs` 和 `bridge/updater_types.rs` 保存手动安装说明和 IPC 返回结构。
- desktop_state.rs：桌面偏好共用的数据路径。

用户从主窗口主动检查更新。安装命令继续拒绝自动安装，修复入口打开自有 HaulBot 下载页。

## 3. 共享状态与配置边界

### 3.1 `desktop_state.json`

- 共享路径由 `desktop_state.rs` 统一解析。
- 路径优先级：`ASTRBOT_ROOT/data/desktop_state.json` -> 打包根目录下的 `data/desktop_state.json`。
- `shell_locale.rs` 维护 `locale` 字段。
- `desktop_settings.rs` 维护启动与窗口设置。`startupTheme` 记录 Dashboard 的浅色、深色或跟随系统偏好；未保存时启动页跟随系统。插件界面扩展字段中，`pluginUiExtensionsEnabled` 默认 `true`，`pluginUiExtensionGrants` 默认空数组；总开关只决定是否允许使用扩展，实际加载仍需逐个插件授权。

当前维护约定是：各模块共用同一个状态文件，但只管理自己的字段；共享锁覆盖完整的读改写，避免并发更新互相覆盖，读取和损坏文件修复也使用同一把锁。Desktop 设置缓存把持久化与缓存更新串行化；未知字段保留避免丢弃其他模块的配置。

清理本机数据时，Desktop 等待已开始的文件操作结束，再暂时停用该状态文件。清理期间窗口可以读取已缓存的关闭偏好，清理成功才重置缓存。清理进程只通过退出码向桌面日志报告失败阶段，不回传原始数据库、授权和文件错误。

### 3.2 更新来源

仅使用 `Hzllo/HaulBot-desktop` 的 GitHub Releases 完整安装包。Tauri 不生成自动更新资产，不提供 stable/nightly 切换。

### 3.3 资源与根目录解析

- `runtime_paths.rs` 负责 packaged root、workspace root 和资源路径探测。
- Tauri 资源路径支持直接资源路径和 `_up_/resources` 候选；`launch_plan.rs` 会把每个候选视为完整的 backend/WebUI 根，不跨根混用资源。
- 正式构建会把最终 `runtime-manifest.json` 的 SHA-256 编入可执行文件；打包态只接受 manifest 摘要与当前可执行文件一致的候选。
- `launch_plan.rs` 校验 Desktop/Core/WebUI 版本、manifest 路径、WebUI marker、index 和入口摘要，再决定 backend cwd、root_dir 和 webui_dir。
- packaged Core 最低要求为 `4.26.0`，因为打包态 readiness 必须通过 `/api/v1/stats/versions` 核对实际运行的 Core/code/WebUI。该限制不应用于 debug/dev 启动计划或显式外部 backend。

## 4. 主要流程

### 4.1 打包资源生成与身份绑定

1. `scripts/prepare-resources.mjs all` 从同一个 AstrBot checkout 依次准备 WebUI 和 backend，避免两次任务之间 source ref 漂移。
2. `resource-identity.mjs` 要求 Core `>=4.26.0`，写入 WebUI `assets/version`，并校验 index 及其本地 JavaScript/CSS 入口。
3. `runtime-manifest.mjs` 生成 backend manifest；最终 attestation 加入 Desktop/Core/source 信息以及 WebUI marker/index/入口摘要。
4. `src-tauri/build.rs` 对最终 manifest 原始字节计算 SHA-256 并编入可执行文件；release 构建缺少 manifest 时直接失败。

`scripts/build-environment.mjs` 统一校验构建环境；backend 复制源码后、生成最终资源身份前，将 test 地址写入 Core 副本的 TMS、Data 以及跟随 Data API 的 MCP 基地址常量，原 checkout 与源码调试覆盖规则不变。资源 checkpoint 区分环境及地址输入的摘要；运行时不读取构建环境选项。操作参数见 [开发指南](development.md#test--prod-安装包)。

飞书数字员工的 Node.js 24.13.0 与官方 Lark CLI 1.0.100 只在复制后的
`backend/app/astrbot/builtin_stars/haulbot_feishu_employee/runtime/` 生成，worker 源码来自同一固定 Core 提交。
构建验证官方归档 SHA-256、目标架构、版本及许可证，并将 worker、来源记录、运行时与许可证逐文件摘要写入 manifest 的 `feishuEmployee`。
macOS 在嵌套签名后、Rust 编译前刷新两个可执行文件的最终摘要；若 worker 或许可证同期变化则拒绝继续。
Rust 启动检查这些文件的路径归属及摘要，拒绝缺失、篡改或指向资源根外的文件。插件用私有绝对路径启动运行时，不向全局 PATH 安装程序。
Windows 安装清理也覆盖安装根内的 Node/CLI；worker 的 stdin EOF 和插件终止协议负责在 Core 关闭时结束私有进程。
完整构建在资源准备后运行对应 Rust 校验单测与 rustfmt，再生成安装包。

工作台浏览器复用上述随包 Node。Playwright CLI 和 SDK 由 Core 插件锁定版本，Desktop 在
`backend/app/astrbot/builtin_stars/haulbot_browser/node_modules/` 安装并校验依赖。
Chromium 不进入安装包，用户使用时缺少兼容浏览器才由插件引导安装。

本地向量模型资源由 `scripts/backend/embedding-runtime.mjs` 准备，供 Core 的 `haulbot_local_embedding`（知识库）使用。
默认 GGUF、目标平台推理 wheel 和许可证卡片来自 Desktop 源码的 `third_party/embedding/`，构建时校验固定摘要，不通过网络补齐。
GGUF 与许可证位于 `backend/models`，llama-cpp-python 与 diskcache 安装在 Core 随包 CPython 中。
manifest 的 `embedding` 记录平台、模型、推理库和逐文件摘要；Node 资源检查与 Rust 启动检查均验证路径归属和内容摘要，拒绝未登记文件。
签名后定稿只允许 native 库字节变化，拒绝同期修改模型或 Python 源码；最终 manifest 仍与桌面可执行文件绑定。

官方知识库文档来自同一 Core 提交内的 `astrbot/core/knowledge_base/official_documents/`，复制到 `backend/app/` 下的同名目录。`official-knowledge-base.mjs` 对照源目录生成必需的 `officialKnowledgeBase` 清单，记录名称、包内根目录以及相对该目录的文件路径和 SHA-256。
文档递归枚举且不限制扩展名；Node 资源检查、CI 冒烟与 `launch_plan.rs` 拒绝漏文件、额外文件、摘要变化、非法路径和文档目录链上的符号链接。构建记录保留完整清单，清单继续由桌面可执行文件的 manifest 摘要绑定。

长期记忆由 Core 直接连接 TMS bootstrap 下发的远程记忆服务，安装包不带本地记忆运行时，Desktop 也不为记忆设置目录或环境变量。
Rust 继续只托管一个 Core Child，不解析业务模型配置。包内模型与代码只读，运行时禁写 pyc。

### 4.2 启动流程

1. `app_runtime.rs` 初始化 Tauri 插件、窗口事件、页面加载事件和托盘，并在显示主窗口前应用启动主题。
2. 启动页加载完成或等待 2 秒后开始后端启动流程。`startup_task.rs` 异步解析启动计划；打包态从 direct / `_up_/resources` 中选取与可执行文件绑定的完整资源根，开发态仍使用独立的 dev/custom 计划。
3. 托管进程确认旧内核已退出后，仅在打包版默认 `~/.haulbot` 根检查 `data/account-owner.json`。标记缺失时先调用已校验的随包 Python 和 `launch_backend.py --reset-local-data`。该入口在内核打开数据库和日志之前运行，由 Core 清理本机授权、`data` 和 `logs` 并在成功后写入新标记。Desktop 请求 WebView 清除站点数据，并清理重启令牌和桌面权限缓存。WebUI 在登录时按数据标识的变化清空本地存储和会话存储。清理失败时不启动内核。开发环境和自定义目录不执行自动清理。
4. backend readiness 在接受已运行或刚拉起的打包 backend 前，校验 `/api/v1/stats/versions`，并核对实际送出的 index 和 manifest 声明的入口摘要。
5. backend ready 后用 manifest 摘要生成的 `astrbot_bundle` 查询参数导航主窗口；失败时进入可见的 startup error 路径。
6. 页面加载过程中按来源策略注入 desktop bridge，并在需要时注入 startup loading mode。Dashboard 未在 10 秒内报告加载完成时，桌面端用原生对话框提示。

### 4.3 bridge 注入与桌面交互流程

1. `bridge/origin_policy.rs` 判断当前页面是否允许注入 desktop bridge。
2. `bridge/desktop.rs` 把 bootstrap 脚本注入 WebView。
3. WebUI 通过 `bridge/commands.rs` 调用 desktop IPC。
4. 插件设置页请求界面授权时，bootstrap 在主文档按实际 iframe 的 `contentWindow` 和同源插件视图地址识别插件；`bridge/plugin_ui_extensions.rs` 负责决策与单弹窗占用，原生确认成功后才持久化授权并更新缓存。
5. bootstrap 读取 Desktop 总开关与授权名单，再用当前登录令牌读取 Core 插件列表，只加载两者交集中 `activated === true` 的插件脚本；脚本响应还需通过 JavaScript 类型、非空、单脚本 `8 MiB` 和页面总预算 `32 MiB` 限制，最多两个脚本并发读取。独立全局状态保证 Started/Finished 重入、令牌同步和授权回复不会重复插入脚本。
6. 托盘可停用全部扩展或清除授权；两者在保存成功后刷新主窗口，使已执行脚本失效。协议与安全边界见 `docs/plugin-ui-extensions.md`。
7. tray / window 子系统根据当前 locale 和窗口状态刷新文案与可见性。

### 4.4 手动更新

1. 用户选择「更新 HaulBot」后，`desktop_bridge_check_app_update` 才匿名查询 `releases/latest`。测试包跳过查询。正式版必须匹配 `HaulBot vX.Y.Z` 和对应标签。未发布、无更新和请求失败分别处理。
2. 只有更高版本才匹配当前平台的生产安装包。原生层保存本次选定的文件名、大小和 GitHub 资产的 SHA-256 摘要。只有主窗口的 Dashboard 可以检查和下载，下载请求只能传入已检查的版本号。
3. `desktop_bridge_download_app_update` 在阻塞线程中将安装包分块写入系统下载目录的临时文件，通过 `astrbot://app-update-progress` 报告百分比。校验大小、摘要并设置系统下载安全标记后才保留最终文件。失败时丢弃临时文件，不覆盖已有文件。
4. 用户退出后手动安装。普通浏览器可独立检查公开版本，通过系统对应的按钮直接下载完整安装包，不调用原生文件接口。

### 4.5 重启流程

1. 触发源来自 tray 菜单或 bridge IPC。
2. `restart_backend_flow.rs` 统一处理并发门禁。
3. `backend/restart.rs` 和 `backend/restart_strategy.rs` 决定 graceful 或 fallback 路径。
4. 完成后刷新 bridge / tray 侧可观察状态。

TMS 换号复用同一重启门禁。Core 核实新身份与本机归属不同后，登录页通过 `window.astrbotDesktop.switchAccount(requestId)` 传入随机请求 ID，不传账号密码或令牌。主窗口原生确认框默认取消。确认前以及旧进程停止后都要核对 `data/account-switch.json` 中的请求 ID。核对通过后才移除归属标记，按启动流程执行清理并拉起新内核。此时 WebUI 再登录，旧账号的会话不能跨过重启。

### 4.6 退出流程

1. `lifecycle/events.rs` 在 `ExitRequested` 阶段先阻止直接退出。
2. `exit_state.rs` 尝试进入清理态。
3. `lifecycle/cleanup.rs` 异步停止 backend 并完成清理。
4. 清理完成后放行退出；`Exit` 分支保留 fallback 清理路径。

## 5. 脚本与校验面

- `scripts/prepare-resources.mjs`
  - 资源准备编排入口。
- `scripts/prepare-resources/source-repo.mjs`
  - 源码仓库 URL/ref、clone/fetch/checkout。
- `scripts/prepare-resources/version-sync.mjs`
  - 桌面版本同步。
- `scripts/prepare-resources/resource-identity.mjs`
  - packaged Core 最低能力门禁、WebUI marker/index/入口校验，以及最终 Core/WebUI attestation。
- `scripts/prepare-resources/backend-runtime.mjs`
  - CPython runtime 准备。
- `scripts/prepare-resources/mode-tasks.mjs`
  - WebUI / backend 资源准备任务。
- `scripts/prepare-resources/desktop-bridge-checks.mjs`
  - bridge 工件校验。
- `scripts/backend/runtime-manifest.mjs`
  - backend runtime manifest 字段、相对路径和 source identity 生成规则。

当前本地和 CI 主要通过 `make lint`、`make test`、`check-rust.yml`、`check-scripts.yml` 维持这些边界。
