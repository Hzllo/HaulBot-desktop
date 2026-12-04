import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cp, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveBundledRuntimeArch } from './runtime-arch-utils.mjs';
import { requiredRuntimeRelativePath } from './runtime-manifest.mjs';
import { createPythonInstallEnv, prunePythonBytecodeArtifacts } from './runtime-layout-utils.mjs';
import { loadMemoryNativeCache, memoryNativeCacheKey, nativeEnvironmentIdentity, storeMemoryNativeCache } from './memory-native-cache.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const MEMORY_WORKER_PATH = 'app/astrbot/core/memory/worker.py';
export const MEMORY_SOURCE_PATH = 'app/third_party/openviking';
export const EMBEDDING_MODEL_PATH = 'models/bge-small-zh-v1.5-f16.gguf';
export const OPENVIKING_SOURCE_COMMIT = '585e854831b689f44afa8510bfc671617912838f';
const modelRevision = '5bf683e6a1bd454bbb60ba051088c50731d63fcb';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const nativePythonProbe = `import hashlib,json,platform,sys,sysconfig
from pathlib import Path
digest=hashlib.sha256()
for label,root in enumerate(dict.fromkeys(sysconfig.get_path(name) for name in ('include','platinclude'))):
    for header in sorted(Path(root).rglob('*.h')):
        digest.update(str(label).encode()+header.relative_to(root).as_posix().encode()+b'\\0'+header.read_bytes())
if sys.platform == 'win32':
    roots=dict.fromkeys(filter(None,(sys.base_prefix,sys.base_exec_prefix,sysconfig.get_config_var('installed_base'),sysconfig.get_config_var('base'))))
    library=next((candidate for root in roots for candidate in (Path(root)/'libs/python3.lib',Path(root)/'python3.dll') if candidate.is_file()),None)
    if library is None: raise RuntimeError('Missing Python stable-ABI library')
    digest.update(library.read_bytes())
print(json.dumps({'version':sys.version,'arch':platform.machine(),'soabi':sysconfig.get_config_var('SOABI'),'extension':sysconfig.get_config_var('EXT_SUFFIX'),'debug':sysconfig.get_config_var('Py_DEBUG'),'headersSha256':digest.hexdigest()}))`;

export const memoryRuntimeAssets = (platform, arch) => {
  const target = `${platform}-${arch === 'amd64' ? 'x64' : arch}`;
  const inferenceHashes = {
    'darwin-arm64': 'c997d898bee28999c0f885f9a8eae31c3a2e28cd98c94873cf47e92468463c2a',
    'win32-x64': '1843b30d90e35296dbd9bd0b2b753b42f0fafa6aec6d2b1c0fff352f801bc89b',
  };
  if (!inferenceHashes[target]) throw new Error(`Unsupported memory runtime target: ${target}`);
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
  if (result.error || result.status !== 0) throw new Error(`Memory runtime stage failed (${path.basename(command)} ${args.slice(0, 3).join(' ')}): ${result.error?.message || result.stderr || result.stdout || result.status}`);
  return result.stdout;
};

export const validateMemoryNative = (backendDir, python, run = spawnSync) => {
  const probe = path.join(scriptDir, 'tools/validate_memory_runtime.py');
  runChecked(run, python, ['-I', probe, backendDir, 'embedding']);
  runChecked(run, python, ['-I', '-S', probe, backendDir]);
};

export const resolveMemoryRuntimeFile = async (backendDir, relativePath) => {
  requiredRuntimeRelativePath(relativePath, 'memory.files[].path');
  const root = await realpath(backendDir);
  const file = await realpath(path.join(root, relativePath));
  const relative = path.relative(root, file);
  if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !(await lstat(file)).isFile()) throw new Error(`Memory runtime file escapes backend directory: ${relativePath}`);
  return file;
};

const collectFiles = async (backendDir, relativePath, includeDigest = true) => {
  const item = await lstat(path.join(backendDir, relativePath));
  if (item.isSymbolicLink()) throw new Error(`Memory runtime contains a symlink: ${relativePath}`);
  if (item.isDirectory()) {
    const result = [];
    for (const name of (await readdir(path.join(backendDir, relativePath))).sort()) result.push(...await collectFiles(backendDir, `${relativePath}/${name}`, includeDigest));
    return result;
  }
  if (!item.isFile()) throw new Error(`Memory runtime contains a non-file: ${relativePath}`);
  if (!includeDigest) return [{ path: relativePath }];
  return [{ path: relativePath, sha256: sha256(await readFile(await resolveMemoryRuntimeFile(backendDir, relativePath))) }];
};

