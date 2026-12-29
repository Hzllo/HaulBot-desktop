import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

for (const [platform, extension, signing, buildEnvironment] of [
  ['Darwin', 'dmg', /ad-hoc.*not notarized/, 'prod'],
  ['Windows', 'exe', /unsigned.*internal trial/, 'prod'],
  ['Darwin', 'dmg', /ad-hoc.*not notarized/, 'test'],
]) {
  test(`build record captures ${platform} ${buildEnvironment} installer digest, source and toolchains`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-record-'));
    try {
      for (const dir of ['scripts', 'resources/backend', 'dist']) {
        await mkdir(path.join(root, dir), { recursive: true });
      }
      await cp('scripts/build-record.py', path.join(root, 'scripts/build-record.py'));
      await writeFile(path.join(root, 'resources/backend/runtime-manifest.json'), JSON.stringify({
        python: 'python', sourceCommit: 'a'.repeat(40), coreVersion: '4.30.4',
        officialKnowledgeBase: {
          name: '官方知识库', path: 'app/astrbot/core/knowledge_base/official_documents',
          files: [{ path: 'nested/guide.pdf', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }],
        },
        embedding: { platform: 'darwin-arm64', model: { name: 'bge-small-zh-v1.5-f16', dimension: 512 }, inference: { version: '0.3.19' } },
        feishuEmployee: {
          platform: platform === 'Darwin' ? 'darwin-arm64' : 'win32-x64',
          source: { url: 'https://example.com/worker', commit: 'c'.repeat(40) },
          node: { version: '24.13.0', path: 'employee/node', archiveSha256: 'd'.repeat(64), license: 'employee/licenses/node-LICENSE' },
          cli: { version: '1.0.100', path: 'employee/lark-cli', archiveSha256: 'e'.repeat(64), license: 'employee/licenses/cli-LICENSE' },
          files: [{ path: 'employee/node', sha256: 'f'.repeat(64) }, { path: 'employee/lark-cli', sha256: '0'.repeat(64) }],
        },
      }));
      const artifact = path.join(root, `dist/HaulBot.${extension}`);
      await writeFile(artifact, 'abc');
      const result = spawnSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), ['-c', `
import platform, runpy, subprocess, sys
from pathlib import Path
system = sys.argv[3]
platform.system = lambda: system
platform.version = lambda: 'test-os-version'
if system == 'Windows':
    # Reproduce Windows' non-UTF-8 file default on every test host.
    read_text = Path.read_text
    def windows_read_text(self, encoding=None, errors=None):
        return read_text(self, encoding=encoding or 'cp1252', errors=errors)
    Path.read_text = windows_read_text
def output(command, **kwargs):
    if command[0] == 'git':
        return 'b' * 40 + '\\n'
    if command[-1] == '--format=json':
        return '[{"name":"example","version":"1.0"}]'
    if command[-1] == '--version':
        return 'test-version\\n'
    raise AssertionError('Unexpected command: ' + repr(command))
subprocess.check_output = output
sys.argv = [sys.argv[1], sys.argv[2]]
runpy.run_path(sys.argv[0], run_name='__main__')
`, path.join(root, 'scripts/build-record.py'), artifact, platform], {
        env: { ...process.env, HAULBOT_BUILD_ENV: buildEnvironment, ASTRBOT_SOURCE_GIT_REF: 'a'.repeat(40), APPLE_SIGNING_IDENTITY: '-' },
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      const record = JSON.parse(await readFile(path.join(root, buildEnvironment === 'test' ? 'dist/build-record_test.json' : 'dist/build-record.json'), 'utf8'));
      assert.equal(record.version, '4.30.4');
      assert.equal(record.build, undefined);
      assert.equal(record.environment, buildEnvironment);
      assert.deepEqual(record.officialKnowledgeBase, {
        name: '官方知识库', path: 'app/astrbot/core/knowledge_base/official_documents',
        files: [{ path: 'nested/guide.pdf', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }],
      });
      assert.equal(record.embeddingRuntime.model.dimension, 512);
      assert.equal(record.embeddingRuntime.inference.version, '0.3.19');
      assert.equal(record.memoryRuntime, undefined);
      assert.equal(record.sha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
      assert.equal(record.coreCommit, 'a'.repeat(40));
      assert.equal(record.desktopCommit, 'b'.repeat(40));
      assert.deepEqual(record.pythonPackages, [{ name: 'example', version: '1.0' }]);
      assert.equal(record.tools.os, `${platform} test-os-version`);
      assert.equal(record.tools.python, 'test-version');
      assert.equal(record.bundledTools.node.version, '24.13.0');
      assert.equal(record.bundledTools.node.sha256, 'f'.repeat(64));
      assert.equal(record.bundledTools.cli.version, '1.0.100');
      assert.equal(record.workerSource.commit, 'c'.repeat(40));
      assert.match(record.signing, signing);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('build record refuses a manifest from a different Core commit', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-record-mismatch-'));
  try {
    await mkdir(path.join(root, 'scripts'));
    await mkdir(path.join(root, 'resources/backend'), { recursive: true });
    await cp('scripts/build-record.py', path.join(root, 'scripts/build-record.py'));
    await writeFile(path.join(root, 'resources/backend/runtime-manifest.json'), JSON.stringify({
      python: 'python', sourceCommit: 'c'.repeat(40),
    }));
    const result = spawnSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), [
      path.join(root, 'scripts/build-record.py'), path.join(root, 'HaulBot.exe'),
    ], { env: { ...process.env, ASTRBOT_SOURCE_GIT_REF: 'a'.repeat(40) }, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Packaged Core source does not match the frozen build commit/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
