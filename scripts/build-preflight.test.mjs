import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { inspectBuildTools } from './build-preflight.mjs';

test('preflight rejects missing tools and incompatible Python or pnpm before resource builds', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haulbot-preflight-'));
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{"packageManager":"pnpm@10.28.2"}');
    const values = { python3: '[3,12,12]', pnpm: '10.28.2', rustc: 'rustc 1.93.1', cargo: 'cargo 1.93.1', cc: 'clang 17', 'c++': 'clang 17', xcrun: '27.0' };
    const run = (program) => ({ status: values[program] ? 0 : 127, stdout: values[program] });
    const options = { root, run, env: {}, platform: 'darwin', nodeVersion: 'v24.13.0' };
    assert.equal(inspectBuildTools(options).python, '[3,12,12]');
    values.python3 = '[3,9,6]';
    assert.throws(() => inspectBuildTools(options), /Python 3.12/);
    values.python3 = '[3,12,12]';
    values.pnpm = '9.0.0';
    assert.throws(() => inspectBuildTools(options), /pnpm 10.28.2/);
    values.pnpm = '10.28.2';
    delete values.rustc;
    assert.throws(() => inspectBuildTools(options), /rustc is unavailable/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
