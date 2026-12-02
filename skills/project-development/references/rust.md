# Rust runtime rules

Use the edition and dependency constraints in [Cargo.toml](../../../src-tauri/Cargo.toml), the lockfile and the existing subsystem conventions. Formatting, Clippy and test commands are maintained in [development](../../../docs/development.md#开发与验证).

## Types and error boundaries

- Use `snake_case` for modules/functions, `PascalCase` for types and the narrowest useful visibility, usually private or `pub(crate)`. Preserve existing `serde` field names and `desktop_bridge_*` command names at the WebUI boundary.
- Use existing structs and enums for launch plans, lifecycle states and IPC results; do not replace a typed internal state with an unvalidated JSON object or string flag.
- Propagate recoverable filesystem, process and IPC errors through the owning `Result`, adding the operation and useful context. Reserve panic/`expect` for invariants that cannot be recovered from; external input and routine I/O failures need an explicit error path.
- Keep error details in the native log and return the existing safe IPC result shape to callers. Log a failure where it is handled, avoiding repeated reports at every helper layer.

## Concurrency and lifecycle

- Keep blocking process/file work off asynchronous runtime and UI threads using the existing `tauri::async_runtime::spawn_blocking` pattern. Handle both worker errors and task join failures.
- Reuse `ui_dispatch` when dispatching UI work to the main thread. Reuse `restart_backend_flow` and existing lifecycle guards for backend actions rather than adding a second restart/exit gate.
- Hold a state lock for the complete operation it protects and release it before unrelated waits or callbacks. Follow the shared-file lock and persistence rules in [architecture](../../../docs/architecture.md#31-desktop_statejson); update the cache only after persistence succeeds.
- Keep shutdown bounded and preserve child-process cleanup, graceful-stop and forced-stop behavior when moving code. Platform-specific process behavior belongs behind the existing `cfg` boundaries and needs relevant platform tests.

## Paths, native capabilities and logs

- Pass `Path`/`PathBuf` and `OsStr`/`OsString` through internal filesystem/process APIs. Convert only at an explicit text or serialization boundary; do not build a command by interpolating an untrusted path into a shell string.
- Reuse `runtime_paths`, `launch_plan` and `desktop_state` for root selection. Validate bundle-relative paths, canonical containment and attestation through the existing resource validators before execution.
- Preserve origin checks, command validation, plugin grants and current lifecycle-state checks at native entry points. A validated payload alone does not grant authority to act.
- Reuse `append_startup_log`, `append_restart_log`, `append_shutdown_log` or `append_desktop_log` and their rotation. For new lifecycle diagnostics include a stable operation label, outcome and relevant elapsed time; use English comments and logs and omit tokens, secrets and full payloads.

## Verification

- Put pure decision tests beside the owning module under `#[cfg(test)]`. Exercise observable outcomes, including rejected input, concurrent actions and persistence/process failures when affected.
- Use temporary paths and the existing environment-test lock for tests changing process-wide root variables. Restore environment state and reap test child processes.
- Run affected checks from [development](../../../docs/development.md#开发与验证). Resource placeholders allow native unit tests; only real prepared resources can validate an installer.
