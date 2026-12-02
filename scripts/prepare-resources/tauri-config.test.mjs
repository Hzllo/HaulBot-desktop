import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const tauriConfigPath = new URL('../../src-tauri/tauri.conf.json', import.meta.url);

test('main Tauri window disables background throttling', async () => {
  const tauriConfig = JSON.parse(await readFile(tauriConfigPath, 'utf8'));
  const windows = tauriConfig?.app?.windows;

  assert.ok(Array.isArray(windows), 'expected tauri config app.windows to be an array');

  const mainWindow = windows.find((windowConfig) => windowConfig.label === 'main');

  assert.ok(mainWindow, 'expected tauri config to define a main window');
  assert.equal(
    mainWindow.backgroundThrottling,
    'disabled',
    'expected the main window to disable background throttling',
  );
});

test('main Tauri window starts hidden to avoid silent-launch flash', async () => {
  const tauriConfig = JSON.parse(await readFile(tauriConfigPath, 'utf8'));
  const windows = tauriConfig?.app?.windows;

  assert.ok(Array.isArray(windows), 'expected tauri config app.windows to be an array');

  const mainWindow = windows.find((windowConfig) => windowConfig.label === 'main');

  assert.ok(mainWindow, 'expected tauri config to define a main window');
  assert.equal(
    mainWindow.visible,
    false,
    'expected the main window to stay hidden until startup settings are applied',
  );
});

test('HaulBot bundles its own identity and requires manual distribution', async () => {
  const config = JSON.parse(await readFile(tauriConfigPath, 'utf8'));
  const mac = JSON.parse(await readFile(new URL('../../src-tauri/tauri.macos.conf.json', import.meta.url), 'utf8'));
  assert.equal(config.productName, 'HaulBot');
  assert.equal(config.identifier, 'com.haulgo.haulbot');
  assert.equal(config.bundle.createUpdaterArtifacts, false);
  assert.equal(config.bundle.macOS.minimumSystemVersion, '14.0');
  assert.equal(config.plugins.updater, undefined);
  assert.deepEqual(config.plugins['deep-link'].desktop.schemes, ['haulbot']);
  assert.equal(mac.app.windows[0].title, 'HaulBot');
});
