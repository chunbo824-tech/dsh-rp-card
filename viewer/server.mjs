import path from 'node:path';
import { startLocalTest } from '../lib/local-test.js';

const out = process.env.TRIGGER_CHECK_OUT || process.cwd();
const file = process.env.LOCAL_TEST_FILE || '';
const mode = process.env.LOCAL_TEST_MODE || '';
const backend = process.env.LOCAL_TEST_BACKEND || '';
const apiEndpoint = process.env.LOCAL_TEST_API_ENDPOINT || '';
const { url } = await startLocalTest({ out, file, mode, backend, apiEndpoint });
console.log(`local test ${url}`);
