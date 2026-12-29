import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const bootstrapPath = new URL('../../src-tauri/src/bridge_bootstrap.js', import.meta.url);
const chatTransportContractPath = new URL(
  '../../src-tauri/src/desktop_bridge_chat_transport_contract.json',
  import.meta.url,
);

const flushAsyncWork = () => new Promise((resolve) => setImmediate(resolve));

function createStorage(values) {
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(String(key), String(value));
    },
    removeItem(key) {
      values.delete(String(key));
    },
    clear() {
      values.clear();
    },
  };
}

function runBootstrap(source, sharedState = {}) {
  const localValues = sharedState.localValues || new Map();
  const sessionValues = sharedState.sessionValues || new Map();
  const navigation = sharedState.navigation || { reloads: 0 };
  sharedState.localValues = localValues;
  sharedState.sessionValues = sessionValues;
  sharedState.navigation = navigation;
  const invocations = [];
  const intervals = [];
  class Storage {}
  if (sharedState.nativeStorage) {
    Object.assign(Storage.prototype, {
      getItem(key) {
        sharedState.beforeStorageRead?.(key);
        return this.values.get(key) ?? null;
      },
      setItem(key, value) { this.values.set(String(key), String(value)); },
      removeItem(key) { this.values.delete(String(key)); },
      clear() { this.values.clear(); },
    });
  }
  const makeStorage = (values) => {
    if (!sharedState.nativeStorage) return createStorage(values);
    const storage = Object.assign(new Storage(), { values });
    if (sharedState.allowStorageOverrides) {
      const { setItem, removeItem, clear } = Storage.prototype;
      return Object.assign(storage, { setItem, removeItem, clear });
    }
    // Native Storage can reject instance-level method overrides.
    return Object.preventExtensions(storage);
  };
  const localStorage = makeStorage(localValues);
  const sessionStorage = makeStorage(sessionValues);
  const location = {
    href: 'http://127.0.0.1:6185/#/auth/login',
    origin: 'http://127.0.0.1:6185',
    hash: '#/auth/login',
    assign() {},
    replace() {},
    reload() {
      navigation.reloads += 1;
    },
    toString() {
      return this.href;
    },
  };
  const window = {
    Storage: sharedState.nativeStorage ? Storage : undefined,
    __TAURI_INTERNALS__: {
      event: sharedState.event,
      async invoke(command, payload = {}) {
        invocations.push({ command, payload });
        if (command === 'desktop_bridge_set_startup_theme') {
          return sharedState.saveTheme?.(payload.theme);
        }
        if (command === 'desktop_bridge_install_app_update' && sharedState.install) {
          return sharedState.install();
        }
        if (command === 'desktop_bridge_download_app_update') {
          return sharedState.download();
        }
        if (command === 'plugin:event|listen') {
          throw new Error('event bridge is not configured in this test');
        }
        return { ok: true, reason: null };
      },
    },
    localStorage,
    sessionStorage,
    location,
    open: () => null,
    addEventListener: sharedState.addEventListener ?? (() => {}),
    setTimeout: sharedState.setTimeout,
    clearTimeout: sharedState.clearTimeout,
    setInterval(handler, delay) {
      intervals.push({ handler, delay });
      return intervals.length;
    },
  };
  class MockElement {}
  class MockAnchor extends MockElement {}
  const document = {
    get readyState() { return sharedState.readyState; },
    addEventListener() {},
    getElementById(id) {
      if (id !== 'app') return null;
      return {
        hasChildNodes() {
          return sharedState.appMounted === true;
        },
      };
    },
  };
  const quietConsole = { warn() {}, error() {}, log() {} };

  runInNewContext(
    source
      .replace('{TRAY_RESTART_BACKEND_EVENT}', 'astrbot://tray-restart-backend')
      .replace('{CHAT_TRANSPORT_MODE_STORAGE_KEY}', 'chat_transport_mode')
      .replace('{CHAT_TRANSPORT_MODE_WEBSOCKET}', 'websocket')
      .replace('{DASHBOARD_ORIGIN}', sharedState.dashboardOrigin ?? location.origin)
      .replace('{STARTUP_THEME_REVISION}', String(sharedState.themeRevision ?? 1)),
    {
      window,
      document,
      URL,
      Element: MockElement,
      HTMLAnchorElement: MockAnchor,
      console: quietConsole,
      process: { env: { NODE_ENV: 'production' } },
    },
  );

  return {
    window,
    localStorage,
    sessionStorage,
    invocations,
    intervals,
    navigation,
  };
}

