import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { attestEmbeddingRuntime, EMBEDDING_MODEL_PATH, embeddingRuntimeAssets, finalizeEmbeddingRuntimeManifest, prepareEmbeddingRuntime, resolveEmbeddingRuntimeFile, validateEmbeddingNative, validateEmbeddingRuntime } from './embedding-runtime.mjs';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const inferenceRoots = ['python/lib/python3.12/site-packages/llama_cpp', 'python/lib/python3.12/site-packages/diskcache'];
const fixture = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot embedding 中文 '));
  const files = [EMBEDDING_MODEL_PATH, 'models/licenses/bge-model-card.md', 'models/licenses/bge-gguf-model-card.md', 'models/licenses/llama-cpp-python-LICENSE', `${inferenceRoots[0]}/__init__.py`, `${inferenceRoots[0]}/lib/libllama.dylib`, `${inferenceRoots[1]}/__init__.py`];
  for (const file of files) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), 'fixture');
  }
  const runtime = await attestEmbeddingRuntime(root, {
    platform: 'darwin-arm64',
    model: { path: EMBEDDING_MODEL_PATH, name: 'bge-small-zh-v1.5-f16', dimension: 512, sha256: digest(Buffer.from('fixture')) },
    inference: { version: '0.3.19', roots: inferenceRoots },
  });
  return { root, runtime };
};

test('pins platform inference wheels, default model and refuses unsupported targets', () => {
  const mac = embeddingRuntimeAssets('darwin', 'arm64');
  const win = embeddingRuntimeAssets('win32', 'amd64');
  assert.match(mac.inference.url, /0\.3\.19-cp312-cp312-macosx_11_0_arm64\.whl$/);
  assert.match(win.inference.url, /win_amd64\.whl$/);
  assert.equal(mac.model.sha256, 'ab9b81d9cd329c712eee379cf0068eabe6a5e2a01d0def61535eba9384085e2c');
  assert.equal(mac.model.size, 47886240);
  assert.throws(() => embeddingRuntimeAssets('darwin', 'amd64'), /Unsupported embedding/);
});

test('source checkout contains the pinned model, both inference wheels and license cards', async () => {
  const assets = new Map([...Object.values(embeddingRuntimeAssets('darwin', 'arm64')), ...Object.values(embeddingRuntimeAssets('win32', 'x64'))].map((asset) => [asset.filename, asset]));
  for (const asset of assets.values()) {
    const bytes = await readFile(new URL(`../../third_party/embedding/${asset.filename}`, import.meta.url));
    assert.equal(digest(bytes), asset.sha256, asset.filename);
    if (asset.size) assert.equal(bytes.length, asset.size, asset.filename);
  }
});

test('native verification loads the model with the Core interpreter and propagates a load failure', () => {
  const calls = [];
  assert.throws(() => validateEmbeddingNative('/backend', 'python', (command, args) => {
    calls.push(args);
    return { status: 1, stderr: 'native load failed' };
  }), /native load failed/);
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].includes('-S'));
});

