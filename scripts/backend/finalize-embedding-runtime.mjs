import path from 'node:path';
import { finalizeEmbeddingRuntimeManifest } from './embedding-runtime.mjs';

await finalizeEmbeddingRuntimeManifest(path.resolve('resources/backend'));
