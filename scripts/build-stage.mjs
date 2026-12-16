import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { digest, treeDigest, writeRecord } from './backend/build-cache.mjs';
import { resolveBuildEnvironment } from './build-environment.mjs';

// Native build inputs that can change compiled Python dependencies in the prepared resources.
const nativeEnvironmentIdentity = (env) => ({
  flags: Object.fromEntries(Object.entries(env).filter(([name]) => /^(?:CC|CXX|CFLAGS|CPPFLAGS|CXXFLAGS|LDFLAGS|RUSTFLAGS|CARGO_ENCODED_RUSTFLAGS|RUSTC|RUSTC_WRAPPER|RUSTC_WORKSPACE_WRAPPER|RUSTUP_TOOLCHAIN|ARCHFLAGS|SDKROOT|MACOSX_DEPLOYMENT_TARGET|LIBRARY_PATH|LD_LIBRARY_PATH|DYLD_LIBRARY_PATH|CPATH|C_INCLUDE_PATH|CPLUS_INCLUDE_PATH|PKG_CONFIG(?:_PATH|_LIBDIR|_SYSROOT_DIR)?)$|^(?:CARGO_(?:PROFILE_|TARGET_|BUILD_)|CMAKE_|PYO3_)/.test(name)).sort(([a], [b]) => a.localeCompare(b))),
  cargoConfig: ['config', 'config.toml'].map((name) => {
    const file = path.join(env.CARGO_HOME || path.join(os.homedir(), '.cargo'), name);
    return { path: name, sha256: fs.existsSync(file) ? digest(fs.readFileSync(file)) : null };
  }),
});

export const resourceKey = (root, { env = process.env, run = spawnSync } = {}) => {
  const source = JSON.parse(fs.readFileSync(path.join(root, 'dist/build-source.json'), 'utf8'));
  const desktop = run('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (desktop.status !== 0 || !/^[0-9a-f]{40}$/.test(source.sourceCommit) || !/^[0-9a-f]{40}$/.test(desktop.stdout.trim())) {
    throw new Error('Build checkpoint requires fixed Core and Desktop commits');
  }
  const environment = Object.entries(env).filter(([key]) =>
    key.startsWith('ASTRBOT_') || key.startsWith('PIP_') ||
    ['PYTHON', 'CC', 'CXX', 'CFLAGS', 'CXXFLAGS', 'LDFLAGS', 'RUSTFLAGS', 'RUSTUP_TOOLCHAIN'].includes(key),
  ).sort();
  return digest(JSON.stringify({
    core: source.sourceCommit, desktop: desktop.stdout.trim(),
    buildEnvironment: resolveBuildEnvironment(env),
    platform: process.platform, arch: process.arch, node: process.version, environment,
    native: nativeEnvironmentIdentity(env),
    tools: JSON.parse(fs.readFileSync(path.join(root, 'dist/build-tools.json'), 'utf8')),
  }));
};

const checkpointPath = (root) => path.join(root, 'runtime/build-checkpoints/resources.json');

export const checkpointResources = (root, key = resourceKey(root)) => {
  writeRecord(checkpointPath(root), { key, sha256: treeDigest(path.join(root, 'resources')) });
};

export const reusableResources = (root, key = resourceKey(root)) => {
  const file = checkpointPath(root);
  if (!fs.existsSync(file)) return false;
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (saved.key !== key) return false;
  if (saved.sha256 !== treeDigest(path.join(root, 'resources'))) {
    throw new Error('Prepared resources changed after their checkpoint; remove runtime/build-checkpoints/resources.json to rebuild');
  }
  return true;
};

export const runStage = (name, command, { root = process.cwd(), run = spawnSync, key, now = Date.now } = {}) => {
  if (!/^[a-z][a-z0-9-]*$/.test(name) || !command.length || command.some((arg) => typeof arg !== 'string')) {
    throw new Error('A build stage requires a name and command argument array');
  }
  const started = now();
  let result;
  let error;
  let reused = false;
  console.log(`[build-stage] started stage=${name} at=${new Date(started).toISOString()}`);
  try {
    reused = name === 'prepare-resources' && reusableResources(root, key);
    result = reused ? { status: 0 } : run(command[0], command.slice(1), { cwd: root, stdio: 'inherit', env: process.env });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      const failure = new Error(`Build stage ${name} failed (exit=${result.status ?? 'signal'})`);
      failure.exitCode = result.status || 1;
      throw failure;
    }
    if (name === 'prepare-resources' && !reused) checkpointResources(root, key);
  } catch (failure) {
    error = failure;
  }
  const elapsedMs = Math.max(0, now() - started);
  const journal = path.join(root, 'dist/build-timings.jsonl');
  fs.mkdirSync(path.dirname(journal), { recursive: true });
  fs.appendFileSync(journal, `${JSON.stringify({ stage: name, startedAt: new Date(started).toISOString(), elapsedMs, status: error ? 'failed' : reused ? 'reused' : 'passed' })}\n`);
  console.log(`[build-stage] ${error ? 'failed' : reused ? 'reused' : 'passed'} stage=${name} elapsed_ms=${elapsedMs}`);
  if (error) throw error;
};

export const summarizeTimings = (root) => {
  const journal = path.join(root, 'dist/build-timings.jsonl');
  const stages = fs.readFileSync(journal, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  writeRecord(path.join(root, 'dist/build-timings.json'), { stages });
  return stages;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [name, ...command] = process.argv.slice(2);
  try {
    if (name === 'begin') {
      writeRecord(path.resolve('dist/build-timings.json'), { startedAt: new Date().toISOString(), stages: [] });
      fs.writeFileSync(path.resolve('dist/build-timings.jsonl'), '');
    } else if (name === 'checkpoint-resources') {
      checkpointResources(process.cwd());
    } else if (name === 'summarize') {
      summarizeTimings(process.cwd());
    } else {
      runStage(name, command);
    }
  } catch (error) {
    console.error(`[build-stage] ${error.message}`);
    process.exitCode = error.exitCode || 1;
  }
}
