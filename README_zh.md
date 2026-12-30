# HaulBot 桌面端

HAULGO LOGISTICS 基于 AstrBot 与 AstrBot Desktop 维护的自有桌面发行版。核心源码在 [Hzllo/AstrBot](https://github.com/Hzllo/AstrBot)，桌面源码在本仓库。保留上游来源、著作权与 AGPL 许可证。

一期目标为 Windows x64 的 NSIS exe 与 macOS Apple Silicon 的 DMG，均内置 Python 内核、WebUI 和 CPython。安装后配置模型服务；额外 MCP 工具可能仍需 Node.js 或 uv。数据与日志位于 ~/.haulbot，不自动迁移官方数据。

工作台浏览器随包提供 Playwright CLI 和 SDK，共用飞书数字员工的 Node.js。安装包不含 Chromium，使用时未找到兼容浏览器才提示用户安装。

Windows 试用包未签名，Mac 试用包采用 ad-hoc 签名且尚未 Apple 公证。正式分发需平台签名及 Mac 公证。现有低分辨率标识仅作试用素材，正式版需高清母版。

**从未隔离账号的版本升级后，首次启动会直接清空本机旧数据和授权，包括应用内工作区、备份和日志。** 请先把要保留的文件和备份导出到 `~/.haulbot` 以外。安装程序、外部文件和云端数据保留。

此后同一 TMS 账号退出再登录会保留数据。更换账号时，桌面端会先提示。选择「取消」可保留原数据，选择「清空并切换」后需重新配置。详见[本机数据与迁移](docs/data-migration.md)。

打开「选项 → 更新 HaulBot」才会检查 [HaulBot 正式版本](https://github.com/Hzllo/HaulBot-desktop/releases)。桌面端可将匹配的安装包下载至系统下载目录并校验 SHA-256。请先完全退出应用再手动安装。测试包单独分发。

先读 [AGENTS.md](AGENTS.md) 和 [文档索引](docs/README.md)。main 只同步官方桌面 main，master 是自有产品基线，需求从 master 建分支。核心/WebUI在独立的 Hzllo/AstrBot 定制维护。

桌面构建默认下载 Hzllo/AstrBot master 到 vendor/AstrBot，并在开始时固定 SHA，内核与 WebUI 使用同一份源码。可显式指定 ASTRBOT_SOURCE_GIT_REF 或本地 ASTRBOT_SOURCE_DIR；没有相邻本地仓库也能构建。完整步骤见 [开发文档](docs/development.md#构建与源码选择)。

产物位于 `dist/`，含校验和、精确源码归档和构建记录。CI 由人工触发，默认只上传 Actions artifacts。在两仓均选择 `master`、构建环境为 `prod` 且勾选 `publish_release` 时，双平台成功并校验通过后才公开发布。详见 [CI 与发行](docs/development.md#ci-与发行)。

应用与安装器保留原白底圆角图标。界面和启动标识使用新提供的 ICO，最大为64×64，保持正方形画布及等比例显示。素材位于 branding/ 和 src-tauri/icons/。
