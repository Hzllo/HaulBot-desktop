import path from 'node:path';
import { finalizeFeishuRuntimeManifest } from './feishu-runtime.mjs';

await finalizeFeishuRuntimeManifest(path.resolve('resources/backend'));
