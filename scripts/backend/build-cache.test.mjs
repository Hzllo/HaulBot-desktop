import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { prepareDependencyRuntime, treeDigest } from './build-cache.mjs';

test('dependency cache reuses verified runtime without sharing writable output files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haulbot-dependencies-'));
  try {
    const baseRuntime = path.join(root, 'base');
    const target = path.join(root, 'python');
    const requirements = path.join(root, 'requirements.txt');
    fs.mkdirSync(baseRuntime);
    fs.writeFileSync(path.join(baseRuntime, 'python'), 'interpreter');
    fs.writeFileSync(requirements, 'dependency==1');
    let installs = 0;
    const run = (policy = 'fixture') => prepareDependencyRuntime({
      baseRuntime, target, requirements, cacheDir: path.join(root, 'cache'), policy,
      install: () => { installs++; fs.mkdirSync(target); fs.writeFileSync(path.join(target, 'dependency.py'), 'current'); },
    });
    run();
    fs.writeFileSync(path.join(target, 'dependency.py'), 'signed or otherwise modified output');
    fs.rmSync(target, { recursive: true });
    run();
    assert.equal(installs, 1);
    assert.equal(fs.readFileSync(path.join(target, 'dependency.py'), 'utf8'), 'current');
    fs.rmSync(target, { recursive: true });
    fs.writeFileSync(requirements, 'dependency==2');
    run();
    assert.equal(installs, 2);
    fs.rmSync(target, { recursive: true });
    run('changed installer policy');
    assert.equal(installs, 3);
    fs.rmSync(target, { recursive: true });
    fs.writeFileSync(path.join(baseRuntime, 'python'), 'new interpreter');
    run('changed installer policy');
    assert.equal(installs, 4);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('damaged or extra cached dependencies fail before copying or invoking pip', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haulbot-dependencies-damaged-'));
  try {
    const baseRuntime = path.join(root, 'base');
    const target = path.join(root, 'python');
    const requirements = path.join(root, 'requirements.txt');
    const cacheDir = path.join(root, 'cache');
    fs.mkdirSync(baseRuntime);
    fs.writeFileSync(requirements, 'dependency==1');
    const options = { baseRuntime, target, requirements, cacheDir, policy: 'fixture', install: () => {
      fs.mkdirSync(target); fs.writeFileSync(path.join(target, 'dependency.py'), 'current');
    } };
    prepareDependencyRuntime(options);
    fs.rmSync(target, { recursive: true });
    const entry = path.join(cacheDir, fs.readdirSync(cacheDir)[0]);
    fs.writeFileSync(path.join(entry, 'python', 'unexpected.py'), 'changed');
    assert.throws(() => prepareDependencyRuntime({ ...options, install: () => assert.fail('Must not reinstall over damaged cache') }), /damaged/);
    assert.equal(fs.existsSync(target), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('tree identity covers permissions and rejects links outside the cached artifact', { skip: process.platform === 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haulbot-tree-'));
  try {
    const file = path.join(root, 'executable');
    fs.writeFileSync(file, 'binary', { mode: 0o644 });
    const before = treeDigest(root);
    fs.chmodSync(file, 0o755);
    assert.notEqual(treeDigest(root), before);
    fs.symlinkSync('/bin/sh', path.join(root, 'outside'));
    assert.throws(() => treeDigest(root), /escapes/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
