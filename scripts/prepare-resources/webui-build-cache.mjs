import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateWebuiResources } from './resource-identity.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const buildEnvironmentKeys = new Set(['NODE_ENV', 'NODE_OPTIONS']);

const inventory = async (root, excluded = new Set(), relative = '') => {
  const full = path.join(root, relative);
  const entry = await lstat(full);
  if (entry.isSymbolicLink()) throw new Error(`WebUI build contains a symlink: ${full}`);
  if (entry.isDirectory()) {
    const files = [];
    for (const name of (await readdir(full)).sort()) {
      const child = relative ? `${relative}/${name}` : name;
      if (!excluded.has(child)) files.push(...await inventory(root, excluded, child));
    }
    return files;
  }
  if (!entry.isFile()) throw new Error(`WebUI build contains a non-file: ${full}`);
  return [{ path: relative, sha256: sha256(await readFile(full)) }];
};

export const webuiBuildCacheKey = async ({ sourceDir, coreVersion, environment, toolVersions }) => {
  const externalFiles = await Promise.all([
    'astrbot/__init__.py',
    'astrbot/core/utils/t2i/template/shiki_runtime.iife.js',
  ].map(async (relative) => ({
    path: relative,
    sha256: await readFile(path.join(sourceDir, relative)).then(sha256).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    }),
  })));
  const recipeFiles = await Promise.all([
    import.meta.url,
    new URL('./mode-tasks.mjs', import.meta.url),
    new URL('./desktop-bridge-checks.mjs', import.meta.url),
    new URL('./desktop-bridge-expectations.mjs', import.meta.url),
  ].map(async (file) => sha256(await readFile(fileURLToPath(file)))));
  return sha256(JSON.stringify({
    dashboard: await inventory(path.join(sourceDir, 'dashboard'), new Set([
      '.git', 'node_modules', 'dist', '.DS_Store', 'src/assets/mdi-subset',
    ])),
    externalFiles, recipeFiles, coreVersion, toolVersions,
    // Current build scripts add no other env reads; Vite exposes VITE_* and Node options can change compilation.
    environment: Object.entries(environment).filter(([name, value]) => value !== undefined &&
      (name.startsWith('VITE_') || buildEnvironmentKeys.has(name))).sort(([left], [right]) => left.localeCompare(right)),
  }));
};

export const reuseWebuiBuild = async ({ cachePath, key, webuiDir, coreVersion }) => {
  const record = await readFile(cachePath, 'utf8').then(JSON.parse).catch((error) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (record === undefined) return false;
  if (!record || record.version !== 1 || typeof record.key !== 'string' || !/^[0-9a-f]{64}$/.test(record.key) || !Array.isArray(record.files)) {
    throw new Error(`Invalid WebUI build cache: ${cachePath}`);
  }
  if (record.key !== key) return false;
  if (JSON.stringify(await inventory(webuiDir)) !== JSON.stringify(record.files)) {
    throw new Error(`WebUI build cache content mismatch: ${webuiDir}`);
  }
  await validateWebuiResources({ webuiDir, expectedCoreVersion: coreVersion });
  return true;
};

export const recordWebuiBuild = async ({ cachePath, key, webuiDir, coreVersion }) => {
  const files = await inventory(webuiDir);
  await validateWebuiResources({ webuiDir, expectedCoreVersion: coreVersion });
  await mkdir(path.dirname(cachePath), { recursive: true });
  await writeFile(cachePath, `${JSON.stringify({ version: 1, key, files })}\n`);
};
