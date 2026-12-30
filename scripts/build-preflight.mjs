import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { treeDigest, writeRecord } from './backend/build-cache.mjs';
import { ensureBundledRuntime } from './prepare-resources/backend-runtime.mjs';
import { createPrepareResourcesContext } from './prepare-resources/context.mjs';

export const inspectBuildTools = ({ root = process.cwd(), run = spawnSync, env = process.env, platform = process.platform, nodeVersion = process.version } = {}) => {
  if (Number(nodeVersion.replace(/^v/, '').split('.')[0]) < 24) throw new Error('Builds require Node.js 24 or newer');
  const npm = platform === 'win32' ? ['cmd.exe', ['/d', '/c', 'npm.cmd', '--version']] : ['npm', ['--version']];
  const probes = {
    python: [env.PYTHON || (platform === 'win32' ? 'python' : 'python3'), ['-c', 'import json,sys; print(json.dumps(list(sys.version_info[:3])))']],
    npm,
    pnpm: ['pnpm', ['--version']],
    rustc: [env.RUSTC || 'rustc', ['-vV']],
    cargo: ['cargo', ['--version']],
    cc: [env.CC || (platform === 'win32' ? 'gcc' : 'cc'), ['--version']],
    compiler: [env.CXX || (platform === 'win32' ? 'g++' : 'c++'), ['--version']],
  };
  if (platform === 'darwin') {
    probes.sdk = ['xcrun', ['--show-sdk-version']];
    probes.sdkBuild = ['xcrun', ['--show-sdk-build-version']];
  }
  const versions = { node: nodeVersion };
  for (const [name, [program, args]] of Object.entries(probes)) {
    const result = run(program, args, { cwd: root, env, encoding: 'utf8', timeout: 20_000, windowsHide: true });
    if (result.error || result.status !== 0 || !result.stdout?.trim()) throw new Error(`Build preflight failed: ${name} is unavailable`);
    versions[name] = result.stdout.trim();
  }
  const python = JSON.parse(versions.python);
  if (python[0] !== 3 || python[1] < 12) throw new Error('Builds require Python 3.12 or newer');
  const expected = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).packageManager?.split('@').at(-1);
  if (versions.pnpm !== expected) throw new Error(`Builds require pnpm ${expected}`);
  return versions;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const versions = inspectBuildTools();
    const context = createPrepareResourcesContext({ argv: ['node', 'prepare-resources', 'all'], env: process.env, projectRoot: process.cwd() });
    versions.runtimeRoot = ensureBundledRuntime(context);
    versions.runtimeSha256 = treeDigest(versions.runtimeRoot);
    writeRecord(path.resolve('dist/build-tools.json'), versions);
    console.log('[build-preflight] Python, Node, npm, pnpm, Rust and compiler checks passed');
  } catch (error) {
    console.error(`[build-preflight] ${error.message}`);
    process.exitCode = 1;
  }
}