function startupThemeRequests(invocations) {
  return invocations
    .filter(({ command }) => command === 'desktop_bridge_set_startup_theme')
    .map(({ payload }) => payload.theme);
}

test('Dashboard reports its document revision only when its own load completes', async () => {
  const source = await readFile(bootstrapPath, 'utf8');
  const listeners = new Map();
  const state = {
    themeRevision: 7,
    readyState: 'loading',
    addEventListener: (event, handler) => listeners.set(event, handler),
  };
  const { invocations } = runBootstrap(source, state);
  const readyRevisions = () => invocations
    .filter(({ command }) => command === 'desktop_bridge_dashboard_loaded')
    .map(({ payload }) => payload.revision);
  assert.deepEqual(readyRevisions(), []);
  state.readyState = 'complete';
  listeners.get('load')?.();
  assert.deepEqual(readyRevisions(), [7]);

  const completed = runBootstrap(source, { themeRevision: 8, readyState: 'complete' });
  assert.equal(completed.invocations.find(({ command }) => command === 'desktop_bridge_dashboard_loaded')
    ?.payload.revision, 8);

  const other = runBootstrap(source, { dashboardOrigin: 'http://localhost:1420', readyState: 'complete' });
  assert.equal(other.invocations.some(({ command }) => command === 'desktop_bridge_dashboard_loaded'), false);
});

test('startup theme requests carry the native revision of their Dashboard document', async () => {
  const source = await readFile(bootstrapPath, 'utf8');
  for (const themeRevision of [1, 2]) {
    const { invocations } = runBootstrap(source, { themeRevision });
    await flushAsyncWork();
    const request = invocations.find(({ command }) => command === 'desktop_bridge_set_startup_theme');
    assert.equal(request?.payload.revision, themeRevision);
  }
});

for (const allowStorageOverrides of [false, true]) {
  test(`bridge saves theme changes with ${allowStorageOverrides ? 'own' : 'prototype'} storage methods`, async () => {
    const source = await readFile(bootstrapPath, 'utf8');
    const { localStorage, sessionStorage, invocations } = runBootstrap(source, {
      nativeStorage: true,
      allowStorageOverrides,
      localValues: new Map([['uiTheme', 'PurpleThemeDark']]),
    });
    for (const method of ['setItem', 'removeItem', 'clear']) {
      assert.equal(Object.hasOwn(localStorage, method), allowStorageOverrides, method);
    }
    await flushAsyncWork();
    assert.deepEqual(startupThemeRequests(invocations), ['dark']);

    sessionStorage.setItem('themeMode', 'light');
    localStorage.setItem('themeMode', 'system');
    localStorage.setItem('uiTheme', 'PurpleThemeDark');
    await flushAsyncWork();
    assert.deepEqual(startupThemeRequests(invocations), ['dark', 'system']);

    localStorage.setItem('themeMode', 'light');
    await flushAsyncWork();
    localStorage.removeItem('themeMode');
    await flushAsyncWork();
    localStorage.clear();
    await flushAsyncWork();
    assert.deepEqual(startupThemeRequests(invocations), ['dark', 'system', 'light', 'dark', 'system']);
  });
}

test('bridge waits for an in-flight theme save before sending the latest choice', async () => {
  const source = await readFile(bootstrapPath, 'utf8');
  let finishDarkSave;
  const darkSave = new Promise((resolve) => { finishDarkSave = resolve; });
  const { localStorage, invocations } = runBootstrap(source, {
    nativeStorage: true,
    localValues: new Map([['themeMode', 'dark']]),
    saveTheme: (theme) => theme === 'dark' ? darkSave : undefined,
  });
  await flushAsyncWork();
  localStorage.setItem('themeMode', 'system');
  localStorage.setItem('themeMode', 'light');
  await flushAsyncWork();
  assert.deepEqual(startupThemeRequests(invocations), ['dark']);

  finishDarkSave();
  await flushAsyncWork();
  assert.deepEqual(startupThemeRequests(invocations), ['dark', 'light']);
});

