# HaulBot Desktop

HaulBot is the HAULGO LOGISTICS desktop distribution of [AstrBot](https://github.com/AstrBotDevs/AstrBot), built from our [Core fork](https://github.com/Hzllo/AstrBot) and upstream [AstrBot Desktop](https://github.com/AstrBotDevs/AstrBot-desktop).

Phase 1 provides an internal trial for macOS Apple Silicon. The DMG bundles Core, WebUI and CPython. Drag HaulBot into Applications and configure your model provider. Additional MCP tools may require Node.js or uv separately.

The trial is ad-hoc signed and not Apple notarized. Do not disable Gatekeeper. Formal external distribution requires Developer ID signing and notarization. Only the actual test macOS environment is validated by the build record.

## Data and updates

Data and logs live under ~/.haulbot. HaulBot does not import or overwrite ~/.astrbot. The default WebUI is local at 127.0.0.1:6185; stop or reconfigure another application occupying this port.

Updates are manual: obtain a complete HaulBot DMG from your installation source, back up ~/.haulbot, quit the app, replace it and restart. The first trial is delivered locally; no GitHub Release is published automatically. [Our download source](https://github.com/Hzllo/HaulBot-desktop/releases) may have no published assets yet. HaulBot never downloads official AstrBot updates or uses its updater signing key.

## Build macOS arm64

Use an Apple Silicon Mac, Command Line Tools, Python 3.12, Node 24.13.0, pnpm 10.28.2 and Rust 1.93.1 with rustfmt/clippy. Install dependencies with pnpm install --frozen-lockfile. Run make lint and make test. Then run:

    ASTRBOT_SOURCE_GIT_REF='<full Core commit SHA>' pnpm run build:macos-arm64

The script creates its own Core checkout under vendor/HaulBot-build from Hzllo/AstrBot. To use a local clean checkout, also set ASTRBOT_SOURCE_DIR. Its HEAD must match exactly; uncommitted Core or Desktop changes are rejected. Desktop/Core/WebUI use the same compatibility version. Sync Desktop version files and commit them before building a different Core version.

Output under dist/: DMG, SHA-256, the exact Core/Desktop source archives and a build record with versions, commits, dependencies and signing status. CI is manual and only uploads artifacts; it cannot publish releases or poll upstream tags.

The supplied HG mark is 126×74. The trial icon resizes this raster with padding; replace it with a high-resolution original for formal release. Original artwork is preserved under branding/.

## Maintaining the fork

Core tracks upstream master; Desktop tracks upstream main. Merge selected upstream commits on requirement branches, run checks, inspect new branding/download paths and build the combined pinned commits before release. Internal astrbot names, plugin contracts and Desktop Bridge names remain intact. See [development](docs/development.md), [architecture](docs/architecture.md) and [environment variables](docs/environment-variables.md).

## Source and license

Both forks retain upstream history and copyright. Core is AGPL-3.0-or-later; Desktop is AGPL-3.0. See [LICENSE](LICENSE). HaulBot modifications are by HAULGO LOGISTICS, 2026-12-01. Distribute matching Core, WebUI and Desktop source and build scripts alongside the installer; Core and Desktop license texts are included in the app. A network deployment must offer the modified corresponding source to remote users under AGPL section 13.

[Source](https://github.com/Hzllo/HaulBot-desktop) · [Core](https://github.com/Hzllo/AstrBot) · [Upstream documentation](https://docs.astrbot.app)
