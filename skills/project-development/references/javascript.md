# Native JavaScript and script rules

This repository has a native startup page and an injected bridge, not a Vue/TypeScript application. Use the Core repository for WebUI components and application translations. Toolchain and command definitions remain in [package.json](../../../package.json) and [development](../../../docs/development.md).

## Resource and CI scripts

- Follow the existing `.mjs` ES module style and use `node:` built-ins before adding a dependency. Keep CLI orchestration thin and move reusable parsing or decisions into the existing owning script module.
- Pass explicit arguments to helpers for environment, paths and process execution when the surrounding module already exposes those seams. Parse and validate input once at the script boundary, then use the normalized representation.
- Invoke child processes with argument arrays and check spawn errors and exit status. Quote paths in shell and PowerShell entry points, and keep Windows/macOS differences in their existing platform scripts.
- Reuse source selection, version normalization and resource identity modules. Write generated dependencies and files to the copied resource tree; keep the selected Core checkout unchanged.
- Report build failures with a stable stage label and actionable operation context; propagate failure to the caller. Log outcome and elapsed time for new long-running stages without dumping credentials, environment contents or full request payloads.
- Keep Python runtime/CI helpers in their existing ownership and use their existing tests. A helper change must preserve exit codes, argument contracts and resource layout across its Node or platform-script callers.

## Startup page and injected bridge

- Preserve `window.astrbot`, `desktop_bridge_*`, event names and serialized fields used by the Core WebUI. Check both repositories before altering the bridge contract.
- Keep native authority in Rust. JavaScript must retain the current source, iframe, activation and grant checks described in [plugin UI extensions](../../../docs/plugin-ui-extensions.md); DOM messages do not authorize native operations.
- Serialize values inserted into generated JavaScript as data using the existing JSON serialization pattern. Render untrusted text with text APIs rather than HTML interpolation.
- Reuse `ui/startup-copy.js` and `shell_locale.rs` for the startup page and native shell wording. Update supported language entries together, preserve the selected/system theme and keep errors visible with an actionable recovery state.
- Keep semantic controls, keyboard operation and live status announcements when changing the startup page. Browser DOM work stays in `ui/` or the bridge; Node-only modules stay in build scripts.

## Verification

- Add adjacent `*.test.mjs` tests using `node:test` and `node:assert/strict` for script decisions and errors. Use temporary files, fake tools or the existing injectable helpers rather than network downloads or real user data.
- Exercise bridge behavior and observable output for contract changes. Source-string assertions alone do not verify authorization, repeated events or failure handling.
- Run the affected Node/Python tests and the applicable checks in [development](../../../docs/development.md#开发与验证). Native window, signing or target-platform behavior needs the corresponding runtime/installer check before claiming it verified.