test('bridge retries repeated startup theme save failures until the save succeeds', async () => {
  const source = await readFile(bootstrapPath, 'utf8');
  const retryDelays = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
  let failuresRemaining = retryDelays.length;
  const timers = [];
  const { invocations } = runBootstrap(source, {
    nativeStorage: true,
    localValues: new Map([['themeMode', 'dark']]),
    saveTheme() {
      if (failuresRemaining-- > 0) throw new Error('temporary IPC failure');
    },
    setTimeout: (run, delay) => timers.push({ run, delay }),
  });
  await flushAsyncWork();
  for (const [attempt, delay] of retryDelays.entries()) {
    assert.deepEqual(startupThemeRequests(invocations), Array(attempt + 1).fill('dark'));
    assert.deepEqual(timers.map((timer) => timer.delay), [delay]);
    timers.shift().run();
    await flushAsyncWork();
  }
  assert.deepEqual(startupThemeRequests(invocations), Array(retryDelays.length + 1).fill('dark'));
  assert.equal(timers.length, 0);
});

test('bridge retries an interrupted theme storage read without a storage mutation', async () => {
  const source = await readFile(bootstrapPath, 'utf8');
  let failuresRemaining = 2;
  const timers = [];
  const { invocations } = runBootstrap(source, {
    nativeStorage: true,
    localValues: new Map([['themeMode', 'dark']]),
    beforeStorageRead(key) {
      if (key === 'themeMode' && failuresRemaining-- > 0) throw new Error('storage unavailable');
    },
    setTimeout: (run, delay) => timers.push({ run, delay }),
  });
  for (const delay of [1000, 2000]) {
    await flushAsyncWork();
    assert.deepEqual(startupThemeRequests(invocations), []);
    assert.deepEqual(timers.map((timer) => timer.delay), [delay]);
    timers.shift().run();
  }
  await flushAsyncWork();
  assert.deepEqual(startupThemeRequests(invocations), ['dark']);
  assert.equal(timers.length, 0);
});

