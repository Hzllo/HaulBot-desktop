import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { chmod, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

test('arm64 packaging refuses a missing frozen Core commit before preparing resources', () => {
  const env = { ...process.env };
  delete env.ASTRBOT_SOURCE_GIT_REF;
  const result = spawnSync('bash', ['scripts/build-macos-arm64.sh'], { env, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ASTRBOT_SOURCE_GIT_REF must be a full commit SHA/);
});

test('packaging refuses Desktop files rewritten by resource preparation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-source-gate-'));
  try {
    await mkdir(path.join(root, 'scripts'));
    await mkdir(path.join(root, 'bin'));
    await cp('scripts/build-macos-arm64.sh', path.join(root, 'scripts/build-macos-arm64.sh'));
    const commands = {
      uname: '#!/bin/sh\nif [ "$1" = "-s" ]; then echo Darwin; else echo arm64; fi\n',
      git: '#!/bin/sh\ncase "$*" in *rev-parse*) echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ;; -C*) exit 0 ;; *status*) if [ -f changed ]; then echo " M src-tauri/Cargo.toml"; fi ;; esac\n',
      node: '#!/bin/sh\necho 4.30.0-beta.2\n',
      python: '#!/bin/sh\necho 4.30.0-beta.2\n',
      pnpm: '#!/bin/sh\ntouch changed\n',
    };
    for (const [name, source] of Object.entries(commands)) {
      const file = path.join(root, 'bin', name);
      await writeFile(file, source);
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
