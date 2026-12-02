import path from 'node:path';
import { finalizeMemoryRuntimeManifest } from './memory-runtime.mjs';

await finalizeMemoryRuntimeManifest(path.resolve('resources/backend'));