test('bridge interrupts retry backoff when the Dashboard theme changes', async () => {
  const source = await readFile(bootstrapPath, 'utf8');
  const timers = new Map();
  let nextTimerId = 0;
  const { invocations, localStorage } = runBootstrap(source, {
    nativeStorage: true,
    localValues: new Map([['themeMode', 'dark']]),
    saveTheme(theme) {
      if (theme === 'dark') throw new Error('temporary IPC failure');
    },
    setTimeout(run) {
      const id = ++nextTimerId;
      timers.set(id, run);
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  await flushAsyncWork();
  localStorage.setItem('uiTheme', 'PurpleThemeDark');
  await flushAsyncWork();
  assert.deepEqual(startupThemeRequests(invocations), ['dark']);
  assert.deepEqual([...timers.keys()], [1]);

  localStorage.setItem('themeMode', 'light');
  await flushAsyncWork();
  assert.deepEqual(startupThemeRequests(invocations), ['dark', 'light']);
  assert.equal(timers.size, 0);
});

test('bridge bootstrap defines astrbotAppUpdater methods', async () => {
  const source = await readFile(bootstrapPath, 'utf8');

  assert.match(source, /window\.astrbotAppUpdater\s*=\s*\{/);
  assert.match(source, /getUpdateChannel:\s*\(\)\s*=>/);
  assert.match(source, /setUpdateChannel:\s*\(channel\)\s*=>/);
  assert.match(source, /checkForAppUpdate:\s*\(\)\s*=>/);
  assert.match(source, /installAppUpdate:\s*\(\)\s*=>/);
});

test('bridge bootstrap exposes a repair install action through the desktop bridge', async () => {
  const source = await readFile(bootstrapPath, 'utf8');
  assert.match(source, /OPEN_REPAIR_INSTALL:\s*'desktop_bridge_open_repair_install'/);

  const runtime = runBootstrap(source);
  const result = await runtime.window.astrbotDesktop.openRepairInstall();

  assert.equal(result.ok, true);
  assert.equal(
    runtime.invocations.at(-1)?.command,
    'desktop_bridge_open_repair_install',
  );
});

test('update checks are on demand and downloads pass only the version and clean up progress listeners', async () => {
  const source = await readFile(bootstrapPath, 'utf8');
  for (const failure of [false, true]) {
    let emit;
    let removed = 0;
    const runtime = runBootstrap(source, {
      event: { listen(name, listener) {
        if (name === 'astrbot://app-update-progress') {
          emit = listener;
          return () => { removed += 1; };
        }
      } },
      download() {
        emit({ payload: 38 });
        if (failure) throw 'checksum';
        return { ok: true, path: 'Downloads/HaulBot.dmg' };
      },
    });
    assert.equal(runtime.invocations.some(({ command }) => command.includes('app_update')), false);
    const updater = runtime.window.astrbotAppUpdater;
    await updater.checkForAppUpdate();
    assert.equal(runtime.invocations.at(-1).command, 'desktop_bridge_check_app_update');
    const progress = [];
    const result = await updater.downloadAppUpdate('4.30.10', value => progress.push(value));
    const download = runtime.invocations.at(-1);
    assert.equal(download.command, 'desktop_bridge_download_app_update');
    assert.deepEqual({ ...download.payload }, { version: '4.30.10' });
    assert.deepEqual(progress, [38]);
    assert.equal(removed, 1);
    assert.equal(result.ok, !failure);
    if (failure) assert.equal(result.reason, 'checksum');
  }
});

test('manual installation preserves the native refusal without progress subscriptions', async () => {
  const source = await readFile(bootstrapPath, 'utf8');
  let listeners = 0;
  const runtime = runBootstrap(source, {
    event: { listen(name) { if (name === 'astrbot://app-update-progress') listeners += 1; return () => {}; } },
    install() { return { ok: false, reason: 'Download the HaulBot installer and quit HaulBot.' }; },
  });
  const result = await runtime.window.astrbotAppUpdater.installAppUpdate();
  assert.equal(result.ok, false);
  assert.match(result.reason, /HaulBot installer/);
  assert.equal(listeners, 0);
  assert.equal(runtime.invocations.filter(({ command }) => command === 'desktop_bridge_install_app_update').length, 1);
});

test('bridge bootstrap leaves dashboard login to the TMS account form', async () => {
  const source = await readFile(bootstrapPath, 'utf8');
  assert.doesNotMatch(source, /desktop_bridge_get_auth_token|refreshDesktopAuthSession/);

  const runtime = runBootstrap(source);
  await flushAsyncWork();
  runtime.localStorage.setItem('token', 'tms-session-jwt');
  await flushAsyncWork();
  const before = runtime.invocations.length;
  runtime.localStorage.removeItem('token');
  await flushAsyncWork();

  // Removing the token only clears the shell copy; it never signs the user back in.
  assert.deepEqual(
    runtime.invocations.slice(before).map(({ command, payload }) => [command, payload.authToken]),
    [['desktop_bridge_set_auth_token', null]],
  );
  assert.equal(runtime.localStorage.getItem('token'), null);
  assert.equal(runtime.window.location.hash, '#/auth/login');
  assert.equal(runtime.intervals.length, 0);
  assert.equal(runtime.window.astrbotDesktop.refreshAuthSession, undefined);
});

test('bridge bootstrap transport placeholders are backed by the shared contract', async () => {
  const [source, rawContract] = await Promise.all([
    readFile(bootstrapPath, 'utf8'),
    readFile(chatTransportContractPath, 'utf8'),
  ]);
  const contract = JSON.parse(rawContract);

  assert.equal(typeof contract.storageKey, 'string');
  assert.equal(typeof contract.websocketValue, 'string');
  assert.match(source, /if \(typeof window === 'undefined'\) return;/);
  assert.match(source, /\{CHAT_TRANSPORT_MODE_STORAGE_KEY\}/);
  assert.match(source, /\{CHAT_TRANSPORT_MODE_WEBSOCKET\}/);
});
