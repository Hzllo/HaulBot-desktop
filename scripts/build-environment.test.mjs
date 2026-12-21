import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { applyBuildEnvironment, resolveBuildEnvironment } from './build-environment.mjs';

const testEnv = {
  HAULBOT_BUILD_ENV: 'test',
  HAULBOT_TEST_TMS_BASE_URL: 'https://test-tms.example/api/',
  HAULBOT_TEST_DATA_BASE_URL: 'http://test-data.example:8080/',
};
const testUrls = { TMS_API_BASE_URL: 'https://test-tms.example/api', DATA_API_BASE_URL: 'http://test-data.example:8080', TMS_MCP_BASE_URL: 'https://data.test.haulgonb.com' };
const prodUrls = { TMS_API_BASE_URL: 'https://prod-tms.example/api', DATA_API_BASE_URL: 'https://prod-data.example', TMS_MCP_BASE_URL: 'https://prod-data.example' };
// Core source/packaged URL contract, with example defaults and no application imports.
const authSource = `import os
TMS_API_BASE_URL = "${prodUrls.TMS_API_BASE_URL}"
DATA_API_BASE_URL = "${prodUrls.DATA_API_BASE_URL}"
TMS_MCP_BASE_URL = ""
TMS_BASE_URL_ENV = "HAULBOT_TMS_BASE_URL"
DATA_BASE_URL_ENV = "HAULBOT_DATA_BASE_URL"
def _source_run_override(name):
    if os.environ.get("ASTRBOT_DESKTOP_CLIENT") or is_frozen_runtime():
        return None
    return os.environ.get(name, "").strip().rstrip("/") or None
def tms_base_url():
    return _source_run_override(TMS_BASE_URL_ENV) or TMS_API_BASE_URL
def data_base_url():
    return _source_run_override(DATA_BASE_URL_ENV) or DATA_API_BASE_URL
`;

const fixture = (t, content = authSource) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haulbot-build-env-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const relative = 'astrbot/dashboard/services/auth_service.py';
  const sourceDir = path.join(root, 'source');
  const appDir = path.join(root, 'app');
  const source = path.join(sourceDir, relative);
  const target = path.join(appDir, relative);
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(source, content);
  fs.writeFileSync(target, 'stale staging copy');
  return { sourceDir, appDir, source, target };
};

