# HaulBot Desktop agent guide

This repository owns the native desktop shell, runtime packaging and Windows/macOS installers. The Python core and WebUI are maintained in [Hzllo/AstrBot](https://github.com/Hzllo/AstrBot).

## Start here

1. Check `git status --short --branch` and preserve existing edits.
2. Read [README.md](README.md) and [docs/README.md](docs/README.md); load only the topic needed below.
3. Implement and fix requirements on a branch created from the latest product `master`. `main` follows the official Desktop `main` and receives no product customizations. Git writes require user authorization.
4. Run the affected checks, independently review the final diff, fix findings and repeat failed checks before acceptance.

## Load by task

- **Development, branch flow, upstream synchronization or tests:** [docs/development.md](docs/development.md).
- **Code placement, dependency direction or shared helpers:** read and follow [project development](skills/project-development/SKILL.md) and its architecture reference before editing.
- **Rust implementation, IPC, state, paths or process lifecycle:** read and follow the Rust reference routed from [project development](skills/project-development/SKILL.md).
- **Startup UI, injected JavaScript, resource scripts or CI scripts:** read and follow the JavaScript reference routed from [project development](skills/project-development/SKILL.md).
- **Build source, local overrides, installers or CI:** the build section in [docs/development.md](docs/development.md), then [docs/environment-variables.md](docs/environment-variables.md) and the relevant scripts.
- **Backend lifecycle, windows, tray or bridge:** [docs/architecture.md](docs/architecture.md), then [docs/repository-structure.md](docs/repository-structure.md) and adjacent Rust code.
- **Plugin UI permission changes:** [docs/plugin-ui-extensions.md](docs/plugin-ui-extensions.md).
- **Data backup or transfer:** [docs/data-migration.md](docs/data-migration.md).

## Change boundaries

- Replace superseded, unreleased requirement code, tests and documentation with the final contract. Compare with product `master` before proposing compatibility or migration.
- Keep `astrbot` technical interfaces, authentication, source/bundle attestation, plugin permissions and process cleanup intact unless explicitly changing that contract.
- Keep the default data root `~/.haulbot`. Do not import or overwrite official application data automatically.
- Keep source copyright and license files. Include corresponding source and build records with distributed installers.
- Keep credentials in existing environment/configuration mechanisms; never include them in tests, logs or documentation.
- Use conventional commits and repository-relative documentation links. Keep generated `vendor/`, `runtime/`, `resources/` and `dist/` artifacts out of Git.

Keep durable engineering rules in the project skill and operational procedures in `docs/`; update the owning reference when either changes.