test('embedding attestation survives bundle relocation and rejects mutations or unlisted modules', async () => {
  const { root, runtime } = await fixture();
  const moved = `${root} moved`;
  try {
    await rename(root, moved);
    await validateEmbeddingRuntime(moved, runtime);
    const native = path.join(moved, inferenceRoots[0], 'lib/libllama.dylib');
    await writeFile(native, 'tampered');
    await assert.rejects(validateEmbeddingRuntime(moved, runtime), /digest mismatch/);
    await writeFile(native, 'fixture');
    const injected = path.join(moved, inferenceRoots[0], 'sitecustomize.py');
    await writeFile(injected, 'injected');
    await assert.rejects(validateEmbeddingRuntime(moved, runtime), /Unattested embedding/);
    await rm(injected);
    runtime.files[0].path = '../outside';
    await assert.rejects(validateEmbeddingRuntime(moved, runtime), /Invalid embedding runtime file path/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(moved, { recursive: true, force: true });
  }
});

test('signing finalization permits native bytes only and preserves the model', async () => {
  const { root, runtime } = await fixture();
  try {
    await writeFile(path.join(root, 'runtime-manifest.json'), JSON.stringify({ sourceCommit: 'b'.repeat(40), embedding: runtime }));
    await writeFile(path.join(root, inferenceRoots[0], 'lib/libllama.dylib'), 'signed native');
    await finalizeEmbeddingRuntimeManifest(root);
    const manifest = JSON.parse(await readFile(path.join(root, 'runtime-manifest.json'), 'utf8'));
    assert.equal(manifest.sourceCommit, 'b'.repeat(40));
    await validateEmbeddingRuntime(root, manifest.embedding);
    await writeFile(path.join(root, EMBEDDING_MODEL_PATH), 'modified model');
    await assert.rejects(finalizeEmbeddingRuntimeManifest(root), /changed during nested signing/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('embedding model and inference identity cannot be swapped', async () => {
  const { root, runtime } = await fixture();
  try {
    await assert.rejects(validateEmbeddingRuntime(root), /Missing embedding/);
    await assert.rejects(validateEmbeddingRuntime(root, { ...runtime, platform: 'linux-x64' }), /runtime identity/);
    await assert.rejects(validateEmbeddingRuntime(root, { ...runtime, model: { ...runtime.model, dimension: 768 } }), /runtime identity/);
    await assert.rejects(validateEmbeddingRuntime(root, { ...runtime, model: { ...runtime.model, sha256: '0'.repeat(64) } }), /model checksum/);
    await assert.rejects(validateEmbeddingRuntime(root, { ...runtime, inference: { ...runtime.inference, roots: ['memory/site-packages/openviking', inferenceRoots[1]] } }), /inference paths/);
    await assert.rejects(validateEmbeddingRuntime(root, { ...runtime, files: runtime.files.filter((file) => !file.path.endsWith('llama-cpp-python-LICENSE')) }), /Missing attested embedding resource/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('resource paths reject symlinks escaping the selected bundle', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-embedding-path-'));
  try {
    await mkdir(path.join(root, 'backend'));
    await writeFile(path.join(root, 'outside'), 'outside');
    await symlink(path.join(root, 'outside'), path.join(root, 'backend', 'linked'));
    await assert.rejects(resolveEmbeddingRuntimeFile(path.join(root, 'backend'), '../outside'), /canonical relative path/);
    await assert.rejects(resolveEmbeddingRuntimeFile(path.join(root, 'backend'), 'linked'), /escapes backend/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const [platform, arch, runtimeArch, site] of [
  ['darwin', 'arm64', 'arm64', 'python/lib/python3.12/site-packages'],
  ['win32', 'amd64', 'AMD64', 'python/Lib/site-packages'],
]) {
  test(`prepares the ${platform} local embedding into the Core interpreter without building a memory runtime`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-embedding-prepare-'));
    try {
      await mkdir(path.join(root, site), { recursive: true });
      await mkdir(path.join(root, 'models'), { recursive: true });
      await writeFile(path.join(root, 'models/stale.bin'), 'stale');
      const bytes = Buffer.from('fixture');
      const assets = Object.fromEntries(Object.entries(embeddingRuntimeAssets(platform, arch)).map(([key, asset]) => [key, { ...asset, sha256: digest(bytes), size: bytes.length }]));
      const assetsDir = path.join(root, 'assets');
      await mkdir(assetsDir);
      for (const asset of Object.values(assets)) await writeFile(path.join(assetsDir, asset.filename), bytes);
      const calls = [];
      const run = (command, args) => {
        calls.push({ command, args });
        if (args[0] === '-I' && args[1] === '-c') return { status: 0, stdout: JSON.stringify({ version: [3, 12], arch: runtimeArch, site: path.join(root, site) }) };
        if (args.includes('install')) {
          for (const name of ['llama_cpp/__init__.py', 'diskcache/__init__.py']) {
            fs.mkdirSync(path.dirname(path.join(root, site, name)), { recursive: true });
            fs.writeFileSync(path.join(root, site, name), bytes);
          }
        }
        return { status: 0, stdout: '{}' };
      };
      const prepare = () => prepareEmbeddingRuntime({ backendDir: root, python: 'fixture-python', platform, arch, assets, assetsDir, run });
      const runtime = await prepare();
      await validateEmbeddingRuntime(root, runtime);
      assert.deepEqual(runtime.inference.roots, [`${site}/llama_cpp`, `${site}/diskcache`]);
      assert.equal(runtime.platform, platform === 'darwin' ? 'darwin-arm64' : 'win32-x64');
      assert.ok(!fs.existsSync(path.join(root, 'models/stale.bin')));
      assert.ok(!fs.existsSync(path.join(root, 'memory')));
      assert.ok(calls.every((call) => call.command === 'fixture-python'));
      assert.ok(calls.some((call) => call.args[1]?.endsWith('validate_embedding_runtime.py') && call.args[2] === root));
      await writeFile(path.join(assetsDir, assets.model.filename), 'tampered');
      await assert.rejects(prepare(), /checksum mismatch/);
      await rm(path.join(assetsDir, assets.model.filename));
      await assert.rejects(prepare(), /local resource unavailable/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
