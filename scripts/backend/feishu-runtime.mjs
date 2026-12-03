import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveBundledRuntimeArch } from './runtime-arch-utils.mjs';
import { requiredRuntimeRelativePath } from './runtime-manifest.mjs';

export const FEISHU_PLUGIN_PATH = 'app/astrbot/builtin_stars/haulbot_feishu_employee';
const nodeVersion = '24.13.0';
const cliVersion = '1.0.100';
const nodeBase = `https://nodejs.org/dist/v${nodeVersion}`;
const cliBase = `https://github.com/larksuite/cli/releases/download/v${cliVersion}`;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export const feishuRuntimeAssets = (platform, arch) => {
  const target = `${platform}-${arch === 'amd64' ? 'x64' : arch}`;
  const checksums = {
    'darwin-arm64': ['d595961e563fcae057d4a0fb992f175a54d97fcc4a14dc2d474d92ddeea3b9f8', 'd068a27f608335016a8a7fb1b3cd1fccfb96bda92075a027e2bf1c4c23134e30'],
    'win32-x64': ['ca2742695be8de44027d71b3f53a4bdb36009b95575fe1ae6f7f0b5ce091cb88', '93118ca1992b4e5f1a40c14301f6fbde703d5e9160a9113099e409b4bd1c1d8d'],
  };
  if (!checksums[target]) throw new Error(`Unsupported Feishu runtime target: ${target}`);
  const windows = platform === 'win32';
  const nodeFolder = `node-v${nodeVersion}-${windows ? 'win-x64' : 'darwin-arm64'}`;
  return {
    node: {
      version: nodeVersion,
      url: `${nodeBase}/${nodeFolder}.${windows ? 'zip' : 'tar.gz'}`,
      checksumUrl: `${nodeBase}/SHASUMS256.txt`,
      sha256: checksums[target][0],
      binary: `${nodeFolder}/${windows ? 'node.exe' : 'bin/node'}`,
      license: `${nodeFolder}/LICENSE`,
      sourceUrl: `https://github.com/nodejs/node/tree/v${nodeVersion}`,
    },
    cli: {
      version: cliVersion,
      url: `${cliBase}/lark-cli-${cliVersion}-${windows ? 'windows-amd64.zip' : 'darwin-arm64.tar.gz'}`,
      checksumUrl: `${cliBase}/checksums.txt`,
      sha256: checksums[target][1],
      binary: `lark-cli${windows ? '.exe' : ''}`,
      license: 'LICENSE',
      sourceUrl: 'https://github.com/larksuite/cli/tree/ac22a60a23d66c37d43a7ec6d9e99b99a4320356',
    },
  };
};

