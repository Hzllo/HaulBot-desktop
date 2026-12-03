import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findMachOBinaries } from './find-macho.mjs';

const thin = ({ bits = 64, little = true, executable = false } = {}) => {
  const bytes = Buffer.alloc(bits === 64 ? 32 : 28);
  const write = (value, offset) => little ? bytes.writeUInt32LE(value, offset) : bytes.writeUInt32BE(value, offset);
  write(bits === 64 ? 0xfeedfacf : 0xfeedface, 0);
  write(executable ? 2 : 6, 12);
  return bytes;
};

const fat = ({ bits, little, slices }) => {
  const stride = bits === 64 ? 32 : 20;
  const bytes = Buffer.alloc(8 + slices.length * stride + slices.reduce((size, slice) => size + slice.length, 0));
  const write32 = (value, offset) => little ? bytes.writeUInt32LE(value, offset) : bytes.writeUInt32BE(value, offset);
  const writeOffset = (value, offset) => bits === 64
    ? (little ? bytes.writeBigUInt64LE(BigInt(value), offset) : bytes.writeBigUInt64BE(BigInt(value), offset))
    : write32(value, offset);
  write32(bits === 64 ? 0xcafebabf : 0xcafebabe, 0);
  write32(slices.length, 4);
  let offset = 8 + slices.length * stride;
  for (const [index, slice] of slices.entries()) {
    writeOffset(offset, 8 + index * stride + 8);
    writeOffset(slice.length, 8 + index * stride + (bits === 64 ? 16 : 12));
    slice.copy(bytes, offset);
    offset += slice.length;
  }
  return bytes;
};

test('discovers extensionless thin and universal Mach-O files in either byte order without following symlinks', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-macho-'));
  try {
    const expected = [];
    for (const bits of [32, 64]) {
      for (const little of [false, true]) {
        for (const universal of [false, true]) {
          const filename = path.join(root, `${bits}-${little}-${universal}`);
          await writeFile(filename, universal
            ? fat({ bits, little, slices: [thin(), thin({ bits, little, executable: true })] })
            : thin({ bits, little, executable: true }));
          expected.push({ path: filename, executable: true });
        }
      }
    }
    const library = path.join(root, 'nested', 'library with\nnewline.dylib');
    await mkdir(path.dirname(library));
    await writeFile(library, fat({ bits: 64, little: false, slices: [thin(), thin({ little: false })] }));
    expected.push({ path: library, executable: false });
    await writeFile(path.join(root, 'text'), 'not a binary');
    await writeFile(path.join(root, 'java.class'), Buffer.from('cafebabe0000003d', 'hex'));
    await writeFile(path.join(root, 'truncated'), thin().subarray(0, 10));
    if (process.platform !== 'win32') {
      await symlink(path.join(root, '64-true-false'), path.join(root, 'binary-link'));
      await symlink(path.dirname(library), path.join(root, 'directory-link'));
    }
    const actual = await findMachOBinaries(root);
    assert.deepEqual(actual.sort((a, b) => a.path.localeCompare(b.path)), expected.sort((a, b) => a.path.localeCompare(b.path)));
    const cli = spawnSync(process.execPath, [fileURLToPath(new URL('./find-macho.mjs', import.meta.url)), root], { encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    assert.ok(cli.stdout.includes(`${library}\0`));
    assert.equal(cli.stdout.split('\0').length, expected.length * 2 + 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('nested signing uses one discovery process and retains executable entitlements and command failures', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot-codesign-'));
  try {
    const target = path.join(root, 'bundle');
    const tools = path.join(root, 'tools');
    await mkdir(target);
    await mkdir(tools);
    const executable = path.join(target, 'extensionless executable');
    const library = path.join(target, 'library.dylib');
    await writeFile(executable, thin({ executable: true }));
    await writeFile(library, thin());
    await writeFile(path.join(target, 'ordinary.txt'), 'plain text');
    const entitlements = path.join(root, 'entitlements.plist');
    await writeFile(entitlements, '<plist/>');
    const nodeLog = path.join(root, 'node.log');
    const signLog = path.join(root, 'sign.log');
    const scripts = {
      node: '#!/bin/sh\nprintf "scan\\n" >> "$NODE_LOG"\nexec "$REAL_NODE" "$@"\n',
      file: '#!/bin/sh\nexit 99\n',
      codesign: `#!${process.execPath}\nconst fs = require('node:fs');\nfs.appendFileSync(process.env.SIGN_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');\nprocess.exit(Number(process.env.SIGN_FAIL || 0));\n`,
    };
    for (const [name, content] of Object.entries(scripts)) {
      await writeFile(path.join(tools, name), content);
      await chmod(path.join(tools, name), 0o755);
    }
    const env = { ...process.env, PATH: `${tools}${path.delimiter}${process.env.PATH}`, REAL_NODE: process.execPath, NODE_LOG: nodeLog, SIGN_LOG: signLog, APPLE_SIGNING_IDENTITY: '-', SIGN_FAIL: '' };
    const script = fileURLToPath(new URL('./codesign-macos-nested.sh', import.meta.url));
    const result = spawnSync('bash', [script, target, entitlements], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await readFile(nodeLog, 'utf8'), 'scan\n');
    const calls = (await readFile(signLog, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(calls.length, 2);
    for (const args of calls) {
      assert.deepEqual(args.slice(0, 5), ['--force', '--options', 'runtime', '--sign', '-']);
      assert.equal(args.includes('--entitlements'), args.at(-1) === executable);
      if (args.at(-1) === executable) assert.ok(args.includes(entitlements));
    }
    const failure = spawnSync('bash', [script, target, entitlements], { env: { ...env, SIGN_FAIL: '42' }, encoding: 'utf8' });
    assert.equal(failure.status, 42);
    await symlink(target, path.join(root, 'linked-bundle'));
    const rejected = spawnSync('bash', [script, path.join(root, 'linked-bundle')], { env, encoding: 'utf8' });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /Mach-O discovery failed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
