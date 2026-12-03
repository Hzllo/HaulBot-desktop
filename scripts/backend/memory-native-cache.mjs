import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const nativePath = /^(?:openviking\/lib\/ragfs_python(?:\.abi3)?\.(?:so|pyd)|openviking\/storage\/vectordb\/engine\/[\w.-]+\.(?:so|pyd|dylib))$/;
const nativeSource = /^(?:(?:src|crates|third_party|cmake|scripts|\.cargo)\/|(?:Cargo\.(?:toml|lock)|setup\.py|pyproject\.toml)$)/;

export const nativeEnvironmentIdentity = (env = process.env) => ({
  flags: Object.fromEntries(Object.entries(env).filter(([name]) => /^(?:CC|CXX|CFLAGS|CPPFLAGS|CXXFLAGS|LDFLAGS|RUSTFLAGS|CARGO_ENCODED_RUSTFLAGS|RUSTC|RUSTC_WRAPPER|RUSTC_WORKSPACE_WRAPPER|RUSTUP_TOOLCHAIN|ARCHFLAGS|SDKROOT|OV_X86_BUILD_VARIANTS|MACOSX_DEPLOYMENT_TARGET|LIBRARY_PATH|LD_LIBRARY_PATH|DYLD_LIBRARY_PATH|CPATH|C_INCLUDE_PATH|CPLUS_INCLUDE_PATH|PKG_CONFIG(?:_PATH|_LIBDIR|_SYSROOT_DIR)?)$|^(?:CARGO_(?:PROFILE_|TARGET_|BUILD_)|CMAKE_|PYO3_)/.test(name)).sort(([a], [b]) => a.localeCompare(b))),
  cargoConfig: ['config', 'config.toml'].map((name) => {
    const file = path.join(env.CARGO_HOME || path.join(os.homedir(), '.cargo'), name);
    return { path: name, sha256: fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null };
  }),
});

export const memoryNativeCacheKey = ({ sourceFiles, ...inputs }) => sha256(JSON.stringify({
  format: 1,
  ...inputs,
  sourceFiles: sourceFiles.filter((file) => nativeSource.test(file.path)).sort((a, b) => a.path.localeCompare(b.path)),
}));

const listFiles = async (root, relative = '') => {
  const absolute = path.join(root, relative);
  const item = await lstat(absolute);
  if (item.isSymbolicLink()) throw new Error(`Memory native cache contains a symlink: ${relative || '.'}`);
  if (item.isFile()) return [relative.split(path.sep).join('/')];
  if (!item.isDirectory()) throw new Error(`Memory native cache contains a non-file: ${relative}`);
  const files = [];
  for (const name of (await readdir(absolute)).sort()) files.push(...await listFiles(root, path.join(relative, name)));
  return files;
};

const requireNativeFiles = (files, target) => {
  const suffix = target === 'win32-x64' ? '.pyd' : '.so';
  if (!files.some((file) => file.path.startsWith('openviking/lib/ragfs_python') && file.path.endsWith(suffix)) ||
      !files.some((file) => file.path.startsWith('openviking/storage/vectordb/engine/') && file.path.endsWith(suffix))) {
    throw new Error('Memory native cache is missing required ragfs/vector engine extensions');
  }
};

const entryPath = (cacheDir, key, target) => {
  if (!/^[0-9a-f]{64}$/.test(key) || !['darwin-arm64', 'win32-x64'].includes(target)) throw new Error('Invalid memory native cache identity');
  return path.join(cacheDir, key);
};

export const loadMemoryNativeCache = async ({ cacheDir, key, target }) => {
  const entry = entryPath(cacheDir, key, target);
  try {
    if ((await lstat(entry)).isSymbolicLink()) throw new Error('Memory native cache entry is a symlink');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const manifestPath = path.join(entry, 'manifest.json');
  if ((await lstat(manifestPath)).isSymbolicLink()) throw new Error('Memory native cache manifest is a symlink');
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error('Invalid memory native cache manifest', { cause: error });
  }
  if (!manifest || manifest.format !== 1 || manifest.key !== key || manifest.target !== target || !Array.isArray(manifest.files)) throw new Error('Invalid memory native cache manifest');
  const paths = new Set();
  for (const file of manifest.files) {
    if (!file || typeof file.path !== 'string' || !nativePath.test(file.path) || file.path.split('/').some((part) => part === '.' || part === '..') || paths.has(file.path)) throw new Error('Invalid memory native cache file path');
    paths.add(file.path);
  }
  requireNativeFiles(manifest.files, target);
  const directory = path.join(entry, 'files');
  const actual = await listFiles(directory);
  if (actual.length !== paths.size || actual.some((file) => !paths.has(file))) throw new Error('Memory native cache contains unexpected files');
  for (const file of manifest.files) {
    if (!/^[0-9a-f]{64}$/.test(file.sha256) || sha256(await readFile(path.join(directory, file.path))) !== file.sha256) throw new Error(`Memory native cache digest mismatch: ${file.path}`);
  }
  return { directory, files: manifest.files };
};

export const storeMemoryNativeCache = async ({ cacheDir, key, target, sourceDir }) => {
  const entry = entryPath(cacheDir, key, target);
  const existing = await loadMemoryNativeCache({ cacheDir, key, target });
  if (existing) return existing;
  const files = [];
  for (const name of (await listFiles(sourceDir)).filter((name) => nativePath.test(name))) {
    files.push({ path: name, sha256: sha256(await readFile(path.join(sourceDir, name))) });
  }
  requireNativeFiles(files, target);
  await mkdir(cacheDir, { recursive: true });
  const staging = await mkdtemp(path.join(cacheDir, '.native-'));
  try {
    for (const file of files) {
      const destination = path.join(staging, 'files', file.path);
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(path.join(sourceDir, file.path), destination);
    }
    await writeFile(path.join(staging, 'manifest.json'), `${JSON.stringify({ format: 1, key, target, files }, null, 2)}\n`);
    try {
      await rename(staging, entry);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
    }
    return await loadMemoryNativeCache({ cacheDir, key, target });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
};
