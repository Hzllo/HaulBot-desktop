# HaulBot 桌面端

HAULGO LOGISTICS 基于 AstrBot 与 AstrBot Desktop 维护的自有桌面发行版。核心源码在 [Hzllo/AstrBot](https://github.com/Hzllo/AstrBot)，桌面源码在本仓库。保留上游来源、著作权与 AGPL 许可证。

一期目标为 Windows x64 的 NSIS exe 与 macOS Apple Silicon 的 DMG，均内置 Python 内核、WebUI 和 CPython。安装后配置模型服务；额外 MCP 工具可能仍需 Node.js 或 uv。数据与日志位于 ~/.haulbot，不自动迁移官方数据。

Windows 试用包未签名，Mac 试用包采用 ad-hoc 签名且尚未 Apple 公证。正式分发需平台签名及 Mac 公证。现有低分辨率标识仅作试用素材，正式版需高清母版。

手动更新：从原安装来源取得完整 HaulBot 安装包，备份 ~/.haulbot，退出、覆盖安装并重启。检查与修复不会下载官方包。[自有下载入口](https://github.com/Hzllo/HaulBot-desktop/releases) 暂时可能没有已发布安装包，本次以本地交付为准。

先读 [AGENTS.md](AGENTS.md) 和 [文档索引](docs/README.md)。main 只同步官方桌面 main，master 是自有产品基线，需求从 master 建分支。核心/WebUI在独立的 Hzllo/AstrBot 定制维护。

桌面构建默认下载 Hzllo/AstrBot master 到 vendor/AstrBot，并在开始时固定 SHA，内核与 WebUI 使用同一份源码。可显式指定 ASTRBOT_SOURCE_GIT_REF 或本地 ASTRBOT_SOURCE_DIR；没有相邻本地仓库也能构建。完整步骤见 [开发文档](docs/development.md#构建与源码选择)。

产物位于 dist/，含校验和、精确源码归档和构建记录。CI 打包由人工触发，先选定一个核心 SHA 再构建 Windows/macOS，只上传 artifact，不自动发布；需求分支修改打包工作流文件时只运行语法检查。

应用与安装器保留原白底圆角图标。界面和启动标识使用新提供的 ICO，最大为64×64，保持正方形画布及等比例显示。素材位于 branding/ 和 src-tauri/icons/。
