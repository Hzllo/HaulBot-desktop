import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const withStageRunner = (source) => source.replace('#!/bin/sh\n', '#!/bin/sh\nif [ "$1" = scripts/build-stage.mjs ]; then shift; stage="$1"; shift; case "$stage" in begin|checkpoint-resources|summarize) exit 0 ;; esac; exec "$@"; fi\n');

test('packaging refuses Desktop files rewritten by resource preparation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-source-gate-'));
  try {
    await mkdir(path.join(root, 'scripts'));
    await mkdir(path.join(root, 'bin'));
    await cp('scripts/build-macos-arm64.sh', path.join(root, 'scripts/build-macos-arm64.sh'));
    const commands = {
      sw_vers: '#!/bin/sh\necho 14.0\n',
      uname: '#!/bin/sh\nif [ "$1" = "-s" ]; then echo Darwin; else echo arm64; fi\n',
      git: '#!/bin/sh\ncase "$*" in *rev-parse*) echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ;; -C*) exit 0 ;; *status*) if [ -f changed ]; then echo " M src-tauri/Cargo.toml"; fi ;; esac\n',
      node: '#!/bin/sh\ncase "$*" in *resolve-build-source*) exit 0 ;; *buildEnvironment*) echo prod ;; *sourceDir*) echo /frozen-core ;; *sourceCommit*) echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ;; *) echo 4.30.4 ;; esac\n',
      python: '#!/bin/sh\necho 4.30.4\n',
      pnpm: '#!/bin/sh\ntouch changed\n',
    };
    for (const [name, source] of Object.entries(commands)) {
      const file = path.join(root, 'bin', name);
      await writeFile(file, name === 'node' ? withStageRunner(source) : source);
      await chmod(file, 0o755);
    }
    const result = spawnSync('bash', [path.join(root, 'scripts/build-macos-arm64.sh')], {
      env: { ...process.env, ASTRBOT_SOURCE_GIT_REF: 'a'.repeat(40), ASTRBOT_SOURCE_DIR: '/frozen-core', PYTHON: path.join(root, 'bin/python'), PATH: path.join(root, 'bin') + ':' + process.env.PATH },
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Desktop source changed during packaging/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const [failure, buildEnvironment] of [['', 'prod'], ['', 'test'], ['convert', 'prod'], ['verify', 'prod']]) {
  test(failure ? `macOS stops packaging when DMG ${failure} fails` : `macOS ${buildEnvironment} finalizes signed resources and compacts the DMG before recording its checksum`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-signing-order-'));
    try {
      await mkdir(path.join(root, 'scripts/ci'), { recursive: true });
      await mkdir(path.join(root, 'bin'));
      await mkdir(path.join(root, 'dist'));
      await cp('scripts/build-macos-arm64.sh', path.join(root, 'scripts/build-macos-arm64.sh'));
      await writeFile(path.join(root, 'scripts/ci/codesign-macos-nested.sh'), '#!/bin/sh\ntouch signed\n');
      const commands = {
        sw_vers: '#!/bin/sh\necho 14.0\n',
        uname: '#!/bin/sh\nif [ "$1" = "-s" ]; then echo Darwin; else echo arm64; fi\n',
        git: '#!/bin/sh\ncase "$*" in *rev-parse*) echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ;; *archive*) echo "$*" >> source-archives ;; esac\n',
        node: '#!/bin/sh\ncase "$*" in *build-preflight*) test "$ASTRBOT_DESKTOP_TARGET_ARCH" = arm64 || exit 12 ;; *buildEnvironment*) echo "$HAULBOT_BUILD_ENV" ;; *sourceDir*) echo /frozen-core ;; *sourceCommit*) echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ;; *finalize-feishu*) test -f signed || exit 8; touch feishu-finalized ;; *finalize-embedding*) test -f signed -a -f feishu-finalized || exit 8; touch finalized ;; *) echo 4.30.4 ;; esac\n',
        cargo: '#!/bin/sh\ntest -f finalized || exit 9\necho "$*" >> cargo-commands\n',
        pnpm: '#!/bin/sh\nif [ "$1" = exec ]; then test -f finalized || exit 10; mkdir -p src-tauri/target/aarch64-apple-darwin/release/bundle/macos/HaulBot.app; fi\n',
        codesign: '#!/bin/sh\nexit 0\n',
        ditto: '#!/bin/sh\nmkdir -p "$2"\n',
        hdiutil: `#!/bin/sh
  echo "$1" >> dmg-commands
  if [ "$1" = "$HDIUTIL_FAIL" ]; then exit 23; fi
  case "$1" in
    create)
      for argument in "$@"; do target="$argument"; done
      echo original > "$target"
      ;;
    convert)
      test "$(cat "$2")" = original || exit 24
      case " $* " in *" -format UDZO -tasks 1 -o "*) ;; *) exit 25 ;; esac
      for argument in "$@"; do target="$argument"; done
      echo compacted > "$target"
      ;;
    verify) test "$(cat "$2")" = compacted || exit 26 ;;
    *) exit 27 ;;
  esac
  `,
        python: '#!/bin/sh\nif [ "$1" = scripts/build-record.py ]; then touch build-recorded; fi\n',
      };
      for (const [name, source] of Object.entries(commands)) {
        const file = path.join(root, 'bin', name);
        await writeFile(file, name === 'node' ? withStageRunner(source) : source);
        await chmod(file, 0o755);
      }
      const result = spawnSync('bash', [path.join(root, 'scripts/build-macos-arm64.sh')], {
        env: { ...process.env, HAULBOT_BUILD_ENV: buildEnvironment, HDIUTIL_FAIL: failure, ASTRBOT_DESKTOP_TARGET_ARCH: 'x64', PYTHON: path.join(root, 'bin/python'), PATH: path.join(root, 'bin') + ':' + process.env.PATH },
        encoding: 'utf8',
      });
      if (failure) {
        assert.equal(result.status, 23, result.stderr);
        const expected = failure === 'convert' ? ['create', 'convert'] : ['create', 'convert', 'verify'];
        assert.deepEqual((await readFile(path.join(root, 'dmg-commands'), 'utf8')).trim().split('\n'), expected);
        await assert.rejects(readFile(path.join(root, 'build-recorded')), { code: 'ENOENT' });
        await assert.rejects(readFile(path.join(root, 'dist/HaulBot_4.30.4_macos_arm64.dmg.sha256')), { code: 'ENOENT' });
        return;
      }
      assert.equal(result.status, 0, result.stderr);
      assert.match(await readFile(path.join(root, 'cargo-commands'), 'utf8'), /test .*--locked launch_plan::tests::employee/);
      assert.match(await readFile(path.join(root, 'cargo-commands'), 'utf8'), /test .*--locked launch_plan::tests::embedding/);
      assert.match(await readFile(path.join(root, 'cargo-commands'), 'utf8'), /test .*--locked launch_plan::tests::official_knowledge_base/);
      assert.deepEqual((await readFile(path.join(root, 'dmg-commands'), 'utf8')).trim().split('\n'), ['create', 'convert', 'verify']);
      const suffix = buildEnvironment === 'test' ? '_test' : '';
      const archives = await readFile(path.join(root, 'source-archives'), 'utf8');
      assert.ok(archives.includes(`dist/HaulBot-core-source${suffix}.zip`));
      assert.ok(archives.includes(`dist/HaulBot-desktop-source${suffix}.zip`));
      const artifact = `dist/HaulBot_4.30.4${suffix}_macos_arm64.dmg`;
      assert.equal(await readFile(path.join(root, artifact), 'utf8'), 'compacted\n');
      const digest = createHash('sha256').update('compacted\n').digest('hex');
      assert.equal(await readFile(path.join(root, `${artifact}.sha256`), 'utf8'), `${digest}  ${path.basename(artifact)}\n`);
      await readFile(path.join(root, 'build-recorded'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
