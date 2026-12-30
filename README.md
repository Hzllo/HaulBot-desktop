# HaulBot Desktop

HaulBot is the HAULGO LOGISTICS desktop distribution of [AstrBot](https://github.com/AstrBotDevs/AstrBot), built from our [Core fork](https://github.com/Hzllo/AstrBot) and upstream [AstrBot Desktop](https://github.com/AstrBotDevs/AstrBot-desktop).

HaulBot targets Windows x64 (NSIS exe) and macOS 14+ Apple Silicon (DMG). Each installer bundles Core, WebUI, CPython, a local BGE embedding model for knowledge bases, and the Feishu employee plugin's private Node.js 24.13.0 and official Lark CLI 1.0.100. The plugin requires no separate runtime installation. Long-term memory uses the remote service assigned by the TMS bootstrap; no local memory runtime is bundled. Configure your model provider after installation. Other MCP tools may require their own programs.

The built-in browser plugin shares this Node runtime and includes the Playwright CLI and SDK. If it finds no compatible browser, it asks the user before downloading Chromium.

The Windows trial is unsigned; the Mac trial is ad-hoc signed and not Apple notarized. Formal external distribution requires platform signing and macOS notarization. Only systems actually tested are validated by the build record.

## Data and updates

Data and logs live under ~/.haulbot. HaulBot does not import or overwrite ~/.astrbot. The default WebUI is local at 127.0.0.1:6185; stop or reconfigure another application occupying this port.

**The first launch after upgrading from a release without account isolation permanently clears legacy HaulBot data and local authorizations without prompting.** This includes in-app workspaces, backups and logs. Export any files you need outside `~/.haulbot` before upgrading. External files, cloud data and the installed application are kept.

Each computer keeps one local TMS account's data. Signing out and returning to the same account preserves it. Switching to another verified account requires confirmation in the desktop app. Cancel to keep the previous data, or choose **Delete and switch** to start fresh. See [local data and migration](docs/data-migration.md).

Choose **Options → Update HaulBot** to check [HaulBot Releases](https://github.com/Hzllo/HaulBot-desktop/releases) for a newer stable version. The desktop app can download the matching installer to Downloads and verify its SHA-256 digest. Back up `~/.haulbot`, quit HaulBot and install manually. Test builds are distributed separately. Startup never polls for releases.

## Build installers

Use an Apple Silicon Mac, Command Line Tools, Python 3.12, Node 24.13.0 with npm, pnpm 10.28.2 and Rust 1.93.1 with rustfmt/clippy and a native C/C++ compiler. Install dependencies with pnpm install --frozen-lockfile. Run make lint and make test. Then run:

    pnpm run build:macos-arm64

On x64 Windows with PowerShell 7, run pnpm run build:windows-x64.

Installers default to production. Select `test` with `HAULBOT_BUILD_ENV` locally or the Actions `build_env` input and provide both test URL secrets; see [environment selection](docs/development.md#test--prod-安装包).

By default, builds fetch Hzllo/AstrBot master into vendor/AstrBot and freeze its commit before preparing Core and WebUI. Set ASTRBOT_SOURCE_GIT_REF for a tag or exact commit, or explicitly set ASTRBOT_SOURCE_DIR to use a clean local checkout. No adjacent local repository is required. Desktop/Core/WebUI use the same compatibility version; sync and commit version files before packaging a different Core version. See [development](docs/development.md#构建与源码选择).

The default BGE GGUF model, both platform inference wheels and their license cards are checked into [third_party/embedding](third_party/embedding/). Packaging reads these files locally and verifies their pinned SHA-256; missing or changed files fail the build. Other build dependencies still use their existing package managers.

The `dist/` folder contains the installer, SHA-256 checksum, Core and Desktop source archives and a build record with the product version, commits, dependencies and signing status. Manual builds upload Actions artifacts by default. On `master`, selecting `publish_release` for a production build of Core `master` publishes both verified installers and corresponding sources to GitHub. See [CI and releases](docs/development.md#ci-与发行).

Native application and installer icons use the original white rounded square artwork. UI and startup marks use the supplied ICO, which is at most 64×64, and preserve its square canvas. Artwork is kept under branding/ and src-tauri/icons/.

## Maintaining the fork

Both forks use main for upstream synchronization and master for HaulBot product development. Core main tracks upstream master; Desktop main tracks upstream main. Create requirement and synchronization branches from product master, verify before merging back, and build the pinned combination. Internal astrbot names, plugin contracts and Desktop Bridge names remain intact. Start at [AGENTS.md](AGENTS.md) and the [documentation index](docs/README.md).

## Source and license

Both forks retain upstream history and copyright. Core is AGPL-3.0-or-later; Desktop is AGPL-3.0. See [LICENSE](LICENSE). HaulBot modifications are by HAULGO LOGISTICS, 2026-12-01. Distribute matching Core, WebUI and Desktop source and build scripts alongside the installer; Core and Desktop license texts are included in the app. A network deployment must offer the modified corresponding source to remote users under AGPL section 13.

[Source](https://github.com/Hzllo/HaulBot-desktop) · [Core](https://github.com/Hzllo/AstrBot) · [Upstream documentation](https://docs.astrbot.app)