const memoryRoots = (runtime) => ['memory', EMBEDDING_MODEL_PATH, MEMORY_WORKER_PATH, ...runtime.inference.roots];
export const attestMemoryRuntime = async (backendDir, runtime) => ({
  ...runtime,
  files: (await Promise.all(memoryRoots(runtime).map((root) => collectFiles(backendDir, root)))).flat().sort((a, b) => a.path.localeCompare(b.path)),
});

export const validateMemoryRuntime = async (backendDir, runtime) => {
  if (!runtime || !Array.isArray(runtime.files) || !runtime.files.length) throw new Error('Missing memory runtime attestation');
  if (!['darwin-arm64', 'win32-x64'].includes(runtime.platform) || runtime.openviking?.version !== '0.5.7' || runtime.source?.upstreamCommit !== OPENVIKING_SOURCE_COMMIT || !/^[0-9a-f]{64}$/.test(runtime.source?.treeSha256 || '')) throw new Error('Invalid memory runtime source identity');
  if (runtime.embedding?.path !== EMBEDDING_MODEL_PATH || runtime.embedding?.dimension !== 512 || runtime.embedding?.name !== 'bge-small-zh-v1.5-f16' || !/^[0-9a-f]{64}$/.test(runtime.embedding?.sha256 || '') || runtime.inference?.version !== '0.3.19') throw new Error('Invalid shared embedding identity');
  if (!Array.isArray(runtime.inference.roots) || runtime.inference.roots.length !== 2 || runtime.inference.roots.some((root) => !/^python\/(?:lib\/python3\.12|Lib)\/site-packages\/(?:llama_cpp|diskcache)$/.test(root))) throw new Error('Invalid memory inference paths');
  const paths = new Set();
  const allowedRoots = memoryRoots(runtime);
  for (const file of runtime.files) {
    if (paths.has(file.path) || !allowedRoots.some((root) => file.path === root || file.path.startsWith(`${root}/`))) throw new Error(`Invalid memory runtime file path: ${file.path}`);
    paths.add(file.path);
    const actual = await readFile(await resolveMemoryRuntimeFile(backendDir, file.path));
    if (!/^[0-9a-f]{64}$/.test(file.sha256) || sha256(actual) !== file.sha256) throw new Error(`Memory runtime digest mismatch: ${file.path}`);
  }
  for (const required of [MEMORY_WORKER_PATH, EMBEDDING_MODEL_PATH, 'memory/site-packages/openviking/__init__.py', 'memory/site-packages/openviking/server/mcp_endpoint.py', 'memory/site-packages/openviking/server/haulbot_memory.py', 'memory/site-packages/openviking/session/haulbot_delivery.py', 'memory/site-packages/openviking_sdk/__init__.py', 'memory/source.json', 'memory/licenses/openviking-LICENSE', 'memory/licenses/bge-model-card.md', 'memory/licenses/bge-gguf-model-card.md', 'memory/licenses/llama-cpp-python-LICENSE']) {
    if (!paths.has(required)) throw new Error(`Missing attested memory resource: ${required}`);
  }
  if (!runtime.files.some((file) => /memory\/site-packages\/openviking\/lib\/ragfs_python.*\.(so|pyd)$/.test(file.path)) || !runtime.files.some((file) => /memory\/site-packages\/openviking\/storage\/vectordb\/engine\/.*\.(so|pyd)$/.test(file.path))) throw new Error('Missing OpenViking native core');
  if (runtime.files.find((file) => file.path === EMBEDDING_MODEL_PATH)?.sha256 !== runtime.embedding.sha256) throw new Error('Default embedding model checksum mismatch');
  const actual = (await Promise.all(allowedRoots.map((root) => collectFiles(backendDir, root, false)))).flat();
  if (actual.length !== paths.size || actual.some((file) => !paths.has(file.path))) throw new Error('Unattested memory runtime files');
};

