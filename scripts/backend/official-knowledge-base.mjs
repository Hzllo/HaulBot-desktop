import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

import { requiredRuntimeRelativePath } from './runtime-manifest.mjs';

export const OFFICIAL_DOCUMENTS_PATH = 'app/astrbot/core/knowledge_base/official_documents';
const sourceDocumentsPath = 'astrbot/core/knowledge_base/official_documents';

const collectDocuments = async (root, relative = '') => {
  const full = path.join(root, relative);
  const metadata = await lstat(full);
  if (metadata.isSymbolicLink()) throw new Error(`Official knowledge-base contains a symlink: ${full}`);
  if (metadata.isDirectory()) {
    const files = [];
    for (const name of (await readdir(full)).sort()) {
      files.push(...await collectDocuments(root, relative ? `${relative}/${name}` : name));
    }
    return files;
  }
  if (!metadata.isFile()) throw new Error(`Official knowledge-base document is not a regular file: ${full}`);
  return [{ path: relative, sha256: createHash('sha256').update(await readFile(full)).digest('hex') }];
};

const documentInventory = async (root, relativeRoot) => {
  let directory = root;
  for (const segment of relativeRoot.split('/')) {
    directory = path.join(directory, segment);
    const metadata = await lstat(directory);
    if (metadata.isSymbolicLink()) throw new Error(`Official knowledge-base contains a symlink: ${directory}`);
    if (!metadata.isDirectory()) throw new Error(`Official knowledge-base directory is not a directory: ${directory}`);
  }
  return collectDocuments(directory);
};

export const validateOfficialKnowledgeBase = async (backendDir, manifest) => {
  if (manifest?.name !== '官方知识库' || manifest.path !== OFFICIAL_DOCUMENTS_PATH || !Array.isArray(manifest.files) || !manifest.files.length) {
    throw new Error('Missing or invalid official knowledge-base attestation');
  }
  const expected = new Map();
  for (const file of manifest.files) {
    const relative = requiredRuntimeRelativePath(file?.path, 'officialKnowledgeBase.files[].path');
    if (relative !== file.path || relative.includes('\\') || expected.has(relative) || !/^[0-9a-f]{64}$/.test(file.sha256)) {
      throw new Error(`Invalid official knowledge-base file: ${relative}`);
    }
    expected.set(relative, file.sha256);
  }
  const actual = await documentInventory(backendDir, OFFICIAL_DOCUMENTS_PATH);
  if (actual.length !== expected.size || actual.some((file) => !expected.has(file.path))) {
    throw new Error('Official knowledge-base file inventory mismatch');
  }
  for (const file of actual) {
    if (file.sha256 !== expected.get(file.path)) throw new Error(`Official knowledge-base digest mismatch: ${file.path}`);
  }
};

export const prepareOfficialKnowledgeBase = async ({ sourceDir, backendDir }) => {
  const manifest = {
    name: '官方知识库',
    path: OFFICIAL_DOCUMENTS_PATH,
    files: await documentInventory(sourceDir, sourceDocumentsPath),
  };
  await validateOfficialKnowledgeBase(backendDir, manifest);
  return manifest;
};
