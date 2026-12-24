import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { resolveExpectedRuntimeVersion } from './runtime-version-utils.mjs';

test('requires-python probe honors the configured PYTHON executable', () => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'astrbot-runtime-version-'));
  const sourceDir = path.join(fixtureRoot, 'core');
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, 'pyproject.toml'), '[project]\nrequires-python = ">=3.12"\n');

  const probePath = path.join(fixtureRoot, process.platform === 'win32' ? 'python-probe.cmd' : 'python-probe');
  if (process.platform === 'win32') {
    fs.writeFileSync(probePath, '@echo {"requires_python":">=9.99"}\r\n');
  } else {
    fs.writeFileSync(probePath, '#!/bin/sh\nprintf \'{"requires_python":"%s"}\\n\' ">=9.99"\n');
    fs.chmodSync(probePath, 0o755);
  }

  const previousPython = process.env.PYTHON;
  const previousExpected = process.env.ASTRBOT_DESKTOP_EXPECTED_PYTHON;
  try {
    process.env.PYTHON = probePath;
    delete process.env.ASTRBOT_DESKTOP_EXPECTED_PYTHON;
    assert.deepEqual(resolveExpectedRuntimeVersion({ sourceDir }), {
      expectedRuntimeVersion: { major: 9, minor: 99 },
      isLowerBoundRuntimeVersion: true,
      source: 'pyproject.toml requires-python',
    });
  } finally {
    if (previousPython === undefined) delete process.env.PYTHON;
    else process.env.PYTHON = previousPython;
    if (previousExpected === undefined) delete process.env.ASTRBOT_DESKTOP_EXPECTED_PYTHON;
    else process.env.ASTRBOT_DESKTOP_EXPECTED_PYTHON = previousExpected;
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});
