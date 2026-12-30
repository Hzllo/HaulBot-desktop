import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { prepareBrowserRuntime } from './browser-runtime.mjs';

const fixture = (t) => {
  const backendDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haulbot browser '));
  t.after(() => fs.rmSync(backendDir, { recursive: true, force: true }));
  const plugin = path.join(backendDir, 'app/astrbot/builtin_stars/haulbot_browser');
  const write = (file, text) => {
    const target = path.join(plugin, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  write('package.json', JSON.stringify({ dependencies: { '@playwright/cli': '0.1.27', playwright: '1.67.0-alpha' } }));
  write('package-lock.json', '{}');
  write('worker.mjs', 'const ready = true;');
  const nodePath = path.join(backendDir, 'bundled node');
  const run = (program, args, options) => {
    assert.equal(options.cwd, plugin);
    if (program === nodePath) return spawnSync(process.execPath, args, options);
    write('node_modules/@playwright/cli/playwright-cli.js', "if (process.argv[2] !== '--version') process.exit(1); console.log('0.1.27');");
    write('node_modules/playwright/package.json', '{"version":"1.67.0-alpha"}');
    write('node_modules/playwright/index.js', "exports.chromium = { name: () => 'chromium' };");
    return { status: 0, stdout: '' };
  };
  return { backendDir, plugin, nodePath, run };
};

test('installs the locked CLI and SDK in the copied plugin and probes both with bundled Node', (t) => {
  const options = fixture(t);
  for (const platform of ['darwin', 'win32']) {
    const calls = [];
    prepareBrowserRuntime({ ...options, platform, run: (program, args, config) => {
      calls.push([program, ...args]);
      return options.run(program, args, config);
    } });
    const command = platform === 'win32' ? ['cmd.exe', '/d', '/c', 'npm.cmd'] : ['npm'];
    assert.deepEqual(calls[0], [...command, 'ci', '--ignore-scripts', '--omit=dev', '--no-audit',
      '--no-fund', '--no-bin-links', '--prefer-offline']);
    assert.deepEqual(calls.slice(1).map(([program]) => program), [options.nodePath, options.nodePath, options.nodePath]);
  }
});

test('a missing lock or bundled Node fails before installation, and npm errors stop preparation', (t) => {
  const options = fixture(t);
  const noRun = () => assert.fail('must not run a command');
  assert.throws(() => prepareBrowserRuntime({ ...options, nodePath: undefined, run: noRun }), /bundled Node/);
  for (const result of [{ status: 1 }, { error: { code: 'ENOENT' } }]) {
    assert.throws(() => prepareBrowserRuntime({ ...options, run: () => result }), /npm ci failed/);
  }
  fs.rmSync(path.join(options.plugin, 'package-lock.json'));
  assert.throws(() => prepareBrowserRuntime({ ...options, run: noRun }), /package-lock.json/);
  fs.writeFileSync(path.join(options.plugin, 'package-lock.json'), '{}');
  fs.rmSync(path.join(options.plugin, 'worker.mjs'));
  assert.throws(() => prepareBrowserRuntime({ ...options, run: noRun }), /worker.mjs/);
});

test('rejects an SDK that does not match the Core pin', (t) => {
  const options = fixture(t);
  fs.writeFileSync(path.join(options.plugin, 'package.json'),
    JSON.stringify({ dependencies: { '@playwright/cli': '0.1.27', playwright: '1.60.0' } }));
  assert.throws(() => prepareBrowserRuntime(options), /Playwright.*version/);
});
