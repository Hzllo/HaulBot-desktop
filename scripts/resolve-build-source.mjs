import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createPrepareResourcesContext } from './prepare-resources/context.mjs';
import { ensureSourceRepo, resolveSourceRepoCommit } from './prepare-resources/source-repo.mjs';
import { readAstrbotVersionFromPyproject, validateAstrbotRuntimeVersion } from './prepare-resources/version-sync.mjs';
import { resolveBuildEnvironment } from './build-environment.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = process.argv[2];
if (!output) {
  throw new Error('Usage: node scripts/resolve-build-source.mjs <output.json>');
}
const context = createPrepareResourcesContext({ argv: [], env: process.env, projectRoot });
const buildEnvironment = resolveBuildEnvironment();
ensureSourceRepo({ ...context, sourceDirOverrideRaw: context.sourceDirOverrideInput });
const sourceCommit = resolveSourceRepoCommit(context.sourceDir);
const status = spawnSync('git', ['-C', context.sourceDir, 'status', '--porcelain', '--untracked-files=normal'], { encoding: 'utf8' });
if (!sourceCommit || status.status !== 0 || status.stdout.trim()) {
  throw new Error('Core source must be a clean Git checkout before packaging.');
}
if (context.sourceDirOverrideInput && process.env.ASTRBOT_SOURCE_GIT_REF?.trim()) {
  const requested = spawnSync('git', ['-C', context.sourceDir, 'rev-parse', '--verify', `${context.sourceRepoRef}^{commit}`], { encoding: 'utf8' });
  if (requested.status !== 0 || requested.stdout.trim() !== sourceCommit) {
    throw new Error('Local Core HEAD must match ASTRBOT_SOURCE_GIT_REF.');
  }
}
const coreVersion = await readAstrbotVersionFromPyproject(context);
await validateAstrbotRuntimeVersion({ ...context, expectedVersion: coreVersion });
const record = {
  sourceDir: context.sourceDir,
  sourceCommit,
  sourceRef: context.sourceDirOverrideInput && !process.env.ASTRBOT_SOURCE_GIT_REF?.trim() ? 'HEAD' : context.sourceRepoRef,
  sourceRepoUrl: context.sourceRepoUrl,
  coreVersion,
  buildEnvironment: buildEnvironment.name,
};
await mkdir(path.dirname(path.resolve(output)), { recursive: true });
await writeFile(output, `${JSON.stringify(record, null, 2)}\n`);
console.log(`[build-source] Frozen Core ${record.sourceRef} at ${sourceCommit} (${coreVersion}).`);
