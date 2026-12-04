import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { attestMemoryRuntime, EMBEDDING_MODEL_PATH, finalizeMemoryRuntimeManifest, MEMORY_SOURCE_PATH, MEMORY_WORKER_PATH, memoryRuntimeAssets, OPENVIKING_SOURCE_COMMIT, prepareMemoryRuntime, resolveMemoryRuntimeFile, validateMemoryNative, validateMemoryRuntime } from './memory-runtime.mjs';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fixture = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot memory 中文 '));
  const inferenceRoots = ['python/lib/python3.12/site-packages/llama_cpp', 'python/lib/python3.12/site-packages/diskcache'];
  const files = [MEMORY_WORKER_PATH, EMBEDDING_MODEL_PATH, 'memory/site-packages/openviking/__init__.py', 'memory/site-packages/openviking_sdk/__init__.py', 'memory/site-packages/openviking/server/mcp_endpoint.py', 'memory/site-packages/openviking/server/haulbot_memory.py', 'memory/site-packages/openviking/session/haulbot_delivery.py', 'memory/site-packages/openviking/lib/ragfs_python.abi3.so', 'memory/site-packages/openviking/storage/vectordb/engine/engine.abi3.so', 'memory/source.json', 'memory/licenses/openviking-LICENSE', 'memory/licenses/bge-model-card.md', 'memory/licenses/bge-gguf-model-card.md', 'memory/licenses/llama-cpp-python-LICENSE', `${inferenceRoots[0]}/lib/libllama.dylib`, `${inferenceRoots[1]}/__init__.py`];
  for (const file of files) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), 'fixture');
  }
  const runtime = await attestMemoryRuntime(root, {
    platform: 'darwin-arm64', minimumMacOS: '14.0',
    source: { upstreamCommit: OPENVIKING_SOURCE_COMMIT, treeSha256: 'a'.repeat(64) },
    openviking: { version: '0.5.7', path: 'memory/site-packages/openviking/__init__.py', license: 'memory/licenses/openviking-LICENSE' },
    embedding: { path: EMBEDDING_MODEL_PATH, name: 'bge-small-zh-v1.5-f16', dimension: 512, sha256: digest(Buffer.from('fixture')) },
    inference: { version: '0.3.19', roots: inferenceRoots },
  });
  return { root, runtime };
};

test('pins platform inference wheels, default model and refuses unsupported targets', () => {
  const mac = memoryRuntimeAssets('darwin', 'arm64');
  const win = memoryRuntimeAssets('win32', 'amd64');
  assert.match(mac.inference.url, /0\.3\.19-cp312-cp312-macosx_11_0_arm64\.whl$/);
  assert.match(win.inference.url, /win_amd64\.whl$/);
  assert.equal(mac.model.sha256, 'ab9b81d9cd329c712eee379cf0068eabe6a5e2a01d0def61535eba9384085e2c');
  assert.equal(mac.model.size, 47886240);
  assert.throws(() => memoryRuntimeAssets('darwin', 'amd64'), /Unsupported memory/);
});

test('unsupported macOS is rejected before reading or executing a memory component', async () => {
  for (const version of ['13.7', 'unknown']) {
    await assert.rejects(prepareMemoryRuntime({
      backendDir: '/unused', python: '/unused/python', platform: 'darwin', arch: 'arm64',
      run: (command) => { assert.equal(command, 'sw_vers'); return { status: 0, stdout: version }; },
    }), /requires macOS 14/);
  }
});

test('source checkout contains the pinned model, both inference wheels and license cards', async () => {
  const assets = new Map([...Object.values(memoryRuntimeAssets('darwin', 'arm64')), ...Object.values(memoryRuntimeAssets('win32', 'x64'))].map((asset) => [asset.filename, asset]));
  for (const asset of assets.values()) {
    const bytes = await readFile(new URL(`../../third_party/memory/${asset.filename}`, import.meta.url));
    assert.equal(digest(bytes), asset.sha256, asset.filename);
    if (asset.size) assert.equal(bytes.length, asset.size, asset.filename);
  }
});