const isNative = (name) => /\.(so|dylib|pyd|dll)$/.test(name);
export const finalizeMemoryRuntimeManifest = async (backendDir) => {
  const manifestPath = path.join(backendDir, 'runtime-manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!manifest.memory) return;
  const previous = manifest.memory;
  const finalized = await attestMemoryRuntime(backendDir, previous);
  const old = new Map(previous.files.map((file) => [file.path, file.sha256]));
  if (finalized.files.length !== old.size || finalized.files.some((file) => !old.has(file.path) || (!isNative(file.path) && old.get(file.path) !== file.sha256))) throw new Error('Memory source/model files changed during nested signing');
  manifest.memory = finalized;
  await validateMemoryRuntime(backendDir, manifest.memory);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
};

export const prepareMemoryRuntime = async ({ backendDir, python, platform = process.platform, arch = resolveBundledRuntimeArch(), assets, assetsDir = path.resolve(scriptDir, '../../third_party/memory'), cacheDir = path.resolve(scriptDir, '../../runtime/memory-native'), run = spawnSync }) => {
  const started = Date.now();
  const target = `${platform}-${arch === 'amd64' ? 'x64' : arch}`;
  assets ??= memoryRuntimeAssets(platform, arch);
  if (platform === 'darwin') {
    const major = Number(runChecked(run, 'sw_vers', ['-productVersion']).trim().split('.')[0]);
    if (!Number.isInteger(major) || major < 14) throw new Error('OpenViking memory requires macOS 14 or newer');
  }
  const probe = JSON.parse(runChecked(run, python, ['-I', '-c', 'import json,platform,sys,sysconfig; print(json.dumps({"version":list(sys.version_info[:2]),"arch":platform.machine(),"site":sysconfig.get_path("purelib")}))']));
  if (String(probe.version) !== '3,12' || !['arm64', 'aarch64', 'AMD64', 'x86_64'].includes(probe.arch) || (platform === 'darwin' ? !['arm64', 'aarch64'].includes(probe.arch) : !['AMD64', 'x86_64'].includes(probe.arch))) throw new Error('Memory runtime requires matching CPython 3.12 target architecture');
  const toolchain = {
    cargo: runChecked(run, 'cargo', ['--version']).trim(),
    rustc: runChecked(run, process.env.RUSTC || 'rustc', ['-vV']).trim(),
    cc: runChecked(run, process.env.CC || 'gcc', ['--version']).trim(),
    cxx: runChecked(run, process.env.CXX || 'g++', ['--version']).trim(),
  };
  if (platform === 'darwin') {
    toolchain.sdk = runChecked(run, 'xcrun', ['--show-sdk-version']).trim();
    toolchain.sdkBuild = runChecked(run, 'xcrun', ['--show-sdk-build-version']).trim();
  }
  const site = path.relative(await realpath(backendDir), await realpath(probe.site)).split(path.sep).join('/');
  requiredRuntimeRelativePath(site, 'Core Python site-packages');
  const source = path.join(backendDir, MEMORY_SOURCE_PATH);
  for (const required of [MEMORY_WORKER_PATH, `${MEMORY_SOURCE_PATH}/pyproject.toml`, `${MEMORY_SOURCE_PATH}/setup.py`, `${MEMORY_SOURCE_PATH}/Cargo.lock`, `${MEMORY_SOURCE_PATH}/crates/ragfs-python/Cargo.toml`, `${MEMORY_SOURCE_PATH}/src/CMakeLists.txt`, `${MEMORY_SOURCE_PATH}/sdk/python/pyproject.toml`]) await resolveMemoryRuntimeFile(backendDir, required);
  prunePythonBytecodeArtifacts(source);
  const sourceFiles = await collectFiles(backendDir, MEMORY_SOURCE_PATH);
  const upstream = JSON.parse(await readFile(path.join(source, 'UPSTREAM.json'), 'utf8'));
  if (upstream.revision !== OPENVIKING_SOURCE_COMMIT || upstream.version !== '0.5.7') throw new Error('Vendored OpenViking source does not match the selected upstream baseline');
  const treeSha256 = sha256(Buffer.from(JSON.stringify(sourceFiles)));
  const staging = await mkdtemp(path.join(os.tmpdir(), 'haulbot-memory-build-'));
  const memoryDir = path.join(backendDir, 'memory');
  await rm(memoryDir, { recursive: true, force: true });
  await mkdir(path.join(memoryDir, 'licenses'), { recursive: true });
  await mkdir(path.join(backendDir, 'models'), { recursive: true });
  try {
    const localAssets = {};
    for (const [name, asset] of Object.entries(assets)) {
      const assetPath = path.join(assetsDir, asset.filename);
      const bytes = await readFile(assetPath).catch((error) => {
        throw new Error(`Memory local resource unavailable: ${assetPath}`, { cause: error });
      });
      if (sha256(bytes) !== asset.sha256 || (asset.size && bytes.length !== asset.size)) throw new Error(`Memory resource checksum mismatch: ${name}`);
      const destination = name === 'model' ? path.join(backendDir, EMBEDDING_MODEL_PATH) : ['modelCard', 'ggufCard', 'inferenceLicense'].includes(name) ? path.join(memoryDir, 'licenses', asset.filename) : path.join(staging, asset.filename);
      await writeFile(destination, bytes);
      localAssets[name] = destination;
    }
    await copyFile(path.join(source, 'LICENSE'), path.join(memoryDir, 'licenses/openviking-LICENSE'));
    await copyFile(path.join(scriptDir, `memory-requirements-${target}.txt`), path.join(memoryDir, 'requirements.txt'));
    const env = {
      ...createPythonInstallEnv(),
      OPENVIKING_VERSION: '0.5.7',
      SETUPTOOLS_SCM_PRETEND_VERSION_FOR_OPENVIKING: '0.5.7',
      SETUPTOOLS_SCM_PRETEND_VERSION_FOR_OPENVIKING_SDK: '0.1.17+haulbot.1',
      OV_SKIP_OV_BUILD: '1',
      OV_SKIP_STUDIO_BUILD: '1',
      OV_REQUIRE_RAGFS_BUILD: '1',
      MACOSX_DEPLOYMENT_TARGET: '14.0',
      CARGO_BUILD_JOBS: '2',
      CMAKE_BUILD_PARALLEL_LEVEL: '2',
      // Rust's stripped proc-macro dylibs fail macOS 27 LINKEDIT alignment checks.
      CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP: 'none',
      CARGO_PROFILE_RELEASE_STRIP: 'none',
    };
    for (const key of ['OV_SKIP_RAGFS_BUILD', 'OV_SKIP_CPP_BUILD', 'OV_PREBUILT_BIN_DIR', 'OV_PREBUILT_NATIVE_DIR', 'CARGO_BUILD_TARGET', 'PYTHONPATH', 'PYTHONHOME']) delete env[key];
    const buildSource = path.join(staging, 'source');
    await cp(source, buildSource, { recursive: true, dereference: false });
    const wheels = path.join(staging, 'wheels');
    await mkdir(wheels);
    const buildEnv = path.join(staging, 'build-env');
    const buildPython = path.join(buildEnv, platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const pathKey = platform === 'win32'
      ? Object.keys(env).find((key) => key.toUpperCase() === 'PATH') || 'PATH'
      : 'PATH';
    env[pathKey] = `${path.dirname(buildPython)}${path.delimiter}${env[pathKey] || ''}`;
    runChecked(run, python, ['-m', 'venv', '--without-pip', buildEnv], { cwd: staging });
    runChecked(run, python, ['-m', 'pip', '--python', buildPython, 'install', '--no-compile', '-r', path.join(scriptDir, 'memory-build-constraints.txt')], { cwd: staging });
    toolchain.cmake = runChecked(run, 'cmake', ['--version'], { env }).trim();
    toolchain.maturin = runChecked(run, 'maturin', ['--version'], { env }).trim();
    const nativeKey = memoryNativeCacheKey({
      sourceFiles: sourceFiles.map((file) => ({ ...file, path: file.path.slice(MEMORY_SOURCE_PATH.length + 1) })),
      target,
      python: JSON.parse(runChecked(run, buildPython, ['-I', '-c', nativePythonProbe], { env })),
      toolchain,
      ...nativeEnvironmentIdentity(env),
      buildConstraints: await readFile(path.join(scriptDir, 'memory-build-constraints.txt'), 'utf8'),
      scripts: await Promise.all(['memory-runtime.mjs', 'memory-native-cache.mjs'].map(async (name) => ({ path: name, sha256: sha256(await readFile(path.join(scriptDir, name))) }))),
    });
    const cache = { cacheDir, key: nativeKey, target };
    const cached = await loadMemoryNativeCache(cache);
    if (cached) env.OV_PREBUILT_NATIVE_DIR = cached.directory;
    console.log(`[memory-runtime] native cache ${cached ? 'hit' : 'miss'} ${nativeKey}`);
    const compileStarted = Date.now();
    console.log(`[memory-runtime] building ${target} OpenViking Core/SDK from vendored source`);
    runChecked(run, buildPython, ['-m', 'pip', 'wheel', '--no-deps', '--no-build-isolation', '--wheel-dir', wheels, buildSource], { cwd: staging, env, timeout: 1_800_000 });
    runChecked(run, buildPython, ['-m', 'pip', 'wheel', '--no-deps', '--no-build-isolation', '--wheel-dir', wheels, path.join(buildSource, 'sdk/python')], { cwd: staging, env });
    console.log(`[memory-runtime] source wheels built in ${Date.now() - compileStarted}ms`);
    const wheelNames = (await readdir(wheels)).filter((name) => /^openviking-0\.5\.7-.*\.whl$/.test(name));
    if (wheelNames.length !== 1) throw new Error('OpenViking source build did not produce exactly one 0.5.7 wheel');
    const wheelPath = path.join(wheels, wheelNames[0]);
    const wheelSha256 = sha256(await readFile(wheelPath));
    const sdkWheels = (await readdir(wheels)).filter((name) => /^openviking_sdk-0\.1\.17\+haulbot\.1-.*\.whl$/.test(name));
    if (sdkWheels.length !== 1) throw new Error('OpenViking SDK source build did not produce exactly one wheel');
    const sdkWheel = path.join(wheels, sdkWheels[0]);
    const targetSite = path.join(memoryDir, 'site-packages');
    runChecked(run, python, ['-m', 'pip', 'install', '--no-compile', '--no-deps', '--only-binary=:all:', '--target', targetSite, '-r', path.join(memoryDir, 'requirements.txt'), wheelPath, sdkWheel], { cwd: staging, timeout: 900_000 });
    runChecked(run, python, ['-m', 'pip', 'install', '--no-compile', '--no-deps', '--force-reinstall', localAssets.inference, localAssets.diskcache], { cwd: staging });
    validateMemoryNative(backendDir, python, run);
    if (!cached) await storeMemoryNativeCache({ ...cache, sourceDir: targetSite });
    prunePythonBytecodeArtifacts(targetSite);
    const sourceRecord = { url: 'https://github.com/volcengine/OpenViking', upstreamCommit: OPENVIKING_SOURCE_COMMIT, path: MEMORY_SOURCE_PATH, treeSha256, wheelSha256, sdkVersion: '0.1.17+haulbot.1', sdkWheelSha256: sha256(await readFile(sdkWheel)), nativeCacheKey: nativeKey, build: 'native-from-vendored-source', license: 'AGPL-3.0' };
    await writeFile(path.join(memoryDir, 'source.json'), `${JSON.stringify(sourceRecord, null, 2)}\n`);
    await writeFile(path.join(memoryDir, 'NOTICE.md'), [
      '# HaulBot bundled memory components',
      `OpenViking Core and Python SDK are built from the HaulBot source copy based on ${OPENVIKING_SOURCE_COMMIT}.`,
      'Original copyright and AGPL-3.0 license are retained in the included source and licenses/openviking-LICENSE.',
      'HaulBot changes provide managed memory integration; source.json records the exact modified source and built wheel digests.',
      `BGE-small-zh-v1.5 GGUF is from CompendiumLabs revision ${modelRevision}; original BAAI and conversion model cards retain attribution and MIT license declarations.`,
      'llama-cpp-python 0.3.19 uses the pinned official CPU wheel; its MIT license is in licenses/llama-cpp-python-LICENSE.',
      'Other Python distributions retain their notices under site-packages/*.dist-info.',
      '',
    ].join('\n'));
    const runtime = await attestMemoryRuntime(backendDir, {
      platform: target, minimumMacOS: '14.0', source: sourceRecord,
      openviking: { version: '0.5.7', path: 'memory/site-packages/openviking/__init__.py', license: 'memory/licenses/openviking-LICENSE' },
      embedding: { name: 'bge-small-zh-v1.5-f16', dimension: 512, path: EMBEDDING_MODEL_PATH, revision: modelRevision, sha256: assets.model.sha256, size: assets.model.size, license: 'MIT', modelCard: 'memory/licenses/bge-model-card.md', conversionModelCard: 'memory/licenses/bge-gguf-model-card.md', downloadUrl: assets.model.url },
      inference: { version: '0.3.19', roots: [`${site}/llama_cpp`, `${site}/diskcache`], archiveSha256: assets.inference.sha256, downloadUrl: assets.inference.url, license: 'memory/licenses/llama-cpp-python-LICENSE' },
    });
    await validateMemoryRuntime(backendDir, runtime);
    console.log(`[memory-runtime] prepared ${target} from vendored source in ${Date.now() - started}ms`);
    return runtime;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
};
