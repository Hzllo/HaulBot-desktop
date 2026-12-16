import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const git = (cwd, ...args) => {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};

test('remote master is fetched into vendor and frozen before either resource build', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'haulbot-build-source-')));
  try {
    const remote = path.join(root, 'remote');
    const desktop = path.join(root, 'desktop');
    await mkdir(path.join(remote, 'astrbot/core/config'), { recursive: true });
    await mkdir(desktop);
    await cp('scripts', path.join(desktop, 'scripts'), { recursive: true });
    await writeFile(path.join(remote, 'main.py'), 'print("test")\n');
    await writeFile(path.join(remote, 'pyproject.toml'), '[project]\nversion = "4.30.0"\n');
    await writeFile(path.join(remote, 'astrbot/__init__.py'), '__version__ = "4.30.0"\n');
    await writeFile(path.join(remote, 'astrbot/core/config/default.py'), 'VERSION = __version__\n');
    git(remote, 'init', '-b', 'master');
    git(remote, 'add', '.');
    git(remote, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial');
    const firstCommit = git(remote, 'rev-parse', 'HEAD');
    const output = path.join(desktop, 'dist/source.json');
    const env = { ...process.env, HAULBOT_BUILD_ENV: 'prod', ASTRBOT_SOURCE_GIT_URL: remote };
    delete env.ASTRBOT_SOURCE_DIR;
    delete env.ASTRBOT_SOURCE_GIT_REF;
    delete env.ASTRBOT_SOURCE_GIT_REF_IS_COMMIT;
    const resolve = (extra = {}) => spawnSync(process.execPath, [path.join(desktop, 'scripts/resolve-build-source.mjs'), output], { cwd: desktop, env: { ...env, ...extra }, encoding: 'utf8' });
    const first = resolve();
    assert.equal(first.status, 0, first.stderr);
    const pinned = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(pinned.sourceRef, 'master');
    assert.equal(pinned.sourceDir, path.join(desktop, 'vendor/AstrBot'));
    assert.equal(pinned.sourceCommit, firstCommit);
    assert.equal(pinned.coreVersion, '4.30.0');
    assert.equal(pinned.buildEnvironment, 'prod');
    assert.equal(git(pinned.sourceDir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');

    await writeFile(path.join(remote, 'main.py'), 'print("new master")\n');
    git(remote, 'add', '.');
    git(remote, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'advance master');
    const secondCommit = git(remote, 'rev-parse', 'HEAD');
    assert.notEqual(secondCommit, firstCommit);
    assert.equal(git(pinned.sourceDir, 'rev-parse', 'HEAD'), firstCommit);
    const second = resolve();
    assert.equal(second.status, 0, second.stderr);
    assert.equal(JSON.parse(await readFile(output, 'utf8')).sourceCommit, secondCommit);

    const exact = resolve({ ASTRBOT_SOURCE_GIT_REF: firstCommit });
    assert.equal(exact.status, 0, exact.stderr);
    assert.equal(JSON.parse(await readFile(output, 'utf8')).sourceCommit, firstCommit);
    await writeFile(path.join(pinned.sourceDir, 'main.py'), 'local edit\n');
    const dirty = resolve({ CI: 'true', ASTRBOT_SOURCE_FORCE_CHECKOUT: 'true' });
    assert.notEqual(dirty.status, 0);
    assert.match(dirty.stderr, /must be clean before fetching/);
    assert.equal(await readFile(path.join(pinned.sourceDir, 'main.py'), 'utf8'), 'local edit\n');

    const local = resolve({ ASTRBOT_SOURCE_DIR: remote });
    assert.equal(local.status, 0, local.stderr);
    const localRecord = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(localRecord.sourceCommit, secondCommit);
    assert.equal(localRecord.sourceRef, 'HEAD');
    const mismatch = resolve({ ASTRBOT_SOURCE_DIR: remote, ASTRBOT_SOURCE_GIT_REF: firstCommit });
    assert.notEqual(mismatch.status, 0);
    assert.match(mismatch.stderr, /Local Core HEAD must match/);
    assert.equal(git(remote, 'rev-parse', 'HEAD'), secondCommit);
    const testEnv = { HAULBOT_BUILD_ENV: 'test', HAULBOT_TEST_TMS_BASE_URL: 'https://tms.example/api', HAULBOT_TEST_DATA_BASE_URL: 'https://data.example' };
    const testBuild = resolve({ ...testEnv, ASTRBOT_SOURCE_DIR: remote });
    assert.equal(testBuild.status, 0, testBuild.stderr);
    const testRecord = await readFile(output, 'utf8');
    assert.equal(JSON.parse(testRecord).buildEnvironment, 'test');
    for (const value of Object.values(testEnv).slice(1)) {
      assert.ok(!`${testRecord}${testBuild.stdout}${testBuild.stderr}`.includes(value));
    }
    const invalid = resolve({ ...testEnv, HAULBOT_TEST_DATA_BASE_URL: '' });
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /HAULBOT_TEST_DATA_BASE_URL is required/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
