#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
python_bin="${PYTHON:-python3}"
if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo 'Build this installer on an Apple Silicon Mac.' >&2
  exit 1
fi
macos_major="$(sw_vers -productVersion | cut -d. -f1)"
if [ "$macos_major" -lt 14 ]; then
  echo 'HaulBot memory builds require macOS 14 or newer.' >&2
  exit 1
fi
desktop_commit="$(git rev-parse HEAD)"
if [ -n "$(git status --porcelain --untracked-files=normal)" ]; then
  echo 'Commit the Desktop source before packaging.' >&2
  exit 1
fi
node scripts/resolve-build-source.mjs dist/build-source.json
export ASTRBOT_SOURCE_DIR="$(node -p 'require("./dist/build-source.json").sourceDir')"
core_commit="$(node -p 'require("./dist/build-source.json").sourceCommit')"
export ASTRBOT_SOURCE_GIT_REF="$core_commit"
export ASTRBOT_DESKTOP_VERSION="$(node -p 'require("./dist/build-source.json").coreVersion')"
export ASTRBOT_DESKTOP_TARGET_ARCH=arm64
export ASTRBOT_DISABLE_METRICS=1
if [ "$(node -p 'require("./package.json").version')" != "$ASTRBOT_DESKTOP_VERSION" ]; then
  echo 'Sync Desktop version with the selected Core and commit before packaging.' >&2
  exit 1
fi
export ASTRBOT_DESKTOP_RELEASE_BASE_URL=https://github.com/Hzllo/HaulBot-desktop/releases
pnpm run prepare:resources
if [ "$(git rev-parse HEAD)" != "$desktop_commit" ] ||
   [ -n "$(git status --porcelain --untracked-files=normal)" ]; then
  echo 'Desktop source changed during packaging; review and commit before rebuilding.' >&2
  exit 1
fi
if [ "$(git -C "$ASTRBOT_SOURCE_DIR" rev-parse HEAD)" != "$core_commit" ] ||
   [ -n "$(git -C "$ASTRBOT_SOURCE_DIR" status --porcelain --untracked-files=normal)" ]; then
  echo 'Resource preparation changed Core source; review and commit the change before packaging.' >&2
  exit 1
fi
node scripts/ci/backend-smoke-test.mjs --label haulbot-macos-arm64
export APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:--}"
bash scripts/ci/codesign-macos-nested.sh resources/backend src-tauri/entitlements.plist
node scripts/backend/finalize-feishu-runtime.mjs
node scripts/backend/finalize-memory-runtime.mjs
employee_plugin=resources/backend/app/astrbot/builtin_stars/haulbot_feishu_employee
if [ -f "$employee_plugin/worker/main.mjs" ]; then
  "$employee_plugin/runtime/node" --test "$employee_plugin/worker/main.test.mjs"
fi
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo test --manifest-path src-tauri/Cargo.toml --locked launch_plan::tests::employee
cargo test --manifest-path src-tauri/Cargo.toml --locked launch_plan::tests::memory
pnpm exec tauri build --target aarch64-apple-darwin --bundles app --config '{"build":{"beforeBuildCommand":""}}' -- --locked
if [ "$(git rev-parse HEAD)" != "$desktop_commit" ] ||
   [ -n "$(git status --porcelain --untracked-files=normal)" ]; then
  echo 'Desktop source changed during packaging; review and commit before rebuilding.' >&2
  exit 1
fi
if [ "$(git -C "$ASTRBOT_SOURCE_DIR" rev-parse HEAD)" != "$core_commit" ] ||
   [ -n "$(git -C "$ASTRBOT_SOURCE_DIR" status --porcelain --untracked-files=normal)" ]; then
  echo 'Core source changed during packaging; review and commit before rebuilding.' >&2
  exit 1
fi

app=src-tauri/target/aarch64-apple-darwin/release/bundle/macos/HaulBot.app
codesign --verify --deep --strict "$app"
mkdir -p dist
staging="$(mktemp -d "${TMPDIR:-/tmp}/haulbot-dmg.XXXXXX")"
trap 'rm -rf "$staging"' EXIT
ditto "$app" "$staging/HaulBot.app"
ln -s /Applications "$staging/Applications"
artifact="dist/HaulBot_${ASTRBOT_DESKTOP_VERSION}_build2_macos_arm64.dmg"
hdiutil create -volname HaulBot -srcfolder "$staging" -ov -format UDZO "$artifact"
hdiutil verify "$artifact"
shasum -a 256 "$artifact" > "$artifact.sha256"
git -C "$ASTRBOT_SOURCE_DIR" archive --format=zip --prefix=HaulBot-core/ -o "$PWD/dist/HaulBot-core-source.zip" "$core_commit"
git archive --format=zip --prefix=HaulBot-desktop/ -o "$PWD/dist/HaulBot-desktop-source.zip" "$desktop_commit"
"$python_bin" scripts/build-record.py "$artifact"
echo "Created $artifact"
