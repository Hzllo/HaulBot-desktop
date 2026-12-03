import { lstat, open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const thinHeader = (header) => {
  if (header.length < 16) return null;
  const magic = header.readUInt32BE(0);
  if ([0xfeedface, 0xfeedfacf].includes(magic)) return { executable: header.readUInt32BE(12) === 2 };
  if ([0xcefaedfe, 0xcffaedfe].includes(magic)) return { executable: header.readUInt32LE(12) === 2 };
  return null;
};

const readHeader = async (file, position, length = 16) => {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
};

const identifyMachO = async (filename) => {
  const file = await open(filename, 'r');
  try {
    const header = await readHeader(file, 0);
    const thin = thinHeader(header);
    if (thin) return thin;
    if (header.length < 8) return null;
    const magic = header.readUInt32BE(0);
    if (![0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca].includes(magic)) return null;
    const littleEndian = magic === 0xbebafeca || magic === 0xbfbafeca;
    const fat64 = magic === 0xcafebabf || magic === 0xbfbafeca;
    const read32 = (bytes, offset) => littleEndian ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);
    const count = read32(header, 4);
    const entrySize = fat64 ? 32 : 20;
    const { size } = await file.stat();
    if (!count || 8 + count * entrySize > size) return null;
    let executable = false;
    for (let index = 0; index < count; index += 1) {
      const entry = await readHeader(file, 8 + index * entrySize, entrySize);
      const offset = fat64
        ? Number(littleEndian ? entry.readBigUInt64LE(8) : entry.readBigUInt64BE(8))
        : read32(entry, 8);
      const sliceSize = fat64
        ? Number(littleEndian ? entry.readBigUInt64LE(16) : entry.readBigUInt64BE(16))
        : read32(entry, 12);
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(sliceSize) || offset < 8 + count * entrySize || sliceSize < 16 || offset + sliceSize > size) return null;
      const slice = await readHeader(file, offset);
      const binary = thinHeader(slice);
      if (!binary && slice.subarray(0, 8).toString() !== '!<arch>\n') return null;
      executable ||= binary?.executable ?? false;
    }
    return { executable };
  } finally {
    await file.close();
  }
};

export const findMachOBinaries = async (target) => {
  if (!(await lstat(target)).isDirectory()) throw new Error(`Mach-O scan target must be a directory without a symlink: ${target}`);
  const binaries = [];
  const visit = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(filename);
      else if (entry.isFile()) {
        const binary = await identifyMachO(filename);
        if (binary) binaries.push({ path: filename, ...binary });
      }
    }
  };
  await visit(target);
  return binaries;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.argv[2]) throw new Error('Usage: node find-macho.mjs <directory>');
    for (const binary of await findMachOBinaries(process.argv[2])) {
      process.stdout.write(`${binary.path}\0${binary.executable ? '1' : '0'}\0`);
    }
  } catch (error) {
    console.error(`[codesign] Mach-O discovery failed: ${error.message}`);
    process.exitCode = 1;
  }
}
