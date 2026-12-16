import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkpointResources, resourceKey, reusableResources, runStage, summarizeTimings } from './build-stage.mjs';

test('verified preparation survives downstream failure; input changes rebuild and resource tampering fails', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haulbot-stages-'));
  try {
    let preparations = 0;
    const prepare = () => {
      preparations++;
      fs.mkdirSync(path.join(root, 'resources'), { recursive: true });
      fs.writeFileSync(path.join(root, 'resources', 'source.py'), 'current source');
      return { status: 0 };
    };
    runStage('prepare-resources', ['prepare'], { root, key: 'first inputs', run: prepare });
    assert.throws(() => runStage('smoke', ['smoke'], { root, run: () => ({ status: 7 }) }), /exit=7/);
    runStage('prepare-resources', ['prepare'], { root, key: 'first inputs', run: () => assert.fail('Must reuse successful preparation') });
    assert.equal(preparations, 1);
    runStage('prepare-resources', ['prepare'], { root, key: 'changed inputs', run: prepare });
    assert.equal(preparations, 2);
    fs.writeFileSync(path.join(root, 'resources', 'source.py'), 'modified');
    assert.throws(() => reusableResources(root, 'changed inputs'), /changed after/);
    const stages = summarizeTimings(root);
    assert.deepEqual(stages.map((stage) => stage.status), ['passed', 'failed', 'reused', 'passed']);
    assert.ok(stages.every((stage) => stage.elapsedMs >= 0 && stage.startedAt));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('stage CLI preserves failure exit codes and concurrent completion records', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haulbot-stage-cli-'));
  const script = fileURLToPath(new URL('./build-stage.mjs', import.meta.url));
  try {
    const failed = spawnSync(process.execPath, [script, 'fixture-failure', process.execPath, '-e', 'process.exit(7)'], { cwd: root, encoding: 'utf8' });
    assert.equal(failed.status, 7);
    const run = (name) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [script, name, process.execPath, '-e', 'setTimeout(()=>{},20)'], { cwd: root, stdio: 'ignore' });
      child.on('error', reject);
      child.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`exit=${code}`)));
    });
    await Promise.all([run('worker-tests'), run('rust-tests')]);
    const stages = summarizeTimings(root);
    assert.deepEqual(new Set(stages.map((stage) => stage.stage)), new Set(['fixture-failure', 'worker-tests', 'rust-tests']));
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'dist/build-timings.json'), 'utf8')).stages.length, 3);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('resource resume invalidates SDK, native flags, Cargo config and interpreter distribution changes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haulbot-input-key-'));
  try {
    fs.mkdirSync(path.join(root, 'dist'));
    fs.mkdirSync(path.join(root, 'cargo'));
    fs.writeFileSync(path.join(root, 'dist/build-source.json'), JSON.stringify({ sourceCommit: 'a'.repeat(40) }));
    const tools = path.join(root, 'dist/build-tools.json');
    fs.writeFileSync(tools, '{"sdk":"27","runtimeSha256":"old"}');
    const env = { CARGO_HOME: path.join(root, 'cargo') };
    const run = () => ({ status: 0, stdout: 'b'.repeat(40) });
    const original = resourceKey(root, { env, run });
    for (const name of ['SDKROOT', 'RUSTC', 'CARGO_ENCODED_RUSTFLAGS', 'CPPFLAGS', 'CMAKE_TOOLCHAIN_FILE', 'PYO3_CONFIG_FILE']) {
      assert.notEqual(resourceKey(root, { env: { ...env, [name]: 'changed' }, run }), original, name);
    }
    fs.writeFileSync(path.join(root, 'cargo/config.toml'), '[build]\nrustflags=["--cfg=changed"]');
    assert.notEqual(resourceKey(root, { env, run }), original);
    fs.rmSync(path.join(root, 'cargo/config.toml'));
    fs.writeFileSync(tools, '{"sdk":"27","runtimeSha256":"new"}');
    assert.notEqual(resourceKey(root, { env, run }), original);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('signed resources acquire a new checkpoint without accepting an unrecorded mutation', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haulbot-signed-stage-'));
  try {
    fs.mkdirSync(path.join(root, 'resources'));
    const binary = path.join(root, 'resources', 'native.so');
    fs.writeFileSync(binary, 'unsigned');
    checkpointResources(root, 'fixed inputs');
    fs.writeFileSync(binary, 'signed');
    assert.throws(() => reusableResources(root, 'fixed inputs'), /changed after/);
    checkpointResources(root, 'fixed inputs');
    assert.equal(reusableResources(root, 'fixed inputs'), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('resource checkpoints separate test URLs and both environment switch directions', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haulbot-environment-key-'));
  try {
    fs.mkdirSync(path.join(root, 'dist'));
    fs.mkdirSync(path.join(root, 'resources'));
    fs.writeFileSync(path.join(root, 'dist/build-source.json'), JSON.stringify({ sourceCommit: 'a'.repeat(40) }));
    fs.writeFileSync(path.join(root, 'dist/build-tools.json'), '{}');
    const run = () => ({ status: 0, stdout: 'b'.repeat(40) });
    const testEnv = { HAULBOT_BUILD_ENV: 'test', HAULBOT_TEST_TMS_BASE_URL: 'https://tms.example/api', HAULBOT_TEST_DATA_BASE_URL: 'https://data.example' };
    const key = (env) => resourceKey(root, { env, run });
    const prod = key({});
    assert.equal(key({ ...testEnv, HAULBOT_BUILD_ENV: 'prod', HAULBOT_TEST_TMS_BASE_URL: 'invalid' }), prod);
    const firstTest = key(testEnv);
    assert.notEqual(firstTest, prod);
    checkpointResources(root, prod);
    assert.equal(reusableResources(root, firstTest), false);
    checkpointResources(root, firstTest);
    assert.equal(reusableResources(root, firstTest), true);
    assert.equal(reusableResources(root, prod), false);
    for (const name of ['HAULBOT_TEST_TMS_BASE_URL', 'HAULBOT_TEST_DATA_BASE_URL']) {
      assert.equal(reusableResources(root, key({ ...testEnv, [name]: 'https://changed.example' })), false);
      assert.throws(() => key({ ...testEnv, [name]: '' }), new RegExp(`${name} is required`));
    }
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'runtime/build-checkpoints/resources.json'), 'utf8'), /https?:/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
