---
name: project-development
description: Apply HaulBot Desktop engineering rules when placing modules, changing Rust runtime or IPC code, or editing native shell JavaScript and build scripts.
---

# HaulBot Desktop development

This skill applies to this repository's Rust/Tauri shell and resource tooling. The Vue WebUI and Python application belong to the Core repository; bundled copies are generated inputs, not development sources.

## Load by change

| Change | Required reference |
| --- | --- |
| Module ownership, dependency direction or shared code | [Architecture](references/architecture.md) |
| Rust, IPC contracts, state, paths or processes | [Rust](references/rust.md) |
| Injected JavaScript, startup UI, resource preparation or CI scripts | [JavaScript and scripts](references/javascript.md) |

Read only the affected references. Cross-language changes load both sides and check their callers, serialized contracts and tests. Branch, validation and installer procedures remain in [development](../../docs/development.md).

## Shared decisions

- Extend the owning subsystem and reuse its existing helpers before introducing an abstraction or dependency. Extract shared code when stable reuse is demonstrated.
- Parse external input at its entry point and pass the validated representation inward. Each privileged boundary still checks its own origin, permission and current state.
- Keep one implementation for the final requirement. Follow [AGENTS.md](../../AGENTS.md) for product contracts, unreleased code and Git authorization.
- Add focused behavior tests for new decisions and failure paths. A durable rule belongs in its owning reference; commands and versions belong to manifests or the development guide.
