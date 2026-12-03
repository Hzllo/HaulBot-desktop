import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { loadMemoryNativeCache, memoryNativeCacheKey, storeMemoryNativeCache } from './memory-native-cache.mjs';

const input = () => ({
  sourceFiles: ['src/engine.cpp', 'crates/ragfs-python/src/lib.rs', 'third_party/dependency/header.h', 'Cargo.lock', 'setup.py', 'scripts/build_support/x86_profiles.py', 'openviking/session/session.py', 'sdk/python/openviking_sdk/client.py'].map((name) => ({ path: name, sha256: 'a'.repeat(64) })),
  target: 'darwin-arm64', python: { version: '3.12.12', soabi: 'cpython-312-darwin', headersSha256: 'b'.repeat(64) },
  toolchain: { rustc: 'rustc 1.93.1', cxx: 'Apple clang 17', sdk: '27.0' },
  buildConstraints: 'cmake==4.1.3\nmaturin==1.9.6', flags: { MACOSX_DEPLOYMENT_TARGET: '14.0' },
});

test('native cache keys ignore Python modules but invalidate every native build input', () => {
  const original = input();
  const key = memoryNativeCacheKey(original);
  assert.match(key, /^[0-9a-f]{64}$/);
  const pythonOnly = input();
  for (const file of pythonOnly.sourceFiles.filter((file) => file.path.endsWith('.py') && !file.path.startsWith('scripts/') && file.path !== 'setup.py')) file.sha256 = 'c'.repeat(64);
  assert.equal(memoryNativeCacheKey(pythonOnly), key);
  assert.equal(memoryNativeCacheKey({ ...original, sourceFiles: [...original.sourceFiles].reverse() }), key);
  for (const file of original.sourceFiles.slice(0, 6)) {
    const changed = input();
    changed.sourceFiles.find((candidate) => candidate.path === file.path).sha256 = 'd'.repeat(64);
    assert.notEqual(memoryNativeCacheKey(changed), key, file.path);
  }
  for (const change of [
    { target: 'win32-x64' }, { python: { ...original.python, headersSha256: 'c'.repeat(64) } },
    { toolchain: { ...original.toolchain, sdk: '28.0' } }, { buildConstraints: 'cmake==5.0' },
    { flags: { MACOSX_DEPLOYMENT_TARGET: '15.0' } },
  ]) assert.notEqual(memoryNativeCacheKey({ ...original, ...change }), key);
});

const fixture = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot native cache 中文 '));
  const sourceDir = path.join(root, 'wheel');
  const cacheDir = path.join(root, 'cache');
  for (const name of ['openviking/lib/ragfs_python.abi3.so', 'openviking/storage/vectordb/engine/_native.abi3.so', 'openviking/session/session.py']) {
    await mkdir(path.dirname(path.join(sourceDir, name)), { recursive: true });
    await writeFile(path.join(sourceDir, name), name);
  }
  return { root, sourceDir, cacheDir, key: memoryNativeCacheKey(input()), target: 'darwin-arm64' };
};

test('native cache publishes atomically, checks bytes, and stores no Python modules', async () => {
  const context = await fixture();
  try {
    assert.equal(await loadMemoryNativeCache(context), null);
    await storeMemoryNativeCache(context);
    const cached = await loadMemoryNativeCache(context);
    assert.equal(cached.files.length, 2);
    assert.ok(cached.files.every((file) => !file.path.endsWith('.py')));
    assert.equal(await readFile(path.join(cached.directory, cached.files[0].path), 'utf8'), cached.files[0].path);
    await storeMemoryNativeCache(context);
    await writeFile(path.join(cached.directory, cached.files[0].path), 'tampered');
    await assert.rejects(loadMemoryNativeCache(context), /native cache.*digest/i);
    await assert.rejects(storeMemoryNativeCache(context), /native cache.*digest/i);
  } finally {
    await rm(context.root, { recursive: true, force: true });
  }
});

test('native cache refuses missing extensions, unexpected files and unsafe manifests', async () => {
  const context = await fixture();
  try {
    const engine = path.join(context.sourceDir, 'openviking/storage/vectordb/engine/_native.abi3.so');
    await rm(engine);
    await assert.rejects(storeMemoryNativeCache(context), /native cache.*required/i);
    await writeFile(engine, 'engine');
    await storeMemoryNativeCache(context);
    const cached = await loadMemoryNativeCache(context);
    await writeFile(path.join(cached.directory, 'injected.py'), 'injected');
    await assert.rejects(loadMemoryNativeCache(context), /native cache.*unexpected/i);
    await rm(path.join(cached.directory, 'injected.py'));
    const manifestPath = path.join(context.cacheDir, context.key, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest.files[0].path = '../outside.so';
    await writeFile(manifestPath, JSON.stringify(manifest));
    await assert.rejects(loadMemoryNativeCache(context), /native cache.*path/i);
  } finally {
    await rm(context.root, { recursive: true, force: true });
  }
});

test('native cache rejects symlinked components', { skip: process.platform === 'win32' }, async () => {
  const context = await fixture();
  try {
    await storeMemoryNativeCache(context);
    const cached = await loadMemoryNativeCache(context);
    const native = path.join(cached.directory, cached.files[0].path);
    await rm(native);
    await symlink(path.join(context.sourceDir, cached.files[0].path), native);
    await assert.rejects(loadMemoryNativeCache(context), /native cache.*symlink/i);
  } finally {
    await rm(context.root, { recursive: true, force: true });
  }
});
