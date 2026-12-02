# Architecture rules

Read the current [architecture](../../../docs/architecture.md) and [source index](../../../docs/repository-structure.md) for the affected subsystem before placing code. This reference defines placement decisions; those documents own the current module map and runtime flows.

## Ownership and dependencies

- Keep `main.rs`, `app_runtime.rs` and `scripts/prepare-resources.mjs` as composition points. Put path resolution, state transitions, configuration parsing and resource validation in their owning modules.
- Keep backend lifecycle in `backend/`, desktop interaction in `window/` and `tray/`, shutdown in `lifecycle/`, and native commands and source policies in `bridge/`. Shared pure types and decisions must not depend on their UI or process orchestration callers.
- Keep the smallest useful API for each module and a behavior test for new logic. Reuse an existing subsystem interface instead of reaching into its mutable state from a new caller.
- Keep build-time resource preparation in `scripts/`. Runtime code validates and consumes the prepared bundle; it does not repair it by fetching alternate code or mixing resource roots.
- Implement Core behavior and Vue pages in the Core repository. Desktop owns native capabilities, packaging and their integration contracts; `vendor/` and `resources/` are replaceable build outputs.

## Contract changes

- Before changing an IPC command, event, serialized field or manifest, find every producer and consumer, including the Core WebUI. Update the Rust handler, injected script, relevant shared fixtures and behavior tests together.
- Reuse the existing source resolver, version normalization, manifest and attestation helpers. Keep source ref selection, frozen commit identity and generated resource location distinct.
- Preserve the existing data-root, authentication, permissions and cleanup contracts in [AGENTS.md](../../../AGENTS.md). Review input validation and failure behavior when crossing file, process, IPC or network boundaries.
- Keep configuration in the existing environment/settings mechanisms. An added environment variable updates [environment variables](../../../docs/environment-variables.md); a persistent build variable managed by `make clean-env` also updates `ASTRBOT_ENV_KEYS` in [Makefile](../../../Makefile).
- When ownership or a runtime flow changes, update the architecture and source index. Build and validation procedure changes update [development](../../../docs/development.md), without duplicating the procedure here.
