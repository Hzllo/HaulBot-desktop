import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const digest = (value) => createHash('sha256').update(value).digest('hex');

export const treeDigest = (directory) => {
  const root = fs.realpathSync(directory);
  const hash = createHash('sha256');
  const visit = (relative) => {
    for (const name of fs.readdirSync(path.join(root, relative)).sort()) {
      const entry = path.join(relative, name);
      const file = path.join(root, entry);
      const stat = fs.lstatSync(file);
      const record = [entry.split(path.sep).join('/'), stat.mode & 0o777];
      if (stat.isSymbolicLink()) {
        const resolved = path.relative(root, fs.realpathSync(file));
        if (resolved === '..' || resolved.startsWith(`..${path.sep}`) || path.isAbsolute(resolved)) {
          throw new Error(`Build cache symlink escapes its tree: ${entry}`);
        }
        record.push('link', fs.readlinkSync(file));
      } else if (stat.isDirectory()) {
        record.push('directory');
        visit(entry);
      } else if (stat.isFile()) {
        record.push('file', digest(fs.readFileSync(file)));
      } else {
        throw new Error(`Unsupported build cache entry: ${entry}`);
      }
      hash.update(JSON.stringify(record));
      hash.update('\0');
    }
  };
  visit('');
  return hash.digest('hex');
};

export const writeRecord = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
};

export const prepareDependencyRuntime = ({ baseRuntime, target, requirements, cacheDir, policy, install }) => {
  const key = digest(JSON.stringify({
    base: treeDigest(baseRuntime), requirements: digest(fs.readFileSync(requirements)),
    policy, platform: process.platform, arch: process.arch,
  }));
  const entry = path.join(cacheDir, key);
  const receipt = path.join(entry, 'receipt.json');
  if (fs.existsSync(entry)) {
    const saved = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    if (saved.key !== key || saved.sha256 !== treeDigest(path.join(entry, 'python'))) {
      throw new Error(`Backend dependency cache is damaged: ${entry}`);
    }
    fs.cpSync(path.join(entry, 'python'), target, { recursive: true });
    console.log(`[backend-dependencies] cache hit key=${key}`);
    return;
  }
  install();
  const temporary = `${entry}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(temporary, { recursive: true });
    fs.cpSync(target, path.join(temporary, 'python'), { recursive: true });
    writeRecord(path.join(temporary, 'receipt.json'), { key, sha256: treeDigest(path.join(temporary, 'python')) });
    fs.renameSync(temporary, entry);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  console.log(`[backend-dependencies] cache stored key=${key}`);
};
