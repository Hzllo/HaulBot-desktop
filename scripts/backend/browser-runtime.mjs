import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const prepareBrowserRuntime = ({ backendDir, nodePath, platform = process.platform, run = spawnSync }) => {
  const started = Date.now();
  const cwd = path.join(backendDir, 'app/astrbot/builtin_stars/haulbot_browser');
  if (!nodePath) throw new Error('[browser-runtime] Missing bundled Node for Playwright.');
  if (!existsSync(path.join(cwd, 'package-lock.json'))) {
    throw new Error('[browser-runtime] Select a Core commit containing haulbot_browser/package-lock.json.');
  }
  if (!existsSync(path.join(cwd, 'worker.mjs'))) {
    throw new Error('[browser-runtime] Select a Core commit containing haulbot_browser/worker.mjs.');
  }
  const { dependencies } = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  const checked = (label, program, args) => {
    const result = run(program, args, { cwd, encoding: 'utf8', windowsHide: true });
    if (result.error || result.status !== 0) {
      throw new Error(`[browser-runtime] ${label} failed (${result.error?.code ?? result.status ?? result.signal}).`);
    }
    return result.stdout.trim();
  };

  // Use the lockfile and npm's integrity-checked cache, without package scripts or .bin links.
  const args = ['ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--no-bin-links', '--prefer-offline'];
  if (platform === 'win32') checked('npm ci', 'cmd.exe', ['/d', '/c', 'npm.cmd', ...args]);
  else checked('npm ci', 'npm', args);

  const cli = checked('Playwright CLI', nodePath, ['node_modules/@playwright/cli/playwright-cli.js', '--version']);
  const sdk = checked('Playwright SDK', nodePath, ['-e',
    "require('./node_modules/playwright').chromium.name(); console.log(require('./node_modules/playwright/package.json').version);",
  ]);
  checked('browser worker', nodePath, ['--check', 'worker.mjs']);
  if (cli !== dependencies['@playwright/cli'] || sdk !== dependencies.playwright) {
    throw new Error('[browser-runtime] Playwright CLI or SDK version does not match the Core plugin.');
  }
  console.log(`[browser-runtime] verified Playwright CLI ${cli}, SDK ${sdk} elapsed_ms=${Date.now() - started}`);
};
