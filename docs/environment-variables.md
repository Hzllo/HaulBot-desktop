# HaulBot Desktop 环境变量清单

更新时间：2026-12-03


## 1. 桌面运行时直接读取（`src-tauri`）

| 变量 | 用途 | 默认值/行为 |
| --- | --- | --- |
| `ASTRBOT_BACKEND_URL` | 后端基础 URL | 默认 `http://127.0.0.1:6185/` |
| `ASTRBOT_BACKEND_AUTO_START` | 是否自动拉起后端 | 默认 `1`（启用） |
| `ASTRBOT_BACKEND_TIMEOUT_MS` | 后端就绪等待超时 | 开发模式默认 `20000`；打包模式默认回退 `900000` |
| `ASTRBOT_BACKEND_STARTUP_IDLE_TIMEOUT_MS` | 后端启动 heartbeat 空闲超时 | 默认 `60000`，范围 `5000~900000` |
| `ASTRBOT_BACKEND_READY_HTTP_PATH` | 就绪探针 HTTP 路径 | 默认 `/api/stat/start-time` |
| `ASTRBOT_BACKEND_READY_PROBE_TIMEOUT_MS` | 就绪探针单次超时 | 默认回退到 `ASTRBOT_BACKEND_PING_TIMEOUT_MS` |
| `ASTRBOT_BACKEND_READY_POLL_INTERVAL_MS` | 就绪轮询间隔 | 默认 `300`，并按边界 clamp |
| `ASTRBOT_BACKEND_PING_TIMEOUT_MS` | 后端 ping 超时 | 默认 `5000`，范围 `50~30000` |
| `ASTRBOT_BRIDGE_BACKEND_PING_TIMEOUT_MS` | 桥接层 ping 超时 | 默认回退到 `ASTRBOT_BACKEND_PING_TIMEOUT_MS` |
| `ASTRBOT_BACKEND_CMD` | 后端启动命令覆盖 | 未设置则按 launch plan 推导 |
| `ASTRBOT_BACKEND_CWD` | 后端工作目录覆盖 | 未设置则按 launch plan 推导 |
| `ASTRBOT_WEBUI_DIR` | 自定义/开发启动时的 WebUI 目录覆盖 | 打包版忽略该变量，以保证 Core 与 WebUI 来自同一已校验资源包 |
| `ASTRBOT_ROOT` | AstrBot 根目录 | 未设置则按打包/临时目录回退 |
| `ASTRBOT_DASHBOARD_HOST` | 后端读取的 dashboard host 变量 | 若 `DASHBOARD_HOST` 与本变量都未设置，打包态桌面默认写入 `DASHBOARD_HOST=127.0.0.1` |
| `ASTRBOT_DASHBOARD_PORT` | 后端读取的 dashboard port 变量 | 若 `DASHBOARD_PORT` 与本变量都未设置，打包态桌面默认写入 `DASHBOARD_PORT=6185` |
| `ASTRBOT_DESKTOP_EXTRA_PATH` | 启动后端时追加 PATH | 未设置则不追加 |
| `ASTRBOT_DESKTOP_LOCALE` | 托盘/壳层文案语言 | 默认 `zh-CN` |
| `ASTRBOT_DESKTOP_LOG_PATH` | 桌面日志文件路径覆盖 | 未设置则回退到 `ASTRBOT_ROOT/logs/desktop.log` 或临时目录 |
| `ASTRBOT_DESKTOP_STARTUP_MODE` | 启动画面模式提示 | 未设置则自动判定 `loading/panel-update` |

### 外部后端与托管后端的地址

`ASTRBOT_BACKEND_URL` 设置桌面端连接的地址，不会改变后端子进程实际使用的 dashboard host/port；后者由 `DASHBOARD_HOST` / `ASTRBOT_DASHBOARD_HOST`、对应端口变量及 `cmd_config.json` 决定。由桌面端托管后端时，这两组配置应指向同一个后端监听端点。

如果只需连接独立运行的本机或远端后端，请同时设置 `ASTRBOT_BACKEND_URL` 和 `ASTRBOT_BACKEND_AUTO_START=0`。首次连接时，地址可达就使用已有服务；地址不可达则报告错误，不自动创建替代后端。非托管后端通过后端 API 重启；重启超时后，桌面端不会自动启动一个托管进程来替代它。

