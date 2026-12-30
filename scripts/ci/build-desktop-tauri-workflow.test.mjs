import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parse } from 'yaml';

test('HaulBot packaging freezes one Core commit for manual Windows and macOS artifacts', async () => {
  const workflow = parse(await readFile('.github/workflows/build-desktop-tauri.yml', 'utf8'));
  assert.deepEqual(Object.keys(workflow.on), ['push', 'workflow_dispatch']);
  assert.deepEqual(workflow.on.push, {
    branches: ['feat/**', 'fix/**'],
    paths: ['.github/workflows/build-desktop-tauri.yml'],
  });
  assert.equal(workflow.on.workflow_dispatch.inputs.core_ref.default, 'master');
  assert.equal(workflow.on.workflow_dispatch.inputs.core_ref.required, false);
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.build_env, {
    description: 'Fixed installer environment', required: true, default: 'prod', type: 'choice', options: ['prod', 'test'],
  });
  assert.equal(workflow.permissions.contents, 'read');
  assert.deepEqual(Object.keys(workflow.jobs), ['resolve-core', 'build-windows', 'build-macos', 'release']);
  const resolve = workflow.jobs['resolve-core'];
  assert.equal(resolve.outputs.core_commit, '${{ steps.core.outputs.core_commit }}');
  assert.ok(resolve.steps.some(step => step.run?.includes('node scripts/resolve-build-source.mjs')));
  assert.equal(resolve.steps.find(step => step.id === 'core').if, "github.event_name == 'workflow_dispatch'");
  assert.equal(resolve.steps.find(step => step.id === 'core').env.ASTRBOT_SOURCE_GIT_REF, '${{ inputs.core_ref }}');
  const environmentVariables = {
    HAULBOT_BUILD_ENV: '${{ inputs.build_env }}',
    HAULBOT_TEST_TMS_BASE_URL: '${{ secrets.HAULBOT_TEST_TMS_BASE_URL }}',
    HAULBOT_TEST_DATA_BASE_URL: '${{ secrets.HAULBOT_TEST_DATA_BASE_URL }}',
  };
  for (const [name, value] of Object.entries(environmentVariables)) {
    assert.equal(resolve.steps.find(step => step.id === 'core').env[name], value);
  }
  const assertBuildJob = ({ name, needs, runner, command, artifact }) => {
    const job = workflow.jobs[name];
    assert.equal(job.if, "github.event_name == 'workflow_dispatch'");
    assert.equal(job.needs, needs);
    assert.equal(job['runs-on'], runner);
    assert.equal(job.env.ASTRBOT_SOURCE_GIT_REF, '${{ needs.resolve-core.outputs.core_commit }}');
    assert.equal(job.env.ASTRBOT_SOURCE_GIT_URL, 'https://github.com/Hzllo/AstrBot.git');
    const buildStep = job.steps.find(step => step.run === command);
    assert.ok(buildStep);
    assert.equal(buildStep.env?.GITHUB_TOKEN, '${{ github.token }}');
    for (const [name, value] of Object.entries(environmentVariables)) {
      assert.equal(buildStep.env[name], value);
    }
    assert.ok(job.steps.some(step => step.uses?.startsWith('actions/upload-artifact@')));
    assert.equal(job.steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).with.name, artifact);
    assert.ok(!JSON.stringify(job).includes('gh release'));
  };
  assertBuildJob({
    name: 'build-windows',
    needs: 'resolve-core',
    runner: 'windows-2025',
    command: 'pnpm run build:windows-x64',
    artifact: "HaulBot-windows-x64${{ inputs.build_env == 'test' && '-test' || '' }}-trial",
  });
  assertBuildJob({
    name: 'build-macos',
    needs: 'build-windows',
    runner: 'macos-15',
    command: 'pnpm run build:macos-arm64',
    artifact: "HaulBot-macos-arm64${{ inputs.build_env == 'test' && '-test' || '' }}-trial",
  });
});

test('only explicitly selected production builds from master publish both artifacts to the built commit', async () => {
  const workflow = parse(await readFile('.github/workflows/build-desktop-tauri.yml', 'utf8'));
  const publish = workflow.on.workflow_dispatch.inputs.publish_release;
  assert.equal(publish.type, 'boolean');
  assert.equal(publish.default, false);
  const { release } = workflow.jobs;
  assert.equal(release.if, "github.event_name == 'workflow_dispatch' && inputs.publish_release && github.ref == 'refs/heads/master' && inputs.build_env == 'prod' && inputs.core_ref == 'master'");
  assert.deepEqual(release.needs, ['resolve-core', 'build-windows', 'build-macos']);
  assert.deepEqual(release.permissions, { contents: 'write' });
  assert.equal(workflow.jobs['build-windows'].permissions, undefined);
  assert.equal(workflow.jobs['build-macos'].permissions, undefined);
  const download = release.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
  assert.deepEqual(download.with, { pattern: 'HaulBot-*-trial', path: '${{ runner.temp }}/haulbot-artifacts' });
  const stage = release.steps.find(step => step.id === 'stage');
  assert.equal(stage.env.CORE_COMMIT, '${{ needs.resolve-core.outputs.core_commit }}');
  assert.ok(stage.run.includes('prepare-release.py "$RUNNER_TEMP/haulbot-artifacts" "$CORE_COMMIT" "$GITHUB_SHA"'));
  const publishStep = release.steps.at(-1);
  assert.equal(publishStep.env.TAG, '${{ steps.stage.outputs.tag }}');
  assert.ok(publishStep.run.includes('git/matching-refs/tags/$TAG'));
  assert.ok(publishStep.run.includes('gh release create "$TAG" "$artifacts"/release/* --target "$GITHUB_SHA"'));
  assert.ok(publishStep.run.includes('--notes-file "$artifacts/notes.md"'));
});
