import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parse } from 'yaml';

test('HaulBot packaging is manual, requires a commit, and only uploads arm64 artifacts', async () => {
  const workflow = parse(await readFile('.github/workflows/build-desktop-tauri.yml', 'utf8'));
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.equal(workflow.on.workflow_dispatch.inputs.core_commit.required, true);
  assert.equal(workflow.permissions.contents, 'read');
  assert.deepEqual(Object.keys(workflow.jobs), ['build-macos-arm64']);
  const job = workflow.jobs['build-macos-arm64'];
  assert.equal(job['runs-on'], 'macos-15');
  assert.ok(job.steps.some(step => step.run === 'pnpm run build:macos-arm64'));
  assert.ok(job.steps.some(step => step.uses?.startsWith('actions/upload-artifact@')));
});
