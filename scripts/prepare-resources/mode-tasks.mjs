import { cp, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  patchMonacoCssNestingWarnings,
  verifyDesktopBridgeArtifacts,
} from './desktop-bridge-checks.mjs';
import { ensureBundledRuntime } from './backend-runtime.mjs';
import {
  attestPreparedResourceBundle,
  validateBackendRuntimeIdentity,
  writeWebuiVersionMarker,
} from './resource-identity.mjs';
import { recordWebuiBuild, reuseWebuiBuild, webuiBuildCacheKey } from './webui-build-cache.mjs';

const runChecked = (cmd, args, cwd, envExtra = {}, spawnExtra = {}) => {
  const result = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...envExtra },
    ...spawnExtra,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Command failed: ${cmd} ${args.join(' ')}`);
  }
  return result;
};

const runPnpmChecked = (args, cwd, envExtra = {}) => {
  runChecked('pnpm', args, cwd, envExtra, {
    shell: process.platform === 'win32',
  });
};

const ensurePackageInstall = (packageDir, installLabel) => {
  console.log(`[prepare-resources] Installing dependencies for ${installLabel} ...`);
  const lockfilePath = path.join(packageDir, 'pnpm-lock.yaml');
  const installArgs = ['--dir', packageDir, 'install'];
  if (existsSync(lockfilePath)) {
    installArgs.push('--frozen-lockfile');
  }
  runPnpmChecked(installArgs, packageDir);
};

const syncResourceDir = async (source, target) => {
  await rm(target, { recursive: true, force: true });
  await mkdir(path.dirname(target), { recursive: true });
  await cp(source, target, { recursive: true });
};

const resolveDesktopReleaseBaseUrl = () => {
  const raw = process.env.ASTRBOT_DESKTOP_RELEASE_BASE_URL;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed || 'https://github.com/Hzllo/HaulBot-desktop/releases';
};

export const prepareWebui = async ({
  sourceDir,
  projectRoot,
  coreVersion,
  sourceRepoRef,
  isSourceRepoRefVersionTag,
  isDesktopBridgeExpectationStrict,
}) => {
  const dashboardDir = path.join(sourceDir, 'dashboard');
  await verifyDesktopBridgeArtifacts({
    dashboardDir,
    projectRoot,
    sourceRepoRef,
    isSourceRepoRefVersionTag,
    isDesktopBridgeExpectationStrict,
  });
  const buildEnvironment = {
    VITE_ASTRBOT_RELEASE_BASE_URL: resolveDesktopReleaseBaseUrl(),
    VITE_HAULBOT_SHOW_PLUGIN_MARKET: process.env.VITE_HAULBOT_SHOW_PLUGIN_MARKET || '0',
    VITE_HAULBOT_VIRTUAL_PERSON_COLLECTION_RANGE: process.env.VITE_HAULBOT_VIRTUAL_PERSON_COLLECTION_RANGE || '3m',
  };
  const pnpmVersion = runChecked('pnpm', ['--version'], dashboardDir, {}, {
    encoding: 'utf8', stdio: 'pipe', shell: process.platform === 'win32',
  }).stdout.trim();
  const cacheKeyOptions = {
    sourceDir, coreVersion, environment: { ...process.env, ...buildEnvironment },
    toolVersions: { node: process.versions.node, pnpm: pnpmVersion, platform: process.platform, arch: process.arch },
  };
  const key = await webuiBuildCacheKey(cacheKeyOptions);
  const targetWebuiDir = path.join(projectRoot, 'resources', 'webui');
  const cacheOptions = {
    cachePath: path.join(projectRoot, 'runtime', 'webui-build.json'), key, webuiDir: targetWebuiDir, coreVersion,
  };
  if (await reuseWebuiBuild(cacheOptions)) {
    console.log('[prepare-resources] Reusing verified WebUI build.');
    return;
  }
  await rm(cacheOptions.cachePath, { force: true });
  ensurePackageInstall(dashboardDir, 'AstrBot dashboard');
  await patchMonacoCssNestingWarnings({ dashboardDir, projectRoot });
  cacheOptions.key = await webuiBuildCacheKey(cacheKeyOptions);
  runPnpmChecked(['--dir', dashboardDir, 'build'], sourceDir, buildEnvironment);
  if (await webuiBuildCacheKey(cacheKeyOptions) !== cacheOptions.key) {
    throw new Error('WebUI build inputs changed during compilation.');
  }
  const sourceWebuiDir = path.join(sourceDir, 'dashboard', 'dist');
  if (!existsSync(path.join(sourceWebuiDir, 'index.html'))) {
    throw new Error(`WebUI build output missing: ${sourceWebuiDir}`);
  }

  await syncResourceDir(sourceWebuiDir, targetWebuiDir);
  await writeWebuiVersionMarker({ webuiDir: targetWebuiDir, coreVersion });
  await recordWebuiBuild(cacheOptions);
};

export const prepareBackend = async ({
  sourceDir,
  projectRoot,
  desktopVersion,
  coreVersion,
  sourceRepoRef,
  sourceRepoCommit,
  pythonBuildStandaloneRelease,
  pythonBuildStandaloneVersion,
}) => {
  const runtimeRoot = ensureBundledRuntime({
    projectRoot,
    pythonBuildStandaloneRelease,
    pythonBuildStandaloneVersion,
  });
  runChecked(
    'node',
    [path.join(projectRoot, 'scripts', 'backend', 'build-backend.mjs')],
    projectRoot,
    {
      ASTRBOT_SOURCE_DIR: sourceDir,
      ASTRBOT_DESKTOP_CPYTHON_HOME: runtimeRoot,
      ASTRBOT_DESKTOP_VERSION: desktopVersion,
      ASTRBOT_CORE_VERSION: coreVersion,
      ASTRBOT_SOURCE_GIT_REF: sourceRepoRef,
      ASTRBOT_SOURCE_GIT_COMMIT: sourceRepoCommit,
    },
  );

  const sourceBackendDir = path.join(projectRoot, 'resources', 'backend');
  if (!existsSync(path.join(sourceBackendDir, 'runtime-manifest.json'))) {
    throw new Error(`Backend runtime output missing: ${sourceBackendDir}`);
  }
  await validateBackendRuntimeIdentity({
    backendDir: sourceBackendDir,
    expectedDesktopVersion: desktopVersion,
    expectedCoreVersion: coreVersion,
    expectedSourceRef: sourceRepoRef,
    expectedSourceCommit: sourceRepoCommit,
  });
};

export const validatePreparedResources = async ({
  projectRoot,
  desktopVersion,
  coreVersion,
  sourceRepoRef,
  sourceRepoCommit,
}) =>
  attestPreparedResourceBundle({
    projectRoot,
    desktopVersion,
    coreVersion,
    sourceRepoRef,
    sourceRepoCommit,
  });

export const ensureStartupShellAssets = (projectRoot) => {
  const startupUiDir = path.join(projectRoot, 'ui');
  const requiredFiles = ['index.html', 'astrbot-logo.png'];
  for (const file of requiredFiles) {
    const candidate = path.join(startupUiDir, file);
    if (!existsSync(candidate)) {
      throw new Error(`Startup shell asset missing: ${candidate}`);
    }
  }
};