const downloadAsset = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Runtime download failed: ${response.status} ${url}`);
  return Buffer.from(await response.arrayBuffer());
};

export const resolveFeishuRuntimeFile = async (backendDir, relativePath) => {
  requiredRuntimeRelativePath(relativePath, 'feishuEmployee.files[].path');
  const root = await realpath(backendDir);
  const file = await realpath(path.join(root, relativePath));
  const relative = path.relative(root, file);
  if (relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative) || !(await lstat(file)).isFile()) {
    throw new Error(`Feishu runtime file escapes backend directory: ${relativePath}`);
  }
  return file;
};

const collectFilePaths = async (backendDir, directory) => {
  if ((await lstat(path.join(backendDir, directory))).isSymbolicLink()) throw new Error(`Feishu runtime contains a symlink: ${directory}`);
  const files = [];
  for (const entry of await readdir(path.join(backendDir, directory), { withFileTypes: true })) {
    const relative = `${directory}/${entry.name}`;
    if (entry.isSymbolicLink()) throw new Error(`Feishu runtime contains a symlink: ${relative}`);
    if (entry.isDirectory()) files.push(...await collectFilePaths(backendDir, relative));
    else if (entry.isFile()) files.push(relative);
    else throw new Error(`Feishu runtime contains a non-file: ${relative}`);
  }
  return files;
};

const runtimeFilePaths = async (backendDir) => (await Promise.all(['worker', 'runtime'].map((directory) =>
  collectFilePaths(backendDir, `${FEISHU_PLUGIN_PATH}/${directory}`)))).flat().sort((a, b) => a.localeCompare(b));

export const attestFeishuRuntime = async (backendDir, runtime) => {
  const files = [];
  for (const relative of await runtimeFilePaths(backendDir)) {
    files.push({ path: relative, sha256: sha256(await readFile(await resolveFeishuRuntimeFile(backendDir, relative))) });
  }
  return { ...runtime, files };
};

export const finalizeFeishuRuntimeManifest = async (backendDir) => {
  const manifestPath = path.join(backendDir, 'runtime-manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest.feishuEmployee) {
    const previous = manifest.feishuEmployee;
    const finalized = await attestFeishuRuntime(backendDir, previous);
    const binaries = new Set([previous.node.path, previous.cli.path]);
    if (previous.files.length !== finalized.files.length || finalized.files.some((file) =>
      !previous.files.some((old) => old.path === file.path && (binaries.has(file.path) || old.sha256 === file.sha256)))) {
      throw new Error('Feishu worker files changed during nested signing');
    }
    manifest.feishuEmployee = finalized;
    await validateFeishuRuntime(backendDir, manifest.feishuEmployee);
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
};

export const validateFeishuRuntime = async (backendDir, runtime) => {
  if (!runtime || !Array.isArray(runtime.files) || !runtime.files.length) throw new Error('Missing Feishu runtime attestation');
  if (!['darwin-arm64', 'win32-x64'].includes(runtime.platform)) throw new Error(`Unsupported Feishu runtime target: ${runtime.platform}`);
  const extension = runtime.platform === 'win32-x64' ? '.exe' : '';
  for (const [name, binary, version] of [['node', 'node', nodeVersion], ['cli', 'lark-cli', cliVersion]]) {
    if (runtime[name]?.version !== version || runtime[name]?.path !== `${FEISHU_PLUGIN_PATH}/runtime/${binary}${extension}` || runtime[name]?.license !== `${FEISHU_PLUGIN_PATH}/runtime/licenses/${name}-LICENSE`) {
      throw new Error(`Invalid bundled ${name} identity`);
    }
  }
  const paths = new Set();
  for (const file of runtime.files) {
    if (!file.path.startsWith(`${FEISHU_PLUGIN_PATH}/worker/`) && !file.path.startsWith(`${FEISHU_PLUGIN_PATH}/runtime/`)) throw new Error(`Invalid Feishu runtime file path: ${file.path}`);
    if (paths.has(file.path)) throw new Error(`Duplicate Feishu runtime file: ${file.path}`);
    paths.add(file.path);
    const resolved = await resolveFeishuRuntimeFile(backendDir, file.path);
    if (!/^[0-9a-f]{64}$/.test(file.sha256) || sha256(await readFile(resolved)) !== file.sha256) {
      throw new Error(`Feishu runtime digest mismatch: ${file.path}`);
    }
  }
  for (const required of [`${FEISHU_PLUGIN_PATH}/worker/main.mjs`, `${FEISHU_PLUGIN_PATH}/worker/source.json`, runtime.node.path, runtime.cli.path, runtime.node.license, runtime.cli.license]) {
    if (!paths.has(required)) throw new Error(`Missing attested Feishu runtime file: ${required}`);
  }
  const actualPaths = await runtimeFilePaths(backendDir);
  if (actualPaths.length !== paths.size || actualPaths.some((file) => !paths.has(file))) throw new Error('Unattested Feishu runtime files');
};

export const prepareFeishuRuntime = async ({
  backendDir, platform = process.platform, arch = resolveBundledRuntimeArch(),
  python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
  cacheDir = fileURLToPath(new URL('../../runtime/feishu-archives/', import.meta.url)),
  assets, download = downloadAsset, run = spawnSync,
}) => {
  const pluginDir = path.join(backendDir, FEISHU_PLUGIN_PATH);
  try {
    await lstat(path.join(pluginDir, 'worker/main.mjs'));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  assets ??= feishuRuntimeAssets(platform, arch);
  const runtimeDir = path.join(pluginDir, 'runtime');
  await rm(runtimeDir, { recursive: true, force: true });
  await mkdir(path.join(runtimeDir, 'licenses'), { recursive: true });
  const staging = await mkdtemp(path.join(os.tmpdir(), 'haulbot-feishu-runtime-'));
  try {
    const records = {};
    for (const [name, asset] of Object.entries(assets)) {
      const cachePath = path.join(cacheDir, asset.sha256);
      const cached = await readFile(cachePath).catch((error) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      const bytes = cached ?? await download(asset.url);
      if (sha256(bytes) !== asset.sha256) throw new Error(`Runtime archive checksum mismatch: ${asset.url}`);
      if (!cached) {
        await mkdir(cacheDir, { recursive: true });
        await writeFile(cachePath, bytes);
      }
      const archivePath = path.join(staging, `${name}.${asset.url.endsWith('.zip') ? 'zip' : 'tar.gz'}`);
      await writeFile(archivePath, bytes);
      const extractDir = path.join(staging, name);
      await mkdir(extractDir);
      const extracted = archivePath.endsWith('.zip')
        ? spawnSync(python, ['-m', 'zipfile', '-e', archivePath, extractDir], { encoding: 'utf8', timeout: 120_000, windowsHide: true })
        : spawnSync('tar', ['-xf', archivePath, '-C', extractDir], { encoding: 'utf8', timeout: 120_000 });
      if (extracted.status !== 0) throw new Error(`Runtime extraction failed: ${extracted.stderr || extracted.error}`);
      const binary = name === 'node' ? `node${platform === 'win32' ? '.exe' : ''}` : `lark-cli${platform === 'win32' ? '.exe' : ''}`;
      const binaryPath = path.join(runtimeDir, binary);
      await copyFile(await resolveFeishuRuntimeFile(extractDir, asset.binary), binaryPath);
      await chmod(binaryPath, 0o755);
      const license = `${FEISHU_PLUGIN_PATH}/runtime/licenses/${name}-LICENSE`;
      await copyFile(await resolveFeishuRuntimeFile(extractDir, asset.license), path.join(backendDir, license));
      const probe = run(binaryPath, ['--version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
      if (probe.status !== 0 || !String(probe.stdout).includes(asset.version)) throw new Error(`Bundled ${name} version probe failed: ${probe.stderr || probe.stdout || probe.error}`);
      records[name] = { version: asset.version, path: `${FEISHU_PLUGIN_PATH}/runtime/${binary}`, sourceUrl: asset.sourceUrl, downloadUrl: asset.url, checksumUrl: asset.checksumUrl, archiveSha256: asset.sha256, license };
    }
    const source = JSON.parse(await readFile(path.join(pluginDir, 'worker/source.json'), 'utf8'));
    if (!source.url || !/^[0-9a-f]{40}$/.test(source.commit)) throw new Error('Missing Feishu worker source identity');
    return await attestFeishuRuntime(backendDir, { platform: `${platform}-${arch === 'amd64' ? 'x64' : arch}`, source, ...records });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
};