const readUrls = (file, extraEnv = {}, frozen = false) => {
  const result = spawnSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), ['-c', `
import json, sys
scope = {"is_frozen_runtime": lambda: sys.argv[2] == "frozen"}
with open(sys.argv[1], encoding="utf-8") as source:
    exec(compile(source.read(), sys.argv[1], "exec"), scope)
print(json.dumps({"TMS_API_BASE_URL": scope["tms_base_url"](), "DATA_API_BASE_URL": scope["data_base_url"](), "TMS_MCP_BASE_URL": scope["TMS_MCP_BASE_URL"] or scope["data_base_url"]()}))
`, file, frozen ? 'frozen' : 'source'], {
    encoding: 'utf8',
    env: { ...process.env, ASTRBOT_DESKTOP_CLIENT: '', HAULBOT_TMS_BASE_URL: '', HAULBOT_DATA_BASE_URL: '', ...extraEnv },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

test('production is the default and ignores test configuration, including invalid addresses', () => {
  assert.deepEqual(resolveBuildEnvironment({}), { name: 'prod', urls: {} });
  assert.deepEqual(resolveBuildEnvironment({ ...testEnv, HAULBOT_BUILD_ENV: 'prod', HAULBOT_TEST_TMS_BASE_URL: 'invalid' }), { name: 'prod', urls: {} });
  assert.deepEqual(resolveBuildEnvironment(testEnv), { name: 'test', urls: testUrls });
  for (const name of ['', ' ', 'staging', 'TEST']) {
    assert.throws(() => resolveBuildEnvironment({ HAULBOT_BUILD_ENV: name }), { message: 'HAULBOT_BUILD_ENV must be prod or test.' });
  }
});

test('test requires both addresses and reports variable names without values', () => {
  for (const variable of ['HAULBOT_TEST_TMS_BASE_URL', 'HAULBOT_TEST_DATA_BASE_URL']) {
    for (const value of [undefined, '', '  ']) {
      assert.throws(() => resolveBuildEnvironment({ ...testEnv, [variable]: value }), { message: `${variable} is required for test packaging.` });
    }
    for (const value of ['relative/api', 'ftp://invalid.example', 'https:/// ', 'https:/invalid.example', 'https://', 'https://bad.example:65536', 'https://user:secret@invalid.example', 'https://invalid.example?key=secret', 'https://invalid.example#secret', 'https://invalid.example/ space', 'https://invalid.example\\path', 'https://invalid.example/\u0000']) {
      assert.throws(() => resolveBuildEnvironment({ ...testEnv, [variable]: value }), { message: `${variable} must be an absolute HTTP(S) URL without credentials, query, fragment or whitespace.` });
    }
  }
});

test('all three constants are injected from pristine source on repeat and reverse environment switches', (t) => {
  const files = fixture(t, authSource.replaceAll('\n', '\r\n'));
  for (const env of [testEnv, testEnv, {}, { ...testEnv, HAULBOT_TEST_TMS_BASE_URL: 'https://second-tms.example/api' }, { ...testEnv, HAULBOT_TEST_DATA_BASE_URL: 'https://second-data.example' }, { ...testEnv, HAULBOT_BUILD_ENV: 'prod' }]) {
    const environment = resolveBuildEnvironment(env);
    applyBuildEnvironment({ ...files, environment });
    assert.deepEqual(readUrls(files.target), environment.name === 'test' ? environment.urls : prodUrls);
    assert.equal(fs.readFileSync(files.source, 'utf8'), authSource.replaceAll('\n', '\r\n'));
  }
  assert.equal(fs.readFileSync(files.target, 'utf8'), fs.readFileSync(files.source, 'utf8'));
});

test('packaged URLs stay fixed while the untouched source still honors debug overrides', (t) => {
  const files = fixture(t);
  applyBuildEnvironment({ ...files, environment: resolveBuildEnvironment(testEnv) });
  const runtimeEnv = { ...testEnv, HAULBOT_BUILD_ENV: 'prod', HAULBOT_TEST_TMS_BASE_URL: 'https://other.example', HAULBOT_TMS_BASE_URL: 'https://debug-tms.example/api/', HAULBOT_DATA_BASE_URL: 'https://debug-data.example/' };
  assert.deepEqual(readUrls(files.target, { ...runtimeEnv, ASTRBOT_DESKTOP_CLIENT: '1' }), testUrls);
  assert.deepEqual(readUrls(files.target, runtimeEnv, true), testUrls);
  assert.deepEqual(readUrls(files.source, runtimeEnv), { TMS_API_BASE_URL: 'https://debug-tms.example/api', DATA_API_BASE_URL: 'https://debug-data.example', TMS_MCP_BASE_URL: 'https://debug-data.example' });
});

test('URL path characters remain data when serialized into Python constants', (t) => {
  const files = fixture(t);
  const environment = resolveBuildEnvironment({ ...testEnv, HAULBOT_TEST_TMS_BASE_URL: `https://tms.example/api/$&"'` });
  applyBuildEnvironment({ ...files, environment });
  assert.equal(readUrls(files.target).TMS_API_BASE_URL, `https://tms.example/api/$&%22'`);
});

test('unsupported Core constants fail before writing any test value', (t) => {
  for (const content of [authSource.replace('DATA_API_BASE_URL =', 'RENAMED ='), authSource.replace('TMS_MCP_BASE_URL =', 'RENAMED ='), `${authSource}TMS_API_BASE_URL = "https://duplicate.example"\n`]) {
    const files = fixture(t, content);
    assert.throws(() => applyBuildEnvironment({ ...files, environment: resolveBuildEnvironment(testEnv) }), /must define exactly one (?:TMS_API_BASE_URL|DATA_API_BASE_URL|TMS_MCP_BASE_URL) string constant/);
    assert.equal(fs.readFileSync(files.target, 'utf8'), 'stale staging copy');
  }
});

test('injection refuses a source alias or an output symlink', (t) => {
  const files = fixture(t);
  const environment = resolveBuildEnvironment(testEnv);
  assert.throws(() => applyBuildEnvironment({ ...files, appDir: files.sourceDir, environment }), /isolated Core copy/);
  fs.unlinkSync(files.target);
  fs.linkSync(files.source, files.target);
  assert.throws(() => applyBuildEnvironment({ ...files, environment }), /isolated Core copy/);
  if (process.platform !== 'win32') {
    fs.unlinkSync(files.target);
    fs.symlinkSync(files.source, files.target);
    assert.throws(() => applyBuildEnvironment({ ...files, environment }), /isolated Core copy/);
  }
  assert.equal(fs.readFileSync(files.source, 'utf8'), authSource);
});

test('production keeps older Core refs without the test injection entry unchanged', (t) => {
  const files = fixture(t);
  fs.unlinkSync(files.source);
  fs.unlinkSync(files.target);
  applyBuildEnvironment({ ...files, environment: resolveBuildEnvironment({}) });
  assert.equal(fs.existsSync(files.target), false);
});
