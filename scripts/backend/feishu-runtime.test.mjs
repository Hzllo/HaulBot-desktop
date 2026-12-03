import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fsPromises, { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { attestFeishuRuntime, feishuRuntimeAssets, finalizeFeishuRuntimeManifest, prepareFeishuRuntime, resolveFeishuRuntimeFile, validateFeishuRuntime } from './feishu-runtime.mjs';

const pluginPath = 'app/astrbot/builtin_stars/haulbot_feishu_employee';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

const attestedFixture = async () => {
  const backendDir = await mkdtemp(path.join(os.tmpdir(), 'haulbot-feishu-validation-'));
  const files = ['worker/main.mjs', 'worker/source.json', 'runtime/node', 'runtime/lark-cli', 'runtime/licenses/node-LICENSE', 'runtime/licenses/cli-LICENSE'];
  for (const relative of files) {
    const filename = path.join(backendDir, pluginPath, relative);
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, relative);
  }
  const runtime = await attestFeishuRuntime(backendDir, {
    platform: 'darwin-arm64',
    node: { version: '24.13.0', path: `${pluginPath}/runtime/node`, license: `${pluginPath}/runtime/licenses/node-LICENSE` },
    cli: { version: '1.0.100', path: `${pluginPath}/runtime/lark-cli`, license: `${pluginPath}/runtime/licenses/cli-LICENSE` },
  });
  return { backendDir, runtime };
};

test('runtime validation hashes each attested file once while checking the complete file inventory', async () => {
  const { backendDir, runtime } = await attestedFixture();
  const originalReadFile = fsPromises.readFile;
  const reads = new Map();
  try {
    const filenames = await Promise.all(runtime.files.map((file) => realpath(path.join(backendDir, file.path))));
    fsPromises.readFile = (filename, ...args) => {
      reads.set(filename, (reads.get(filename) ?? 0) + 1);
      return originalReadFile(filename, ...args);
    };
    syncBuiltinESMExports();
    await validateFeishuRuntime(backendDir, runtime);
    for (const filename of filenames) assert.equal(reads.get(filename), 1, filename);
  } finally {
    fsPromises.readFile = originalReadFile;
    syncBuiltinESMExports();
    await rm(backendDir, { recursive: true, force: true });
  }
});

for (const mutation of ['changed', 'missing', 'extra', 'symlink', 'directory-symlink']) {
  test(`runtime validation rejects ${mutation} files`, { skip: process.platform === 'win32' && mutation.includes('symlink') }, async () => {
    const { backendDir, runtime } = await attestedFixture();
    try {
      const worker = path.join(backendDir, pluginPath, 'worker');
      const main = path.join(worker, 'main.mjs');
      if (mutation === 'changed') await writeFile(main, 'changed');
      if (mutation === 'missing') await rm(main);
      if (mutation === 'extra') await writeFile(path.join(worker, 'extra.mjs'), 'extra');
      if (mutation === 'symlink') {
        await rename(main, path.join(backendDir, 'original-main.mjs'));
        await symlink(path.join(backendDir, 'original-main.mjs'), main);
      }
      if (mutation === 'directory-symlink') {
        await rename(worker, path.join(backendDir, 'original-worker'));
        await symlink(path.join(backendDir, 'original-worker'), worker);
      }
      await assert.rejects(validateFeishuRuntime(backendDir, runtime), /digest mismatch|ENOENT|Unattested|symlink/);
    } finally {
      await rm(backendDir, { recursive: true, force: true });
    }
  });
}

