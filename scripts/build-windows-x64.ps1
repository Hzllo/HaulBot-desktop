$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Set-Location (Join-Path $PSScriptRoot '..')

if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64' -or
    [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64') {
    throw 'Build this installer on an x64 Windows machine with x64 PowerShell.'
}

function Invoke-Checked {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed: $Program $($Arguments -join ' ')"
    }
}

$desktopCommit = (Invoke-Checked git @('rev-parse', 'HEAD')).Trim()
if (Invoke-Checked git @('status', '--porcelain', '--untracked-files=normal')) {
    throw 'Commit the Desktop source before packaging.'
}

$root = (Get-Location).Path
$sourceRecord = Join-Path $root 'dist/build-source.json'
Invoke-Checked node @('scripts/resolve-build-source.mjs', $sourceRecord)
$source = Get-Content -Raw $sourceRecord | ConvertFrom-Json
if ($source.sourceCommit -notmatch '^[0-9a-f]{40}$') {
    throw 'Core resolution did not produce a full commit SHA.'
}
$env:ASTRBOT_SOURCE_DIR = $source.sourceDir
$env:ASTRBOT_SOURCE_GIT_REF = $source.sourceCommit
$env:ASTRBOT_DESKTOP_VERSION = $source.coreVersion
$env:HAULBOT_BUILD_ENV = $source.buildEnvironment
$environmentSuffix = if ($env:HAULBOT_BUILD_ENV -eq 'test') { '_test' } else { '' }
$env:ASTRBOT_DESKTOP_TARGET_ARCH = 'x64'
$env:ASTRBOT_DISABLE_METRICS = '1'
$env:ASTRBOT_DESKTOP_RELEASE_BASE_URL = 'https://github.com/Hzllo/HaulBot-desktop/releases'
$pythonBin = if ($env:PYTHON) { $env:PYTHON } else { 'python' }

if ((Get-Content -Raw package.json | ConvertFrom-Json).version -ne $source.coreVersion) {
    throw 'Sync Desktop version with the selected Core and commit before packaging.'
}

function Assert-BuildSources {
    $currentDesktopCommit = (Invoke-Checked git @('rev-parse', 'HEAD')).Trim()
    $desktopChanges = @(Invoke-Checked git @('status', '--porcelain', '--untracked-files=normal'))
    if ($currentDesktopCommit -ne $desktopCommit -or $desktopChanges.Count -gt 0) {
        throw "Desktop source changed during packaging; review and commit before rebuilding.`nExpected commit: $desktopCommit`nActual commit: $currentDesktopCommit`nGit status:`n$($desktopChanges -join "`n")"
    }
    $currentCoreCommit = (Invoke-Checked git @('-C', $source.sourceDir, 'rev-parse', 'HEAD')).Trim()
    $coreChanges = @(Invoke-Checked git @('-C', $source.sourceDir, 'status', '--porcelain', '--untracked-files=normal'))
    if ($currentCoreCommit -ne $source.sourceCommit -or $coreChanges.Count -gt 0) {
        throw "Core source changed during packaging; review and commit before rebuilding.`nExpected commit: $($source.sourceCommit)`nActual commit: $currentCoreCommit`nGit status:`n$($coreChanges -join "`n")"
    }
}

Assert-BuildSources
Invoke-Checked pnpm @('run', 'prepare:resources')
Assert-BuildSources
Invoke-Checked node @('scripts/ci/backend-smoke-test.mjs', '--label', 'haulbot-windows-x64')
$employeePlugin = Join-Path $root 'resources/backend/app/astrbot/builtin_stars/haulbot_feishu_employee'
if (Test-Path (Join-Path $employeePlugin 'worker/main.mjs')) {
    Invoke-Checked (Join-Path $employeePlugin 'runtime/node.exe') @('--test', (Join-Path $employeePlugin 'worker/main.test.mjs'))
}
Invoke-Checked cargo @('fmt', '--manifest-path', 'src-tauri/Cargo.toml', '--all', '--', '--check')
Invoke-Checked cargo @('test', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', 'launch_plan::tests::employee')
Invoke-Checked cargo @('test', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', 'launch_plan::tests::embedding')
Invoke-Checked cargo @('test', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', 'launch_plan::tests::official_knowledge_base')
$tauriConfig = Join-Path $root 'dist/tauri-build.json'
[IO.File]::WriteAllText($tauriConfig, '{"build":{"beforeBuildCommand":""}}')
Invoke-Checked pnpm @('exec', 'tauri', 'build', '--target', 'x86_64-pc-windows-msvc', '--bundles', 'nsis', '--config', $tauriConfig, '--', '--locked')
Assert-BuildSources

$installers = @(Get-ChildItem 'src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis' -Filter '*.exe' -File)
if ($installers.Count -ne 1) {
    throw 'Expected exactly one NSIS installer; clean stale build outputs before rebuilding.'
}
$artifactName = "HaulBot_$($source.coreVersion)_build2${environmentSuffix}_windows_x64_setup.exe"
$artifact = Join-Path $root "dist/$artifactName"
Copy-Item $installers[0].FullName $artifact -Force
$digest = (Get-FileHash $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText("$artifact.sha256", "$digest  $artifactName`n")
Invoke-Checked git @('-C', $source.sourceDir, 'archive', '--format=zip', '--prefix=HaulBot-core/', '-o', (Join-Path $root "dist/HaulBot-core-source${environmentSuffix}.zip"), $source.sourceCommit)
Invoke-Checked git @('archive', '--format=zip', '--prefix=HaulBot-desktop/', '-o', (Join-Path $root "dist/HaulBot-desktop-source${environmentSuffix}.zip"), $desktopCommit)
Invoke-Checked $pythonBin @('scripts/build-record.py', $artifact)
Write-Host "Created $artifact"
