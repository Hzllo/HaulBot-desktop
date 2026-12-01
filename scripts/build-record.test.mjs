import assert from 'node:assert/strict';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('build record includes installer digest and frozen source commits', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-record-'));
  try {
    for (const dir of ['scripts', 'resources/backend', 'bin', 'dist']) {
      await mkdir(path.join(root, dir), { recursive: true });
    }
    await cp('scripts/build-record.py', path.join(root, 'scripts/build-record.py'));
    await writeFile(path.join(root, 'resources/backend/runtime-manifest.json'), JSON.stringify({ python: 'python' }));
    const python = path.join(root, 'resources/backend/python');
    await writeFile(python, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo Python-3.12; else echo \'[{"name":"example","version":"1.0"}]\'; fi\n');
    await chmod(python, 0o755);
    for (const name of ['git', 'node', 'pnpm', 'rustc', 'sw_vers']) {
      const file = path.join(root, 'bin', name);
      await writeFile(file, '#!/bin/sh\necho ' + (name === 'git' ? 'b'.repeat(40) : 'test-version') + '\n');
      await chmod(file, 0o755);
    }
    const artifact = path.join(root, 'dist/HaulBot.dmg');
    await writeFile(artifact, 'abc');
    const result = spawnSync('python3', [path.join(root, 'scripts/build-record.py'), artifact], {
      env: { ...process.env, ASTRBOT_SOURCE_GIT_REF: 'a'.repeat(40), PATH: path.join(root, 'bin') + ':' + process.env.PATH },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    const record = JSON.parse(await readFile(path.join(root, 'dist/build-record.json'), 'utf8'));
    assert.equal(record.sha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.equal(record.coreCommit, 'a'.repeat(40));
    assert.equal(record.desktopCommit, 'b'.repeat(40));
    assert.deepEqual(record.pythonPackages, [{ name: 'example', version: '1.0' }]);
    assert.match(record.signing, /not notarized/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
