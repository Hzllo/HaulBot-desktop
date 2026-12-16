import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const hasPowerShell = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-Command', 'exit 0']).status === 0;

for (const scenario of ['success', 'test-success', 'prepare-desktop', 'prepare-core', 'compile-desktop', 'compile-core', 'command-failure']) {
  test(`Windows packaging source and command gates: ${scenario}`, { skip: !hasPowerShell }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-windows-build-'));
    try {
      await mkdir(path.join(root, 'scripts'));
      await writeFile(path.join(root, 'package.json'), JSON.stringify({ version: '4.30.4' }));
      await writeFile(path.join(root, 'scripts/build-windows-x64.ps1'), await readFile('scripts/build-windows-x64.ps1'));
      const harness = `
param([string]$Root, [string]$Scenario)
$ErrorActionPreference = 'Stop'
$global:Phase = 'initial'
$global:Commands = [Collections.Generic.List[object]]::new()
function git {
    $global:LASTEXITCODE = 0
    $isCore = $args[0] -eq '-C'
    if ($args -contains 'rev-parse') { if ($isCore) { return 'a' * 40 }; return 'b' * 40 }
    if ($args -contains 'status') {
        $target = if ($isCore) { 'core' } else { 'desktop' }
        if ($Scenario -eq "$global:Phase-$target") {
            if ($isCore) { return ' M dashboard/package.json' }
            return ' M src-tauri/Cargo.toml'
        }
        return
    }
    if ($args -contains 'archive') {
        $global:Commands.Add(@($args))
        $out = $args[[Array]::IndexOf($args, '-o') + 1]
        [IO.File]::WriteAllText($out, 'source-archive')
        return
    }
    throw "Unexpected git command: $args"
}
function node {
    $global:LASTEXITCODE = 0
    $global:Commands.Add(@($args))
    if ($args[0] -eq 'scripts/resolve-build-source.mjs') {
        New-Item -ItemType Directory -Path (Split-Path $args[1]) -Force | Out-Null
        @{ sourceDir = (Join-Path $Root 'core'); sourceCommit = ('a' * 40); sourceRef = 'master'; sourceRepoUrl = 'https://github.com/Hzllo/AstrBot.git'; coreVersion = '4.30.4'; buildEnvironment = $env:HAULBOT_BUILD_ENV } | ConvertTo-Json | Set-Content $args[1]
    }
}
function pnpm {
    $global:LASTEXITCODE = 0
    $global:Commands.Add(@($args))
    if ($args[0] -eq 'run') {
        $global:Phase = 'prepare'
        if ($Scenario -eq 'command-failure') { $global:LASTEXITCODE = 9 }
    } else {
        $global:Phase = 'compile'
        $bundle = Join-Path $Root 'src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis'
        New-Item -ItemType Directory -Path $bundle -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $bundle 'HaulBot.exe'), 'installer')
    }
}
function python {
    $global:LASTEXITCODE = 0
    $global:Commands.Add(@($args))
}
function cargo {
    $global:LASTEXITCODE = 0
    $global:Commands.Add(@($args))
}
$scriptPath = Join-Path $Root 'scripts/build-windows-x64.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw ($errors | Out-String) }
$guard = $ast.Find({ param($item) $item -is [Management.Automation.Language.IfStatementAst] -and $item.Extent.Text.Contains('$IsWindows') }, $true)
if ($null -eq $guard) { throw 'Expected platform guard was not found.' }
$source = [IO.File]::ReadAllText($scriptPath)
$source = $source.Remove($guard.Extent.StartOffset, $guard.Extent.EndOffset - $guard.Extent.StartOffset)
[IO.File]::WriteAllText($scriptPath, $source)
try {
    & $scriptPath
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    ConvertTo-Json -Depth 5 -InputObject $global:Commands.ToArray() | Set-Content (Join-Path $Root 'commands.json')
}
`;
      const harnessPath = path.join(root, 'harness.ps1');
      await writeFile(harnessPath, harness);
      const result = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-File', harnessPath, root, scenario], {
        env: { ...process.env, HAULBOT_BUILD_ENV: scenario === 'test-success' ? 'test' : 'prod', PYTHON: 'python' }, encoding: 'utf8',
      });
      if (scenario.endsWith('success')) {
        assert.equal(result.status, 0, result.stderr);
        const commands = JSON.parse(await readFile(path.join(root, 'commands.json'), 'utf8'));
        assert.ok(commands.some(args => args.includes('--locked') && args.includes('nsis')));
        assert.ok(commands.some(args => args.includes('scripts/ci/backend-smoke-test.mjs')));
        assert.ok(commands.some(args => args.includes('launch_plan::tests::employee') && args.includes('--locked')));
        assert.ok(commands.some(args => args.includes('launch_plan::tests::official_knowledge_base') && args.includes('--locked')));
        const archives = commands.filter(args => args.includes('archive'));
        assert.equal(archives.length, 2);
        assert.equal(archives[0].at(-1), 'a'.repeat(40));
        assert.equal(archives[1].at(-1), 'b'.repeat(40));
        const suffix = scenario === 'test-success' ? '_test' : '';
        const installer = `dist/HaulBot_4.30.4_build2${suffix}_windows_x64_setup.exe`;
        assert.equal(await readFile(path.join(root, installer), 'utf8'), 'installer');
        assert.match(await readFile(path.join(root, `${installer}.sha256`), 'utf8'), /^[0-9a-f]{64}  HaulBot_/);
        await readFile(path.join(root, `dist/HaulBot-core-source${suffix}.zip`));
        await readFile(path.join(root, `dist/HaulBot-desktop-source${suffix}.zip`));
      } else {
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, scenario === 'command-failure' ? /Command failed: pnpm/ : new RegExp(`${scenario.endsWith('core') ? 'Core' : 'Desktop'} source changed during packaging`));
        if (scenario !== 'command-failure') {
          const commit = (scenario.endsWith('core') ? 'a' : 'b').repeat(40);
          assert.match(result.stderr, new RegExp(`Expected commit: ${commit}`));
          assert.match(result.stderr, new RegExp(`Actual commit: ${commit}`));
          assert.match(result.stderr, scenario.endsWith('core') ? /dashboard\/package\.json/ : /src-tauri\/Cargo\.toml/);
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
