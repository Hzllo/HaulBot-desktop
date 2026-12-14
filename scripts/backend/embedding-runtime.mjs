import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveBundledRuntimeArch } from './runtime-arch-utils.mjs';
import { requiredRuntimeRelativePath } from './runtime-manifest.mjs';
import { createPythonInstallEnv } from './runtime-layout-utils.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const EMBEDDING_ROOT = 'models';
export const EMBEDDING_MODEL_PATH = 'models/bge-small-zh-v1.5-f16.gguf';
const LICENSE_DIR = 'models/licenses';
const modelRevision = '5bf683e6a1bd454bbb60ba051088c50731d63fcb';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export const embeddingRuntimeAssets = (platform, arch) => {
  const target = `${platform}-${arch === 'amd64' ? 'x64' : arch}`;
  const inferenceHashes = {
    'darwin-arm64': 'c997d898bee28999c0f885f9a8eae31c3a2e28cd98c94873cf47e92468463c2a',
    'win32-x64': '1843b30d90e35296dbd9bd0b2b753b42f0fafa6aec6d2b1c0fff352f801bc89b',
  };
  if (!inferenceHashes[target]) throw new Error(`Unsupported embedding runtime target: ${target}`);
  const inferenceWheel = `llama_cpp_python-0.3.19-cp312-cp312-${platform === 'darwin' ? 'macosx_11_0_arm64' : 'win_amd64'}.whl`;
  return {
    inference: { filename: inferenceWheel, url: `https://github.com/abetlen/llama-cpp-python/releases/download/v0.3.19/${inferenceWheel}`, sha256: inferenceHashes[target] },
    diskcache: { filename: 'diskcache-5.6.3-py3-none-any.whl', url: 'https://files.pythonhosted.org/packages/3f/27/4570e78fc0bf5ea0ca45eb1de3818a23787af9b390c0b0a0033a1b8236f9/diskcache-5.6.3-py3-none-any.whl', sha256: '5e31b2d5fbad117cc363ebaf6b689474db18a1f6438bc82358b024abd4c2ca19' },
    model: { filename: 'bge-small-zh-v1.5-f16.gguf', url: `https://huggingface.co/CompendiumLabs/bge-small-zh-v1.5-gguf/resolve/${modelRevision}/bge-small-zh-v1.5-f16.gguf`, sha256: 'ab9b81d9cd329c712eee379cf0068eabe6a5e2a01d0def61535eba9384085e2c', size: 47886240 },
    modelCard: { filename: 'bge-model-card.md', url: 'https://huggingface.co/BAAI/bge-small-zh-v1.5/raw/7999e1d3359715c523056ef9478215996d62a620/README.md', sha256: 'c48a4eeea77f6b1d38b48ec1c5b8d4f86d5550cc43fa345a0db1b2ca1d082369' },
    ggufCard: { filename: 'bge-gguf-model-card.md', url: `https://huggingface.co/CompendiumLabs/bge-small-zh-v1.5-gguf/raw/${modelRevision}/README.md`, sha256: 'a29d94d67d5e0b2f568003b90899025fae0900dbcbb169434bd0233a8ce5703d' },
    inferenceLicense: { filename: 'llama-cpp-python-LICENSE', url: 'https://raw.githubusercontent.com/abetlen/llama-cpp-python/v0.3.19/LICENSE.md', sha256: 'c479fb11a66a85fed2004a17dd1b3e44a1858c564b167aecb20ff66cb422ed75' },
  };
};

const runChecked = (run, command, args, options = {}) => {
  const result = run(command, args, { encoding: 'utf8', windowsHide: true, timeout: 180_000, env: createPythonInstallEnv(), ...options });
  if (result.error || result.status !== 0) throw new Error(`Embedding runtime stage failed (${path.basename(command)} ${args.slice(0, 3).join(' ')}): ${result.error?.message || result.stderr || result.stdout || result.status}`);
  return result.stdout;
};

export const validateEmbeddingNative = (backendDir, python, run = spawnSync) => {
  runChecked(run, python, ['-I', path.join(scriptDir, 'tools/validate_embedding_runtime.py'), backendDir]);
};

