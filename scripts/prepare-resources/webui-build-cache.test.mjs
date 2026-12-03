import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { recordWebuiBuild, reuseWebuiBuild, webuiBuildCacheKey } from './webui-build-cache.mjs';

const sourceFixture = async (root) => {
  const sourceDir = path.join(root, 'core');
  const files = {
    'dashboard/package.json': '{"scripts":{"build":"vite build"}}',
    'dashboard/pnpm-lock.yaml': 'lockfileVersion: 9\n',
    'dashboard/vite.config.ts': 'export default {};\n',
    'dashboard/src/main.js': 'export const value = "first";\nexport const color = import.meta.env.VITE_FIXTURE_COLOR;\n',
    'astrbot/__init__.py': '__version__ = "4.30.0-beta.2"\n',
    'astrbot/core/utils/t2i/template/shiki_runtime.iife.js': 'shiki();\n',
  };
  for (const [relative, contents] of Object.entries(files)) {
    const filename = path.join(sourceDir, relative);
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, contents);
  }
  return sourceDir;
};

test('the build key follows source, lock/config, external assets, environment and tools', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-webui-key-'));
  try {
    const sourceDir = await sourceFixture(root);
    const options = { sourceDir, coreVersion: '4.30.0-beta.2', environment: { VITE_ASTRBOT_RELEASE_BASE_URL: 'https://example.test/one' }, toolVersions: { node: '24.13.0', pnpm: '10.28.2', platform: 'darwin', arch: 'arm64' } };
    const key = await webuiBuildCacheKey(options);
    for (const relative of ['dashboard/src/main.js', 'dashboard/pnpm-lock.yaml', 'dashboard/vite.config.ts', 'astrbot/__init__.py', 'astrbot/core/utils/t2i/template/shiki_runtime.iife.js']) {
      const filename = path.join(sourceDir, relative);
      const original = await readFile(filename);
      await writeFile(filename, 'changed');
      assert.notEqual(await webuiBuildCacheKey(options), key, relative);
      await writeFile(filename, original);
    }
    assert.notEqual(await webuiBuildCacheKey({ ...options, coreVersion: '4.30.0' }), key);
    assert.notEqual(await webuiBuildCacheKey({ ...options, environment: { ...options.environment, VITE_ASTRBOT_RELEASE_BASE_URL: 'https://example.test/two' } }), key);
    for (const [name, value] of [['VITE_FIXTURE_COLOR', 'blue'], ['NODE_ENV', 'development'], ['NODE_OPTIONS', '--conditions=fixture']]) {
      assert.notEqual(await webuiBuildCacheKey({ ...options, environment: { ...options.environment, [name]: value } }), key, name);
    }
    for (const [name, value] of [['ASTRBOT_SOURCE_GIT_REF', 'a'.repeat(40)], ['ASTRBOT_SOURCE_DIR', '/fixture/other-core'], ['API_TOKEN', 'fixture-value'], ['HTTPS_PROXY', 'https://proxy.example.test']]) {
      assert.equal(await webuiBuildCacheKey({ ...options, environment: { ...options.environment, [name]: value } }), key, name);
    }
    assert.notEqual(await webuiBuildCacheKey({ ...options, toolVersions: { ...options.toolVersions, pnpm: '10.29.0' } }), key);
    for (const relative of ['dashboard/node_modules/fixture.js', 'dashboard/dist/index.html', 'dashboard/src/assets/mdi-subset/font.woff2']) {
      await mkdir(path.dirname(path.join(sourceDir, relative)), { recursive: true });
      await writeFile(path.join(sourceDir, relative), 'generated output');
    }
    assert.equal(await webuiBuildCacheKey(options), key);
    await rm(path.join(sourceDir, 'astrbot/core/utils/t2i/template/shiki_runtime.iife.js'));
    assert.notEqual(await webuiBuildCacheKey(options), key);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const mutation of ['changed', 'missing', 'extra', 'symlink', 'root-symlink', 'invalid-metadata']) {
  test(`a matching build cache rejects ${mutation} output`, { skip: process.platform === 'win32' && mutation.includes('symlink') }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-webui-cache-'));
    try {
      const webuiDir = path.join(root, 'webui');
      await mkdir(path.join(webuiDir, 'assets'), { recursive: true });
      await writeFile(path.join(webuiDir, 'index.html'), '<script src="/assets/app.js"></script>');
      await writeFile(path.join(webuiDir, 'assets/app.js'), 'entry();');
      await writeFile(path.join(webuiDir, 'assets/version'), 'v4.30.0-beta.2\n');
      const options = { cachePath: path.join(root, 'cache.json'), key: 'a'.repeat(64), webuiDir, coreVersion: '4.30.0-beta.2' };
      assert.equal(await reuseWebuiBuild(options), false);
      await recordWebuiBuild(options);
      assert.equal(await reuseWebuiBuild(options), true);
      assert.equal(await reuseWebuiBuild({ ...options, key: 'b'.repeat(64) }), false);
      const asset = path.join(webuiDir, 'assets/app.js');
      if (mutation === 'changed') await writeFile(asset, 'changed();');
      if (mutation === 'missing') await rm(asset);
      if (mutation === 'extra') await writeFile(path.join(webuiDir, 'extra.js'), 'extra();');
      if (mutation === 'invalid-metadata') await writeFile(options.cachePath, 'null');
      if (mutation === 'symlink') {
        await rename(asset, path.join(root, 'outside.js'));
        await symlink(path.join(root, 'outside.js'), asset);
      }
      if (mutation === 'root-symlink') {
        await rename(webuiDir, path.join(root, 'original-webui'));
        await symlink(path.join(root, 'original-webui'), webuiDir);
      }
      await assert.rejects(reuseWebuiBuild(options), /cache content mismatch|symlink|Invalid WebUI build cache/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('resource preparation skips install/build only for unchanged validated WebUI inputs', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-webui-prepare-'));
  try {
    const sourceDir = await sourceFixture(root);
    const projectRoot = path.join(root, 'desktop');
    const tools = path.join(root, 'tools');
    await mkdir(projectRoot);
    await mkdir(tools);
    const log = path.join(root, 'pnpm.log');
    const fakePnpm = path.join(tools, 'pnpm-fixture.cjs');
    await writeFile(fakePnpm, `
      const fs = require('node:fs'), path = require('node:path');
      const args = process.argv.slice(2);
      if (args.includes('--version')) { console.log('10.28.2'); process.exit(0); }
      const dashboard = args[args.indexOf('--dir') + 1];
      const command = args.includes('build') ? 'build' : 'install';
      fs.appendFileSync(process.env.PNPM_FIXTURE_LOG, command + '\\n');
      if (command === 'build') {
        const dist = path.join(dashboard, 'dist');
        fs.mkdirSync(path.join(dist, 'assets'), {recursive: true});
        fs.writeFileSync(path.join(dist, 'index.html'), '<script src="/assets/app.js"></script>');
        fs.writeFileSync(path.join(dist, 'assets/app.js'), fs.readFileSync(path.join(dashboard, 'src/main.js'), 'utf8').replaceAll('import.meta.env.VITE_FIXTURE_COLOR', JSON.stringify(process.env.VITE_FIXTURE_COLOR)));
      }
    `);
    if (process.platform === 'win32') {
      await writeFile(path.join(tools, 'pnpm.cmd'), `@echo off\r\n"${process.execPath}" "${fakePnpm}" %*\r\n`);
    } else {
      await writeFile(path.join(tools, 'pnpm'), `#!${process.execPath}\nrequire(${JSON.stringify(fakePnpm)});\n`);
      await chmod(path.join(tools, 'pnpm'), 0o755);
    }
    const env = { ...process.env, PATH: `${tools}${path.delimiter}${process.env.PATH}`, PNPM_FIXTURE_LOG: log, ASTRBOT_SOURCE_GIT_REF: 'a'.repeat(40), VITE_FIXTURE_COLOR: 'red' };
    const command = `import { prepareWebui } from ${JSON.stringify(new URL('./mode-tasks.mjs', import.meta.url).href)}; await prepareWebui(JSON.parse(process.argv[1]));`;
    const options = { sourceDir, projectRoot, coreVersion: '4.30.0-beta.2', sourceRepoRef: 'v4.30.0-beta.2', isSourceRepoRefVersionTag: true, isDesktopBridgeExpectationStrict: false };
    const prepare = () => spawnSync(process.execPath, ['--input-type=module', '-e', command, JSON.stringify(options)], { env, encoding: 'utf8' });
    const first = prepare();
    assert.equal(first.status, 0, first.stderr);
    env.ASTRBOT_SOURCE_GIT_REF = 'b'.repeat(40);
    const second = prepare();
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /Reusing verified WebUI/);
    assert.equal(await readFile(log, 'utf8'), 'install\nbuild\n');
    env.VITE_FIXTURE_COLOR = 'blue';
    const changedEnvironment = prepare();
    assert.equal(changedEnvironment.status, 0, changedEnvironment.stderr);
    assert.doesNotMatch(changedEnvironment.stdout, /Reusing verified WebUI/);
    assert.equal(await readFile(log, 'utf8'), 'install\nbuild\ninstall\nbuild\n');
    assert.match(await readFile(path.join(projectRoot, 'resources/webui/assets/app.js'), 'utf8'), /color = "blue"/);
    await writeFile(path.join(sourceDir, 'dashboard/src/main.js'), 'export const value = "second";\n');
    const changed = prepare();
    assert.equal(changed.status, 0, changed.stderr);
    assert.equal(await readFile(log, 'utf8'), 'install\nbuild\ninstall\nbuild\ninstall\nbuild\n');
    assert.match(await readFile(path.join(projectRoot, 'resources/webui/assets/app.js'), 'utf8'), /second/);
    assert.equal(await readFile(path.join(projectRoot, 'resources/webui/assets/version'), 'utf8'), 'v4.30.0-beta.2\n');
    await writeFile(path.join(projectRoot, 'resources/webui/extra.js'), 'unattested();');
    const corrupted = prepare();
    assert.notEqual(corrupted.status, 0);
    assert.match(corrupted.stderr, /cache content mismatch/);
    assert.equal(await readFile(log, 'utf8'), 'install\nbuild\ninstall\nbuild\ninstall\nbuild\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