test('native verification checks the shared model and isolated loader and propagates a load failure', () => {
  const calls = [];
  assert.throws(() => validateMemoryNative('/backend', 'python', (command, args) => {
    calls.push({ command, args });
    return calls.length === 1 ? { status: 0, stdout: '{}' } : { status: 1, stderr: 'native load failed' };
  }), /native load failed/);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].args.includes('embedding'));
  assert.ok(calls[1].args.includes('-S'));
});

test('memory attestation survives bundle relocation and rejects mutations or unlisted modules', async () => {
  const { root, runtime } = await fixture();
  const moved = `${root} moved`;
  try {
    await rename(root, moved);
    await validateMemoryRuntime(moved, runtime);
    const native = path.join(moved, 'memory/site-packages/openviking/lib/ragfs_python.abi3.so');
    await writeFile(native, 'tampered');
    await assert.rejects(validateMemoryRuntime(moved, runtime), /digest mismatch/);
    await writeFile(native, 'fixture');
    const injected = path.join(moved, 'memory/site-packages/sitecustomize.py');
    await writeFile(injected, 'injected');
    await assert.rejects(validateMemoryRuntime(moved, runtime), /Unattested memory/);
    await rm(injected);
    runtime.files[0].path = '../outside';
    await assert.rejects(validateMemoryRuntime(moved, runtime), /Invalid memory runtime file path/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(moved, { recursive: true, force: true });
  }
});

test('signing finalization permits native bytes only and preserves the source and model', async () => {
  const { root, runtime } = await fixture();
  try {
    await writeFile(path.join(root, 'runtime-manifest.json'), JSON.stringify({ sourceCommit: 'b'.repeat(40), memory: runtime }));
    await writeFile(path.join(root, 'memory/site-packages/openviking/lib/ragfs_python.abi3.so'), 'signed native');
    await finalizeMemoryRuntimeManifest(root);
    const manifest = JSON.parse(await readFile(path.join(root, 'runtime-manifest.json'), 'utf8'));
    assert.equal(manifest.sourceCommit, 'b'.repeat(40));
    await validateMemoryRuntime(root, manifest.memory);
    await writeFile(path.join(root, MEMORY_WORKER_PATH), 'modified source');
    await assert.rejects(finalizeMemoryRuntimeManifest(root), /source\/model files changed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('memory native source and default model identity cannot be swapped', async () => {
  const { root, runtime } = await fixture();
  try {
    await assert.rejects(validateMemoryRuntime(root), /Missing memory/);
    await assert.rejects(validateMemoryRuntime(root, { ...runtime, platform: 'linux-x64' }), /source identity/);
    await assert.rejects(validateMemoryRuntime(root, { ...runtime, source: { ...runtime.source, upstreamCommit: '0'.repeat(40) } }), /source identity/);
    await assert.rejects(validateMemoryRuntime(root, { ...runtime, embedding: { ...runtime.embedding, dimension: 768 } }), /embedding identity/);
    await assert.rejects(validateMemoryRuntime(root, { ...runtime, embedding: { ...runtime.embedding, sha256: '0'.repeat(64) } }), /model checksum/);
    await assert.rejects(validateMemoryRuntime(root, { ...runtime, files: runtime.files.filter((file) => !file.path.includes('ragfs_python')) }), /Missing OpenViking native core/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('resource paths reject symlinks escaping the selected bundle', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-memory-path-'));
  try {
    await mkdir(path.join(root, 'backend'));
    await writeFile(path.join(root, 'outside'), 'outside');
    await symlink(path.join(root, 'outside'), path.join(root, 'backend', 'linked'));
    await assert.rejects(resolveMemoryRuntimeFile(path.join(root, 'backend'), '../outside'), /canonical relative path/);
    await assert.rejects(resolveMemoryRuntimeFile(path.join(root, 'backend'), 'linked'), /escapes backend/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const [platform, arch, runtimeArch, site, pathKey] of [
  ['darwin', 'arm64', 'arm64', 'python/lib/python3.12/site-packages', 'PATH'],
  ['win32', 'amd64', 'AMD64', 'python/Lib/site-packages', 'Path'],
  ['win32', 'amd64', 'AMD64', 'python/Lib/site-packages', 'PATH'],
]) {
  test(`source build prepares ${platform} isolated packages with inherited ${pathKey} without modifying the source`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-memory-prepare-'));
    const originalEnv = process.env;
    const inheritedPath = [path.join(root, 'cargo-bin'), path.join(root, 'compiler-bin')].join(path.delimiter);
    const fixtureEnv = { ...originalEnv };
    for (const key of Object.keys(fixtureEnv)) {
      if (key.toUpperCase() === 'PATH') delete fixtureEnv[key];
    }
    process.env = { ...fixtureEnv, [pathKey]: inheritedPath, TEMP: root, TMP: root, TMPDIR: root };
    try {
      await mkdir(path.join(root, site), { recursive: true });
      for (const relative of [MEMORY_WORKER_PATH, `${MEMORY_SOURCE_PATH}/pyproject.toml`, `${MEMORY_SOURCE_PATH}/setup.py`, `${MEMORY_SOURCE_PATH}/Cargo.lock`, `${MEMORY_SOURCE_PATH}/crates/ragfs-python/Cargo.toml`, `${MEMORY_SOURCE_PATH}/src/CMakeLists.txt`, `${MEMORY_SOURCE_PATH}/sdk/python/pyproject.toml`, `${MEMORY_SOURCE_PATH}/LICENSE`]) {
        await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
        await writeFile(path.join(root, relative), 'source fixture');
      }
      await writeFile(path.join(root, MEMORY_SOURCE_PATH, 'UPSTREAM.json'), JSON.stringify({ revision: OPENVIKING_SOURCE_COMMIT, version: '0.5.7' }));
      await mkdir(path.join(root, MEMORY_SOURCE_PATH, 'openviking'), { recursive: true });
      await writeFile(path.join(root, MEMORY_SOURCE_PATH, 'openviking/__init__.py'), 'current Python source');
      const bytes = Buffer.from('fixture');
      const assets = Object.fromEntries(Object.entries(memoryRuntimeAssets(platform, arch)).map(([key, asset]) => [key, { ...asset, sha256: digest(bytes), size: bytes.length }]));
      const assetsDir = path.join(root, 'assets');
      await mkdir(assetsDir);
      for (const asset of Object.values(assets)) await writeFile(path.join(assetsDir, asset.filename), bytes);
      const calls = [];
      const cacheDir = path.join(root, 'native-cache');
      let pythonSource;
      let nativeFailure = false;
      const run = (command, args, options) => {
        calls.push({ command, args, options });
        if (['cargo', 'rustc', 'gcc', 'g++', 'xcrun', 'cmake', 'maturin'].includes(command)) return { status: 0, stdout: 'build tool 1.0' };
        if (command === 'sw_vers') return { status: 0, stdout: '14.0' };
        if (args[0] === '-I') return nativeFailure && args.includes('-S')
          ? { status: 1, stderr: 'fixture native load failure' }
          : { status: 0, stdout: JSON.stringify({ version: [3, 12], arch: runtimeArch, site: path.join(root, site) }) };
        if (args[2] === 'wheel') {
          const dir = args[args.indexOf('--wheel-dir') + 1];
          const sdk = args.at(-1).endsWith(path.join('sdk', 'python'));
          if (!sdk) pythonSource = fs.readFileSync(path.join(args.at(-1), 'openviking/__init__.py'), 'utf8');
          fs.writeFileSync(path.join(dir, sdk ? 'openviking_sdk-0.1.17+haulbot.1-py3-none-any.whl' : 'openviking-0.5.7-cp310-abi3-fixture.whl'), sdk ? 'source SDK wheel' : pythonSource);
          return { status: 0, stdout: '' };
        }
        if (args.includes('--target')) {
          const target = args[args.indexOf('--target') + 1];
          const native = platform === 'win32'
            ? ['openviking/lib/ragfs_python.pyd', ...['_x86_caps', '_x86_sse3', '_x86_avx2', '_x86_avx512'].map((name) => `openviking/storage/vectordb/engine/${name}.pyd`)]
            : ['openviking/lib/ragfs_python.abi3.so', 'openviking/storage/vectordb/engine/_native.abi3.so'];
          for (const name of ['openviking/__init__.py', 'openviking_sdk/__init__.py', 'openviking/server/mcp_endpoint.py', 'openviking/server/haulbot_memory.py', 'openviking/session/haulbot_delivery.py', ...native]) {
            fs.mkdirSync(path.dirname(path.join(target, name)), { recursive: true });
            fs.writeFileSync(path.join(target, name), name === 'openviking/__init__.py' ? pythonSource : bytes);
          }
        } else {
          for (const name of ['llama_cpp/__init__.py', 'diskcache/__init__.py']) {
            fs.mkdirSync(path.dirname(path.join(root, site, name)), { recursive: true });
            fs.writeFileSync(path.join(root, site, name), bytes);
          }
        }
        return { status: 0, stdout: '' };
      };
      const prepare = () => prepareMemoryRuntime({ backendDir: root, python: 'fixture-python', platform, arch, assets, assetsDir, cacheDir, run });
      const runtime = await prepare();
      assert.equal(runtime.source.build, 'native-from-vendored-source');
      assert.equal(await readFile(path.join(root, MEMORY_SOURCE_PATH, 'setup.py'), 'utf8'), 'source fixture');
      const build = calls.find((call) => call.args[2] === 'wheel');
      const child = spawnSync(process.execPath, ['-e', `
const keys = Object.keys(process.env).filter(key => key.toUpperCase() === 'PATH').sort();
process.stdout.write(JSON.stringify({ keys, value: process.env[keys[0]] }));
`], { env: build.options.env, encoding: 'utf8' });
      assert.equal(child.status, 0, child.stderr);
      const childPath = JSON.parse(child.stdout);
      assert.deepEqual(childPath, {
        keys: [pathKey],
        value: `${path.dirname(build.command)}${path.delimiter}${inheritedPath}`,
      });
      assert.equal(build.options.env.OV_SKIP_OV_BUILD, '1');
      assert.equal(build.options.env.OV_REQUIRE_RAGFS_BUILD, '1');
      assert.equal(build.options.env.OV_SKIP_CPP_BUILD, undefined);
      assert.notEqual(build.args.at(-1), path.join(root, MEMORY_SOURCE_PATH));
      assert.notEqual(build.command, 'fixture-python');
      assert.ok(calls.some((call) => call.args[2] === 'wheel' && call.args.at(-1).endsWith(path.join('sdk', 'python'))));
      await validateMemoryRuntime(root, runtime);
      assert.equal(build.options.env.OV_PREBUILT_NATIVE_DIR, undefined);
      await writeFile(path.join(root, MEMORY_SOURCE_PATH, 'openviking/__init__.py'), 'updated Python source');
      const updated = await prepare();
      assert.equal(updated.source.nativeCacheKey, runtime.source.nativeCacheKey);
      assert.notEqual(updated.source.treeSha256, runtime.source.treeSha256);
      assert.notEqual(updated.source.wheelSha256, runtime.source.wheelSha256);
      assert.equal(await readFile(path.join(root, 'memory/site-packages/openviking/__init__.py'), 'utf8'), 'updated Python source');
      const builds = calls.filter((call) => call.args[2] === 'wheel' && !call.args.at(-1).endsWith(path.join('sdk', 'python')));
      assert.ok(builds[1].options.env.OV_PREBUILT_NATIVE_DIR.startsWith(cacheDir));
      assert.equal(calls.filter((call) => call.args.includes('embedding')).length, 2);
      await writeFile(path.join(root, MEMORY_SOURCE_PATH, 'Cargo.lock'), 'updated native dependency');
      const nativeChanged = await prepare();
      assert.notEqual(nativeChanged.source.nativeCacheKey, updated.source.nativeCacheKey);
      assert.equal(calls.filter((call) => call.args[2] === 'wheel' && !call.args.at(-1).endsWith(path.join('sdk', 'python')))[2].options.env.OV_PREBUILT_NATIVE_DIR, undefined);
      nativeFailure = true;
      await assert.rejects(prepare(), /native load failure/);
      const entries = await readdir(cacheDir);
      await writeFile(path.join(root, MEMORY_SOURCE_PATH, 'Cargo.lock'), 'native input that fails validation');
      await assert.rejects(prepare(), /native load failure/);
      assert.deepEqual(await readdir(cacheDir), entries);
      nativeFailure = false;
      await writeFile(path.join(assetsDir, assets.model.filename), 'tampered');
      await assert.rejects(prepare(), /checksum mismatch/);
      await rm(path.join(assetsDir, assets.model.filename));
      await assert.rejects(prepare(), /local resource unavailable/);
    } finally {
      process.env = originalEnv;
      await rm(root, { recursive: true, force: true });
    }
  });
}
