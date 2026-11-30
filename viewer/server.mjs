import path from 'node:path';
import { startViewer } from '../lib/viewer-server.js';

const out = process.env.TRIGGER_CHECK_OUT || process.cwd();
const livePath = path.join(out, 'card-build', 'trigger-check', 'live.json');
const { url } = await startViewer({ livePath });
console.log(`trigger_check viewer ${url}`);
