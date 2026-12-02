import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { prepareOfficialKnowledgeBase, validateOfficialKnowledgeBase } from './official-knowledge-base.mjs';

const fixture = async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haulbot official 中文 '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceDir = path.join(root, 'source');
  const backendDir = path.join(root, 'backend');
  const sourceDocuments = path.join(sourceDir, 'astrbot/core/knowledge_base/official_documents');
  const packagedDocuments = path.join(backendDir, 'app/astrbot/core/knowledge_base/official_documents');
  await mkdir(path.join(sourceDocuments, 'nested'), { recursive: true });
  await writeFile(path.join(sourceDocuments, 'nested/manual.pdf'), 'abc');
  await writeFile(path.join(sourceDocuments, 'readme.md'), 'hello');
  await mkdir(path.dirname(packagedDocuments), { recursive: true });
  await cp(sourceDocuments, packagedDocuments, { recursive: true });
  return { root, sourceDir, backendDir, sourceDocuments, packagedDocuments };
};

test('official knowledge-base manifest records every nested source document without filtering extensions', async (t) => {
  const { sourceDir, backendDir } = await fixture(t);
  assert.deepEqual(await prepareOfficialKnowledgeBase({ sourceDir, backendDir }), {
    name: '官方知识库',
    path: 'app/astrbot/core/knowledge_base/official_documents',
    files: [
      { path: 'nested/manual.pdf', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
      { path: 'readme.md', sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824' },
    ],
  });
});

test('packaging rejects a document omitted from the selected Core source inventory', async (t) => {
  const { sourceDir, backendDir, packagedDocuments } = await fixture(t);
  await rm(path.join(packagedDocuments, 'nested/manual.pdf'));
  await assert.rejects(prepareOfficialKnowledgeBase({ sourceDir, backendDir }), /Official knowledge-base file inventory mismatch/);
});

test('resource validation rejects missing or malformed official knowledge-base attestations', async (t) => {
  const { sourceDir, backendDir } = await fixture(t);
  const manifest = await prepareOfficialKnowledgeBase({ sourceDir, backendDir });
  for (const value of [undefined, { ...manifest, name: 'other' }, { ...manifest, path: '../outside' }, { ...manifest, files: [] }]) {
    await assert.rejects(validateOfficialKnowledgeBase(backendDir, value), /Missing or invalid official knowledge-base attestation/);
  }
  for (const file of [
    { ...manifest.files[0], path: '../readme.md' },
    { ...manifest.files[0], path: '/readme.md' },
    { ...manifest.files[0], path: 'C:\\readme.md' },
    { ...manifest.files[0], path: 'nested\\manual.pdf' },
    { ...manifest.files[0], path: 'nested//manual.pdf' },
    { ...manifest.files[0], sha256: 'invalid' },
    null,
  ]) {
    await assert.rejects(validateOfficialKnowledgeBase(backendDir, { ...manifest, files: [file] }), /officialKnowledgeBase.files|Invalid official knowledge-base file/);
  }
  await assert.rejects(validateOfficialKnowledgeBase(backendDir, { ...manifest, files: [...manifest.files, manifest.files[0]] }), /Invalid official knowledge-base file/);
});

test('packaging rejects symlinked document ancestors in the Core source or packaged tree', { skip: process.platform === 'win32' }, async (t) => {
  for (const tree of ['source', 'backend']) {
    const { root, sourceDir, backendDir } = await fixture(t);
    const ancestor = tree === 'source' ? path.join(sourceDir, 'astrbot/core') : path.join(backendDir, 'app/astrbot/core');
    const outside = path.join(root, 'outside-core');
    await rename(ancestor, outside);
    await symlink(outside, ancestor, 'dir');
    await assert.rejects(prepareOfficialKnowledgeBase({ sourceDir, backendDir }), /Official knowledge-base contains a symlink/);
  }
});

test('official document validation survives relocation and rejects changed, missing or extra files', async (t) => {
  const { root, sourceDir, backendDir } = await fixture(t);
  const manifest = await prepareOfficialKnowledgeBase({ sourceDir, backendDir });
  const moved = path.join(root, 'moved backend');
  await rename(backendDir, moved);
  await validateOfficialKnowledgeBase(moved, manifest);
  const documents = path.join(moved, 'app/astrbot/core/knowledge_base/official_documents');
  await writeFile(path.join(documents, 'nested/manual.pdf'), 'changed');
  await assert.rejects(validateOfficialKnowledgeBase(moved, manifest), /Official knowledge-base digest mismatch: nested\/manual.pdf/);
  await writeFile(path.join(documents, 'nested/manual.pdf'), 'abc');
  await writeFile(path.join(documents, 'extra.txt'), 'injected');
  await assert.rejects(validateOfficialKnowledgeBase(moved, manifest), /Official knowledge-base file inventory mismatch/);
  await rm(path.join(documents, 'extra.txt'));
  await rm(path.join(documents, 'readme.md'));
  await assert.rejects(validateOfficialKnowledgeBase(moved, manifest), /Official knowledge-base file inventory mismatch/);
});

test('official document files cannot be symlinks even when the target remains inside the selected tree', { skip: process.platform === 'win32' }, async (t) => {
  for (const tree of ['source', 'backend']) {
    const { sourceDir, backendDir, sourceDocuments, packagedDocuments } = await fixture(t);
    const documents = tree === 'source' ? sourceDocuments : packagedDocuments;
    await rm(path.join(documents, 'readme.md'));
    await symlink(path.join(documents, 'nested/manual.pdf'), path.join(documents, 'readme.md'));
    await assert.rejects(prepareOfficialKnowledgeBase({ sourceDir, backendDir }), /Official knowledge-base contains a symlink/);
  }
});