托管进程停止后的重启及 Windows 更新准备，会检查配置地址是否仍有 TCP listener。非回环地址可能是本机局域网地址或指向本机的域名，因此不会仅因地址不是 `localhost` 就跳过检查。如果配置地址指向独立远端服务或持续监听的反向代理，TCP listener 仍存在时会保守拒绝替代启动；该检查无法判断代理后的旧进程是否已经退出。

## 2. 源码与资源准备（开发态运行时 / `prepare-resources` / backend build）

| 变量 | 用途 | 默认值/行为 |
| --- | --- | --- |
| `ASTRBOT_SOURCE_DIR` | 源码目录覆盖 | 运行时未设置则自动探测；脚本未设置则用 `vendor/AstrBot` |
| `ASTRBOT_SOURCE_GIT_URL` | 资源准备时源仓库 URL | 默认 `https://github.com/Hzllo/AstrBot.git` |
| `ASTRBOT_SOURCE_GIT_REF` | 源仓库分支、tag 或提交 | 默认 `master`；安装包构建在开始时解析并固定实际 SHA |
| `ASTRBOT_SOURCE_GIT_REF_IS_COMMIT` | 将 ref 明确标记为 commit | 默认关闭 |
| `ASTRBOT_DESKTOP_VERSION` | 桌面版本号覆盖 | 默认读取源码 `pyproject.toml` |
| `ASTRBOT_DESKTOP_RELEASE_BASE_URL` | dashboard release 跳转基地址 | 默认 `https://github.com/Hzllo/HaulBot-desktop/releases` |
| `ASTRBOT_DESKTOP_STRICT_BRIDGE_EXPECTATIONS` | bridge 产物校验严格模式 | 默认关闭 |
| `ASTRBOT_PBS_RELEASE` | python-build-standalone release | 默认 `20260211` |
| `ASTRBOT_PBS_VERSION` | python-build-standalone Python 版本 | 默认 `3.12.12` |
| `ASTRBOT_DESKTOP_BACKEND_RUNTIME` | 外部后端 runtime 根目录 | 存在时优先使用 |
| `ASTRBOT_DESKTOP_CPYTHON_HOME` | 外部 CPython 根目录 | 作为 bundled runtime 回退 |
| `ASTRBOT_DESKTOP_TARGET_ARCH` | 显式指定资源准备阶段要打包的桌面目标架构 | 默认空；未设置时回退到当前 Node 进程架构，CI 建议显式传 `amd64` 或 `arm64` |
| `VITE_HAULBOT_VIRTUAL_PERSON_COLLECTION_RANGE` | WebUI 构建时虚拟人初始化的默认时间范围 | 默认 `3m`，可选 `1m`、`3m`、`6m`、`1y` |
| `VITE_HAULBOT_SHOW_PLUGIN_MARKET` | WebUI 构建时是否显示插件市场入口 | 默认 `0`，设置为 `1` 显示 |
| `ASTRBOT_DESKTOP_WINDOWS_ARM_BACKEND_ARCH` | Windows ARM64 构建时覆盖 bundled backend Python 架构 | 默认空；在 Windows ARM64 上默认为 `amd64`，可显式设为 `amd64`/`x64` 或 `arm64`/`aarch64` |

## 3. 桌面进程写入给后端子进程

| 变量 | 用途 | 默认值/行为 |
| --- | --- | --- |
| `ASTRBOT_DESKTOP_CLIENT` | 标记桌面客户端环境 | 打包态启动后端时写入 `1` |
| `ASTRBOT_DESKTOP_MANAGED` | 标记后端由桌面进程托管 | 桌面端启动后端时写入 `1`（包括开发态与打包态） |
| `ASTRBOT_DESKTOP_PLUGIN_UI_EXTENSIONS` | 标记 Desktop 支持逐个授权的插件界面扩展 | 桌面端启动托管后端时写入 `1`（包括开发态与打包态）；插件应据此检测能力，协议见 `docs/plugin-ui-extensions.md` |
| `ASTRBOT_INSTALLATION_SOURCE` | 标记 AstrBot 匿名指标中的安装来源 | 打包态启动后端时写入 `desktop` |
| `ASTRBOT_BACKEND_STARTUP_HEARTBEAT_PATH` | 桌面端写给后端启动器的 heartbeat 文件路径 | 打包态默认写到 `ASTRBOT_ROOT/data/backend-startup-heartbeat.json` |
| `HAULBOT_EMBEDDING_MODEL_PATH` | Core 内置本地向量模型 `haulbot_local_embedding` 的 GGUF 路径 | 包内启动器固定为实际 backend 资源根下的 `models/bge-small-zh-v1.5-f16.gguf`，覆盖继承值 |
| `PYTHONDONTWRITEBYTECODE` | 禁止运行时向已校验资源写入 pyc | 包内启动器写入 `1` 并设置 `sys.dont_write_bytecode` |

