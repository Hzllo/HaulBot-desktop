# HaulBot 桌面端

HAULGO LOGISTICS 基于 AstrBot 与 AstrBot Desktop 维护的自有桌面发行版。核心源码在 [Hzllo/AstrBot](https://github.com/Hzllo/AstrBot)，桌面源码在本仓库。保留上游来源、著作权与 AGPL 许可证。

一期交付 macOS Apple Silicon 内部试用 DMG。打开镜像，将 HaulBot 拖入 Applications，启动后配置模型服务。内置 CPython；额外 MCP 工具可能仍需 Node.js 或 uv。数据与日志位于 ~/.haulbot，不会迁移原有 ~/.astrbot。

试用包采用 ad-hoc 签名，尚未 Apple 公证；不要求用户关闭 Gatekeeper。正式分发需 Developer ID 签名和公证。现有低分辨率标识仅作试用素材，正式版需高清母版。

手动更新：从原安装来源取得完整 HaulBot DMG，备份 ~/.haulbot，退出、覆盖安装并重启。检查与修复不会下载官方包。[自有下载入口](https://github.com/Hzllo/HaulBot-desktop/releases) 暂时可能没有已发布安装包，本次以本地交付为准。

构建工具、冻结源码命令和许可证要求见 [英文 README](README.md)。产物位于 dist/，含校验和、精确源码归档和构建记录。CI 仅人工触发、上传 arm64 产物，不自动发布。