for (const [platform, arch, suffix] of [['darwin', 'arm64', ''], ['win32', 'amd64', '.exe']]) {
test(`prepares an isolated ${platform} worker runtime from verified platform archives`, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-feishu-runtime-'));
  try {
    const backendDir = path.join(root, 'backend');
    const pluginDir = path.join(backendDir, pluginPath);
    await mkdir(path.join(pluginDir, 'worker'), { recursive: true });
    await writeFile(path.join(pluginDir, 'worker/main.mjs'), 'export {};\n');
    await writeFile(path.join(pluginDir, 'worker/source.json'), JSON.stringify({ url: 'https://example.com/source', commit: 'a'.repeat(40) }));
    const archives = [];
    const nodeFolder = platform === 'win32' ? 'node-v24.13.0-win-x64' : 'node-v24.13.0-darwin-arm64';
    const nodeBin = platform === 'win32' ? nodeFolder : `${nodeFolder}/bin`;
    for (const [folder, binary] of [[nodeBin, `node${suffix}`], ['', `lark-cli${suffix}`]]) {
      const staging = path.join(root, `archive-${archives.length}`);
      await mkdir(path.join(staging, folder), { recursive: true });
      await writeFile(path.join(staging, folder, binary), `${binary} fixture`);
      const licenseDir = binary.startsWith('node') ? nodeFolder : '';
      await writeFile(path.join(staging, licenseDir, 'LICENSE'), `${binary} license`);
      const archivePath = path.join(root, `archive-${archives.length}.${suffix ? 'zip' : 'tar.gz'}`);
      const result = suffix ? spawnSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), ['-c', 'import pathlib,sys,zipfile; root=pathlib.Path(sys.argv[1]); z=zipfile.ZipFile(sys.argv[2],\"w\"); [z.write(p,p.relative_to(root)) for p in root.rglob(\"*\") if p.is_file()]; z.close()', staging, archivePath]) : spawnSync('tar', ['-czf', archivePath, '-C', staging, '.']);
      assert.equal(result.status, 0, result.stderr?.toString());
      archives.push(await readFile(archivePath));
    }
    const assets = {
      node: { url: `https://example.com/node.${suffix ? 'zip' : 'tar.gz'}`, sha256: digest(archives[0]), binary: `${nodeBin}/node${suffix}`, license: `${nodeFolder}/LICENSE`, version: '24.13.0' },
      cli: { url: `https://example.com/cli.${suffix ? 'zip' : 'tar.gz'}`, sha256: digest(archives[1]), binary: `lark-cli${suffix}`, license: 'LICENSE', version: '1.0.100' },
    };
    const prepareOptions = {
      backendDir, platform, arch, assets, cacheDir: path.join(root, 'cache'),
      download: async (url) => archives[url === assets.node.url ? 0 : 1],
      run: (command) => ({ status: 0, stdout: command.endsWith(`node${suffix}`) ? 'v24.13.0\n' : 'lark-cli version 1.0.100\n' }),
    };
    let runtime;
    if (suffix) {
      const python = spawnSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' });
      assert.equal(python.status, 0, python.stderr);
      // ZIP extraction must work without the host's tar implementation.
      const prepared = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { prepareFeishuRuntime } from ${JSON.stringify(new URL('./feishu-runtime.mjs', import.meta.url).href)};
        const archives = JSON.parse(process.argv[2]).map((bytes) => Buffer.from(bytes, 'base64'));
        const options = JSON.parse(process.argv[1]);
        options.download = async (url) => archives[url === options.assets.node.url ? 0 : 1];
        options.run = (command) => ({status: 0, stdout: command.endsWith('node.exe') ? 'v24.13.0' : 'lark-cli version 1.0.100'});
        console.log(JSON.stringify(await prepareFeishuRuntime(options)));
      `, JSON.stringify({ backendDir, platform, arch, assets, cacheDir: prepareOptions.cacheDir, python: python.stdout.trim() }), JSON.stringify(archives.map((bytes) => bytes.toString('base64')))], {
        encoding: 'utf8', env: { ...process.env, PATH: '' },
      });
      assert.equal(prepared.status, 0, prepared.stderr);
      runtime = JSON.parse(prepared.stdout);
    } else {
      runtime = await prepareFeishuRuntime(prepareOptions);
    }
    assert.equal(await readFile(path.join(pluginDir, `runtime/node${suffix}`), 'utf8'), `node${suffix} fixture`);
    assert.equal(await readFile(path.join(pluginDir, `runtime/lark-cli${suffix}`), 'utf8'), `lark-cli${suffix} fixture`);
    assert.equal(runtime.node.archiveSha256, assets.node.sha256);
    assert.equal(runtime.cli.version, '1.0.100');
    assert.equal(runtime.source.commit, 'a'.repeat(40));
    assert.equal(runtime.platform, platform === 'win32' ? 'win32-x64' : 'darwin-arm64');
    assert.ok(runtime.files.some((file) => file.path === `${pluginPath}/worker/main.mjs`));
    assert.ok(runtime.files.some((file) => file.path === `${pluginPath}/runtime/licenses/node-LICENSE`));
    for (const [name, asset] of Object.entries(assets)) assert.equal(digest(await readFile(path.join(prepareOptions.cacheDir, asset.sha256))), asset.sha256, name);
    await prepareFeishuRuntime({ ...prepareOptions, download: () => { throw new Error('cached build must not download'); } });
    await writeFile(path.join(backendDir, 'runtime-manifest.json'), JSON.stringify({ sourceCommit: 'b'.repeat(40), feishuEmployee: runtime }));
    await writeFile(path.join(pluginDir, `runtime/node${suffix}`), 'signed node fixture');
    await assert.rejects(validateFeishuRuntime(backendDir, runtime), /digest mismatch/);
    await finalizeFeishuRuntimeManifest(backendDir);
    const finalized = JSON.parse(await readFile(path.join(backendDir, 'runtime-manifest.json'), 'utf8'));
    await validateFeishuRuntime(backendDir, finalized.feishuEmployee);
    assert.equal(finalized.sourceCommit, 'b'.repeat(40));
    await writeFile(path.join(pluginDir, 'worker/main.mjs'), 'modified source');
    await assert.rejects(finalizeFeishuRuntimeManifest(backendDir), /worker files changed/);
    await writeFile(path.join(prepareOptions.cacheDir, assets.node.sha256), 'tampered cache');
    await assert.rejects(prepareFeishuRuntime({ ...prepareOptions, download: () => { throw new Error('corrupt cache must not download'); }, run: () => { throw new Error('must not execute tampered content'); } }), /archive checksum mismatch/);
    await rm(prepareOptions.cacheDir, { recursive: true });
    await assert.rejects(prepareFeishuRuntime({ ...prepareOptions, download: async () => Buffer.from('tampered archive'), run: () => { throw new Error('must not execute tampered content'); } }), /archive checksum mismatch/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

}

test('pins official architecture-specific releases and refuses unsupported targets', () => {
  assert.equal(feishuRuntimeAssets('darwin', 'arm64').node.version, '24.13.0');
  assert.match(feishuRuntimeAssets('win32', 'amd64').cli.url, /lark-cli-1\.0\.100-windows-amd64\.zip$/);
  assert.throws(() => feishuRuntimeAssets('darwin', 'amd64'), /Unsupported Feishu runtime target/);
});

test('runtime files cannot escape the copied backend through paths or symlinks', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-feishu-containment-'));
  try {
    const backend = path.join(root, 'backend');
    await mkdir(backend);
    await writeFile(path.join(root, 'outside'), 'outside');
    await symlink(path.join(root, 'outside'), path.join(backend, 'linked'));
    await assert.rejects(resolveFeishuRuntimeFile(backend, '../outside'), /canonical relative path/);
    await assert.rejects(resolveFeishuRuntimeFile(backend, 'linked'), /escapes backend directory/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