### Windows 内置后端的 SSL 密钥日志隔离

Windows 打包模式启动内置 Python 后端时，会从后端子进程环境中移除继承的 `SSLKEYLOGFILE`。部分 Windows Python/OpenSSL 打包运行时在设置该变量后创建 SSL context 时可能退出；移除它会关闭该内置后端的 TLS 密钥日志功能。

此处理只影响 Windows 内置后端子进程，不修改用户或系统的环境变量，也不清理自定义后端命令、Linux 或 macOS 后端的 `SSLKEYLOGFILE`。检测到继承值时，桌面日志会记录 `clearing inherited SSLKEYLOGFILE for packaged backend runtime`，只记录变量名，不记录变量值或密钥日志路径。

如果旧版本的 `backend.log` 出现 `OPENSSL_Uplink(...,08): no OPENSSL_Applink`，且桌面端提示 `Backend process exited before becoming reachable: exit code: 1`，可以检查启动环境中是否设置了 `SSLKEYLOGFILE`。临时排查时，先完全退出已有的 HaulBot Desktop，再从 PowerShell 启动一个不继承该变量的实例；请将示例路径替换为实际安装路径：

```powershell
Remove-Item Env:SSLKEYLOGFILE -ErrorAction SilentlyContinue
& "C:\Path\To\HaulBot.exe"
```

上述命令只修改当前 PowerShell 的进程环境，并影响之后从该终端启动的子进程，无需删除用户或系统环境变量。通过这种方式启动的后端不会使用该变量写入 TLS 密钥日志。

### 局域网访问 WebUI

桌面端默认写入 `DASHBOARD_HOST=127.0.0.1`，因此 WebUI 默认仅允许本机访问。如果需要从同一局域网内的其他设备访问，推荐编辑 AstrBot 命令配置：

```text
~/.haulbot/data/cmd_config.json
```

Windows 对应路径通常为 `C:\Users\<用户名>\.haulbot\data\cmd_config.json`。

```json
{
  "dashboard": {
    "host": "0.0.0.0",
    "port": 6185
  }
}
```

设置后需要完全退出并重新启动 HaulBot Desktop，再通过 `http://<主机内网 IP>:6185/` 访问。开启前请确认系统防火墙允许端口 `6185`，并避免在不可信网络或公网环境暴露该端口。如需恢复默认本机访问，可将 `dashboard.host` 设回 `127.0.0.1` 后重启应用。

环境变量优先级高于 `cmd_config.json`。如果同时设置了 `ASTRBOT_DASHBOARD_HOST` / `DASHBOARD_HOST` 或 `ASTRBOT_DASHBOARD_PORT` / `DASHBOARD_PORT`，桌面端会优先保留环境变量值。

## 4. HaulBot 构建与发行

默认从自有 Core master 构建，开始时固定 SHA 并记录到 dist/build-source.json。ASTRBOT_SOURCE_DIR 仅在明确需要本地源码时指定；取本地干净 HEAD，同时给 ref 时必须匹配，不强制覆盖修改。安装包内核/WebUI均取同一 checkout。Node 24.13.0、pnpm 10.28.2、Rust 1.93.1，构建用 Python 3.12。完整步骤见 [开发文档](development.md#构建与源码选择)。

| 变量 | 用途 | 默认值/行为 |
| --- | --- | --- |
| `HAULBOT_BUILD_ENV` | 构建时固定安装包环境 | 未设置为 `prod`；只接受 `prod` / `test`，非法值失败；不用于运行时切换 |
| `HAULBOT_TEST_TMS_BASE_URL` | test 包的 TMS 基地址 | test 必填；prod 忽略；GitHub 从同名 Actions secret 读取，本地由受控环境注入 |
| `HAULBOT_TEST_DATA_BASE_URL` | test 包的 Data 基地址 | test 必填；prod 忽略；配置来源同上 |

地址校验、双端占位命令及产物命名见 [test / prod 安装包](development.md#test--prod-安装包)。这三个变量与 Core 源码调试地址变量独立，`make clean-env` 会清理它们。

一期不读取 updater 的 stable/nightly endpoint、官方 updater 公钥或 R2 配置。更新和修复安装都使用自有下载入口。原生自动更新模块由手动分发流程取代。