export const resolveEmbeddingRuntimeFile = async (backendDir, relativePath) => {
  requiredRuntimeRelativePath(relativePath, 'embedding.files[].path');
  const root = await realpath(backendDir);
  const file = await realpath(path.join(root, relativePath));
  const relative = path.relative(root, file);
  if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !(await lstat(file)).isFile()) throw new Error(`Embedding runtime file escapes backend directory: ${relativePath}`);
  return file;
};

const collectFiles = async (backendDir, relativePath, includeDigest = true) => {
  const item = await lstat(path.join(backendDir, relativePath));
  if (item.isSymbolicLink()) throw new Error(`Embedding runtime contains a symlink: ${relativePath}`);
  if (item.isDirectory()) {
    const result = [];
    for (const name of (await readdir(path.join(backendDir, relativePath))).sort()) result.push(...await collectFiles(backendDir, `${relativePath}/${name}`, includeDigest));
    return result;
  }
  if (!item.isFile()) throw new Error(`Embedding runtime contains a non-file: ${relativePath}`);
  if (!includeDigest) return [{ path: relativePath }];
  return [{ path: relativePath, sha256: sha256(await readFile(await resolveEmbeddingRuntimeFile(backendDir, relativePath))) }];
};

const embeddingRoots = (runtime) => [EMBEDDING_ROOT, ...runtime.inference.roots];
export const attestEmbeddingRuntime = async (backendDir, runtime) => ({
  ...runtime,
  files: (await Promise.all(embeddingRoots(runtime).map((root) => collectFiles(backendDir, root)))).flat().sort((a, b) => a.path.localeCompare(b.path)),
});

export const validateEmbeddingRuntime = async (backendDir, runtime) => {
  if (!runtime || !Array.isArray(runtime.files) || !runtime.files.length) throw new Error('Missing embedding runtime attestation');
  if (!['darwin-arm64', 'win32-x64'].includes(runtime.platform) || runtime.model?.path !== EMBEDDING_MODEL_PATH || runtime.model?.dimension !== 512 || runtime.model?.name !== 'bge-small-zh-v1.5-f16' || !/^[0-9a-f]{64}$/.test(runtime.model?.sha256 || '') || runtime.inference?.version !== '0.3.19') throw new Error('Invalid embedding runtime identity');
  if (!Array.isArray(runtime.inference.roots) || runtime.inference.roots.length !== 2 || runtime.inference.roots.some((root) => !/^python\/(?:lib\/python3\.12|Lib)\/site-packages\/(?:llama_cpp|diskcache)$/.test(root))) throw new Error('Invalid embedding inference paths');
  const paths = new Set();
  const allowedRoots = embeddingRoots(runtime);
  for (const file of runtime.files) {
    if (paths.has(file.path) || !allowedRoots.some((root) => file.path === root || file.path.startsWith(`${root}/`))) throw new Error(`Invalid embedding runtime file path: ${file.path}`);
    paths.add(file.path);
    const actual = await readFile(await resolveEmbeddingRuntimeFile(backendDir, file.path));
    if (!/^[0-9a-f]{64}$/.test(file.sha256) || sha256(actual) !== file.sha256) throw new Error(`Embedding runtime digest mismatch: ${file.path}`);
  }
  for (const required of [EMBEDDING_MODEL_PATH, `${LICENSE_DIR}/bge-model-card.md`, `${LICENSE_DIR}/bge-gguf-model-card.md`, `${LICENSE_DIR}/llama-cpp-python-LICENSE`]) {
    if (!paths.has(required)) throw new Error(`Missing attested embedding resource: ${required}`);
  }
  if (runtime.files.find((file) => file.path === EMBEDDING_MODEL_PATH)?.sha256 !== runtime.model.sha256) throw new Error('Default embedding model checksum mismatch');
  const actual = (await Promise.all(allowedRoots.map((root) => collectFiles(backendDir, root, false)))).flat();
  if (actual.length !== paths.size || actual.some((file) => !paths.has(file.path))) throw new Error('Unattested embedding runtime files');
};

