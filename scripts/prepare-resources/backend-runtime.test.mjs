import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as backendRuntime from './backend-runtime.mjs';

const resolvePbsTarget = (options) => backendRuntime.resolvePbsTarget(options);

test('CPython caches honor release changes with an unchanged target and Python version', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haulbot-python-release-'));
  const names = ['ASTRBOT_DESKTOP_CPYTHON_HOME', 'ASTRBOT_DESKTOP_BACKEND_RUNTIME'];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    const target = resolvePbsTarget();
    const paths = ['20260211', '20261201'].map((release) => {
      const directory = path.join(root, 'runtime', `${target}-3.12.12-${release}`, 'astrbot-cpython-runtime');
      const python = process.platform === 'win32' ? path.join(directory, 'python.exe') : path.join(directory, 'bin/python3');
      fs.mkdirSync(path.dirname(python), { recursive: true });
      fs.writeFileSync(python, release);
      return directory;
    });
    const first = backendRuntime.ensureBundledRuntime({ projectRoot: root, pythonBuildStandaloneVersion: '3.12.12', pythonBuildStandaloneRelease: '20260211' });
    delete process.env.ASTRBOT_DESKTOP_CPYTHON_HOME;
    const second = backendRuntime.ensureBundledRuntime({ projectRoot: root, pythonBuildStandaloneVersion: '3.12.12', pythonBuildStandaloneRelease: '20261201' });
    assert.equal(first, paths[0]);
    assert.equal(second, paths[1]);
    assert.notEqual(first, second);
  } finally {
    for (const name of names) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resolvePbsTarget defaults Windows ARM64 backend runtime to x64', () => {
  assert.equal(
    resolvePbsTarget({ platform: 'win32', arch: 'arm64', env: {} }),
    'x86_64-pc-windows-msvc',
  );
});

test('resolvePbsTarget accepts explicit Windows ARM64 backend overrides', () => {
  assert.equal(
    resolvePbsTarget({
      platform: 'win32',
      arch: 'arm64',
      env: { ASTRBOT_DESKTOP_WINDOWS_ARM_BACKEND_ARCH: 'amd64' },
    }),
    'x86_64-pc-windows-msvc',
  );

  assert.equal(
    resolvePbsTarget({
      platform: 'win32',
      arch: 'arm64',
      env: { ASTRBOT_DESKTOP_WINDOWS_ARM_BACKEND_ARCH: 'x64' },
    }),
    'x86_64-pc-windows-msvc',
  );

  assert.equal(
    resolvePbsTarget({
      platform: 'win32',
      arch: 'arm64',
      env: { ASTRBOT_DESKTOP_WINDOWS_ARM_BACKEND_ARCH: 'arm64' },
    }),
    'aarch64-pc-windows-msvc',
  );

  assert.equal(
    resolvePbsTarget({
      platform: 'win32',
      arch: 'arm64',
      env: { ASTRBOT_DESKTOP_WINDOWS_ARM_BACKEND_ARCH: 'aarch64' },
    }),
    'aarch64-pc-windows-msvc',
  );
});

test('resolvePbsTarget honors the explicit desktop target arch when process arch is emulated x64', () => {
  assert.equal(
    resolvePbsTarget({
      platform: 'win32',
      arch: 'x64',
      env: { ASTRBOT_DESKTOP_TARGET_ARCH: 'arm64' },
    }),
    'x86_64-pc-windows-msvc',
  );

  assert.equal(
    resolvePbsTarget({
      platform: 'win32',
      arch: 'x64',
      env: {
        ASTRBOT_DESKTOP_TARGET_ARCH: 'arm64',
        ASTRBOT_DESKTOP_WINDOWS_ARM_BACKEND_ARCH: 'arm64',
      },
    }),
    'aarch64-pc-windows-msvc',
  );
});

test('resolvePbsTarget rejects invalid Windows ARM64 backend override values', () => {
  assert.throws(
    () =>
      resolvePbsTarget({
        platform: 'win32',
        arch: 'arm64',
        env: { ASTRBOT_DESKTOP_WINDOWS_ARM_BACKEND_ARCH: 'wat' },
      }),
    /ASTRBOT_DESKTOP_WINDOWS_ARM_BACKEND_ARCH[\s\S]*amd64[\s\S]*x64[\s\S]*arm64[\s\S]*aarch64/,
  );
});

test('resolvePbsTarget rejects invalid explicit desktop target arch values', () => {
  assert.throws(
    () =>
      resolvePbsTarget({
        platform: 'win32',
        arch: 'x64',
        env: { ASTRBOT_DESKTOP_TARGET_ARCH: 'wat' },
      }),
    /ASTRBOT_DESKTOP_TARGET_ARCH[\s\S]*amd64[\s\S]*x64[\s\S]*arm64[\s\S]*aarch64/,
  );
});

test('resolvePbsTarget keeps same-arch mappings for other platform and arch combinations', () => {
  const cases = [
    { platform: 'linux', arch: 'x64', expected: 'x86_64-unknown-linux-gnu' },
    { platform: 'linux', arch: 'arm64', expected: 'aarch64-unknown-linux-gnu' },
    { platform: 'darwin', arch: 'x64', expected: 'x86_64-apple-darwin' },
    { platform: 'darwin', arch: 'arm64', expected: 'aarch64-apple-darwin' },
    { platform: 'win32', arch: 'x64', expected: 'x86_64-pc-windows-msvc' },
  ];

  for (const { platform, arch, expected } of cases) {
    assert.equal(resolvePbsTarget({ platform, arch, env: {} }), expected);
  }
});
