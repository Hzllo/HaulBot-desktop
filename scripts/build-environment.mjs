import fs from 'node:fs';
import path from 'node:path';

const authServicePath = 'astrbot/dashboard/services/auth_service.py';

export const resolveBuildEnvironment = (env = process.env) => {
  const name = env.HAULBOT_BUILD_ENV ?? 'prod';
  if (!['prod', 'test'].includes(name)) {
    throw new Error('HAULBOT_BUILD_ENV must be prod or test.');
  }
  const urls = {};
  if (name === 'test') {
    for (const [constant, variable] of Object.entries({
      TMS_API_BASE_URL: 'HAULBOT_TEST_TMS_BASE_URL',
      DATA_API_BASE_URL: 'HAULBOT_TEST_DATA_BASE_URL',
    })) {
      const value = env[variable];
      if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`${variable} is required for test packaging.`);
      }
      let url;
      try { url = new URL(value); } catch { /* Report the variable, never its value. */ }
      if (!/^https?:\/\//.test(value) || /[\s\u0000-\u001f\u007f\\?#]/.test(value) ||
          !url?.hostname || url.username || url.password) {
        throw new Error(`${variable} must be an absolute HTTP(S) URL without credentials, query, fragment or whitespace.`);
      }
      urls[constant] = url.href.replace(/\/+$/, '');
    }
    urls.TMS_MCP_BASE_URL = 'https://data.test.haulgonb.com';
  }
  return { name, urls };
};

export const applyBuildEnvironment = ({ sourceDir, appDir, environment = resolveBuildEnvironment() }) => {
  const source = path.join(sourceDir, authServicePath);
  const target = path.join(appDir, authServicePath);
  // Older production Core refs need no environment injection.
  if (environment.name === 'prod' && !fs.existsSync(source)) return;
  const sourceStat = fs.statSync(source);
  const targetStat = fs.statSync(target);
  if (fs.realpathSync(target) !== path.join(fs.realpathSync(appDir), authServicePath) ||
      (sourceStat.dev === targetStat.dev && sourceStat.ino === targetStat.ino)) {
    throw new Error('Build environment injection requires an isolated Core copy.');
  }
  // Always start from the selected checkout, including when a staging directory is reused.
  let content = fs.readFileSync(source, 'utf8');
  for (const [constant, value] of Object.entries(environment.urls)) {
    const assignment = new RegExp(`^${constant}[ \\t]*=[ \\t]*(?:"[^"\\r\\n]*"|'[^'\\r\\n]*')[ \\t]*(?=\\r?$)`, 'gm');
    if ([...content.matchAll(assignment)].length !== 1) {
      throw new Error(`Core auth_service.py must define exactly one ${constant} string constant.`);
    }
    content = content.replace(assignment, () => `${constant} = ${JSON.stringify(value)}`);
  }
  fs.writeFileSync(target, content);
};