const isNative = (name) => /\.(so|dylib|pyd|dll)$/.test(name);
export const finalizeEmbeddingRuntimeManifest = async (backendDir) => {
  const manifestPath = path.join(backendDir, 'runtime-manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!manifest.embedding) return;
  const previous = manifest.embedding;
  const finalized = await attestEmbeddingRuntime(backendDir, previous);
  const old = new Map(previous.files.map((file) => [file.path, file.sha256]));
  if (finalized.files.length !== old.size || finalized.files.some((file) => !old.has(file.path) || (!isNative(file.path) && old.get(file.path) !== file.sha256))) throw new Error('Embedding model or Python files changed during nested signing');
  manifest.embedding = finalized;
  await validateEmbeddingRuntime(backendDir, manifest.embedding);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
};

export const prepareEmbeddingRuntime = async ({ backendDir, python, platform = process.platform, arch = resolveBundledRuntimeArch(), assets, assetsDir = path.resolve(scriptDir, '../../third_party/embedding'), run = spawnSync }) => {
  const target = `${platform}-${arch === 'amd64' ? 'x64' : arch}`;
  assets ??= embeddingRuntimeAssets(platform, arch);
  const probe = JSON.parse(runChecked(run, python, ['-I', '-c', 'import json,platform,sys,sysconfig; print(json.dumps({"version":list(sys.version_info[:2]),"arch":platform.machine(),"site":sysconfig.get_path("purelib")}))']));
  if (String(probe.version) !== '3,12' || (platform === 'darwin' ? !['arm64', 'aarch64'].includes(probe.arch) : !['AMD64', 'x86_64'].includes(probe.arch))) throw new Error('Embedding runtime requires matching CPython 3.12 target architecture');
  const site = path.relative(await realpath(backendDir), await realpath(probe.site)).split(path.sep).join('/');
  requiredRuntimeRelativePath(site, 'Core Python site-packages');
  const modelsDir = path.join(backendDir, EMBEDDING_ROOT);
  await rm(modelsDir, { recursive: true, force: true });
  await mkdir(path.join(backendDir, LICENSE_DIR), { recursive: true });
  const staging = await mkdtemp(path.join(os.tmpdir(), 'haulbot-embedding-build-'));
  try {
    const wheels = {};
    for (const [name, asset] of Object.entries(assets)) {
      const assetPath = path.join(assetsDir, asset.filename);
      const bytes = await readFile(assetPath).catch((error) => {
        throw new Error(`Embedding local resource unavailable: ${assetPath}`, { cause: error });
      });
      if (sha256(bytes) !== asset.sha256 || (asset.size && bytes.length !== asset.size)) throw new Error(`Embedding resource checksum mismatch: ${name}`);
      const destination = name === 'model' ? path.join(backendDir, EMBEDDING_MODEL_PATH) : ['modelCard', 'ggufCard', 'inferenceLicense'].includes(name) ? path.join(backendDir, LICENSE_DIR, asset.filename) : path.join(staging, asset.filename);
      await writeFile(destination, bytes);
      wheels[name] = destination;
    }
    runChecked(run, python, ['-m', 'pip', 'install', '--no-compile', '--no-deps', '--force-reinstall', wheels.inference, wheels.diskcache], { cwd: staging });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  validateEmbeddingNative(backendDir, python, run);
  await writeFile(path.join(modelsDir, 'NOTICE.md'), [
    '# HaulBot bundled local embedding',
    `BGE-small-zh-v1.5 GGUF is from CompendiumLabs revision ${modelRevision}; original BAAI and conversion model cards retain attribution and MIT license declarations.`,
    'llama-cpp-python 0.3.19 uses the pinned official CPU wheel; its MIT license is in licenses/llama-cpp-python-LICENSE.',
    '',
  ].join('\n'));
  const runtime = await attestEmbeddingRuntime(backendDir, {
    platform: target,
    model: { name: 'bge-small-zh-v1.5-f16', dimension: 512, path: EMBEDDING_MODEL_PATH, revision: modelRevision, sha256: assets.model.sha256, size: assets.model.size, license: 'MIT', modelCard: `${LICENSE_DIR}/bge-model-card.md`, conversionModelCard: `${LICENSE_DIR}/bge-gguf-model-card.md`, downloadUrl: assets.model.url },
    inference: { version: '0.3.19', roots: [`${site}/llama_cpp`, `${site}/diskcache`], archiveSha256: assets.inference.sha256, downloadUrl: assets.inference.url, license: `${LICENSE_DIR}/llama-cpp-python-LICENSE` },
  });
  await validateEmbeddingRuntime(backendDir, runtime);
  console.log(`[embedding-runtime] prepared ${target}`);
  return runtime;
};
