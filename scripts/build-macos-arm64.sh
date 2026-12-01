#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
python_bin="${PYTHON:-python3}"
core_commit="${ASTRBOT_SOURCE_GIT_REF:-}"
if [[ ! "$core_commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo 'ASTRBOT_SOURCE_GIT_REF must be a full commit SHA.' >&2
  exit 1
fi
if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo 'Build this installer on an Apple Silicon Mac.' >&2
  exit 1
fi
if [ -n "$(git status --porcelain --untracked-files=normal)" ]; then
  echo 'Commit the Desktop source before packaging.' >&2
  exit 1
fi
export ASTRBOT_SOURCE_GIT_URL="${ASTRBOT_SOURCE_GIT_URL:-https://github.com/Hzllo/AstrBot.git}"
export ASTRBOT_DESKTOP_TARGET_ARCH=arm64
export ASTRBOT_DISABLE_METRICS=1
if [ -z "${ASTRBOT_SOURCE_DIR:-}" ]; then
  ASTRBOT_SOURCE_DIR="$PWD/vendor/HaulBot-build"
  mkdir -p vendor
  if [ ! -d "$ASTRBOT_SOURCE_DIR/.git" ]; then
    git clone --no-checkout "$ASTRBOT_SOURCE_GIT_URL" "$ASTRBOT_SOURCE_DIR"
  fi
  git -C "$ASTRBOT_SOURCE_DIR" fetch origin "$core_commit"
  git -C "$ASTRBOT_SOURCE_DIR" checkout --detach "$core_commit"
fi
export ASTRBOT_SOURCE_DIR
if [ "$(git -C "$ASTRBOT_SOURCE_DIR" rev-parse HEAD)" != "$core_commit" ] ||
   [ -n "$(git -C "$ASTRBOT_SOURCE_DIR" status --porcelain --untracked-files=normal)" ]; then
  echo 'Core source must be clean and match ASTRBOT_SOURCE_GIT_REF.' >&2
  exit 1
fi
export ASTRBOT_DESKTOP_VERSION="$("$python_bin" -c 'import pathlib,tomllib,os; print(tomllib.loads((pathlib.Path(os.environ["ASTRBOT_SOURCE_DIR"])/"pyproject.toml").read_text())["project"]["version"])')"
if [ "$(node -p 'require("./package.json").version')" != "$ASTRBOT_DESKTOP_VERSION" ]; then
  echo 'Sync Desktop version with the selected Core and commit before packaging.' >&2
  exit 1
fi
export ASTRBOT_DESKTOP_RELEASE_BASE_URL=https://github.com/Hzllo/HaulBot-desktop/releases
pnpm run prepare:resources
if [ -n "$(git status --porcelain --untracked-files=normal)" ]; then
  echo 'Desktop source changed during packaging; review and commit before rebuilding.' >&2
  exit 1
fi
if [ -n "$(git -C "$ASTRBOT_SOURCE_DIR" status --porcelain --untracked-files=normal)" ]; then
  echo 'Resource preparation changed Core source; review and commit the change before packaging.' >&2
  exit 1
fi
node scripts/ci/backend-smoke-test.mjs --label haulbot-macos-arm64
export APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:--}"
bash scripts/ci/codesign-macos-nested.sh resources/backend src-tauri/entitlements.plist
pnpm exec tauri build --target aarch64-apple-darwin --bundles app --config '{"build":{"beforeBuildCommand":""}}' -- --locked
if [ -n "$(git status --porcelain --untracked-files=normal)" ]; then
  echo 'Desktop source changed during packaging; review and commit before rebuilding.' >&2
  exit 1
fi

app=src-tauri/target/aarch64-apple-darwin/release/bundle/macos/HaulBot.app
codesign --verify --deep --strict "$app"
mkdir -p dist
staging="$(mktemp -d "${TMPDIR:-/tmp}/haulbot-dmg.XXXXXX")"
trap 'rm -rf "$staging"' EXIT
ditto "$app" "$staging/HaulBot.app"
ln -s /Applications "$staging/Applications"
artifact="dist/HaulBot_${ASTRBOT_DESKTOP_VERSION}_build1_macos_arm64.dmg"
hdiutil create -volname HaulBot -srcfolder "$staging" -ov -format UDZO "$artifact"
hdiutil verify "$artifact"
shasum -a 256 "$artifact" > "$artifact.sha256"
git -C "$ASTRBOT_SOURCE_DIR" archive --format=zip --prefix=HaulBot-core/ -o "$PWD/dist/HaulBot-core-source.zip" "$core_commit"
git archive --format=zip --prefix=HaulBot-desktop/ -o "$PWD/dist/HaulBot-desktop-source.zip" HEAD
"$python_bin" scripts/build-record.py "$artifact"
echo "Created $artifact"
