import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

// 1. files 必须覆盖 lib 下的子目录（1.6.0–1.6.2 曾漏掉 lib/library，导致装上去加载失败）
const coversLib = pkg.files.some((f) => f === 'lib/**' || f === 'lib/library/**' || f === 'lib');
assert.ok(coversLib, 'files 必须包含 lib/**，否则 lib/library 不会被打包');

// 2. 源码里确实有这些文件
assert.ok(fs.existsSync(path.join(root, 'lib/library/index.js')), 'lib/library/index.js 应存在');
assert.ok(fs.existsSync(path.join(root, 'lib/library/tool.js')), 'lib/library/tool.js 应存在');

// 3. index.js 引用了 library 模块时，必须保证它会被打包
const idx = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
if (idx.includes('./lib/library/')) {
  assert.ok(coversLib, 'index.js 引用 lib/library，files 必须覆盖它');
}

// 4. 规范文件也要随包分发
const coversDocs = pkg.files.some((f) => f === 'docs/**' || f === 'docs/supplements/**');
assert.ok(coversDocs, 'files 必须包含 docs/**');
assert.ok(fs.existsSync(path.join(root, 'docs/supplements/资料库.md')), '资料库.md 应存在');

// 5. 本地 viewer 也必须随包分发；lib/viewer-server.js 会按 plugin/viewer 读静态文件
const coversViewer = pkg.files.some((f) => f === 'viewer/**' || f === 'viewer');
assert.ok(coversViewer, 'files 必须包含 viewer/**，否则本地 viewer 在 npm 包里 404');
assert.ok(fs.existsSync(path.join(root, 'viewer/index.html')), 'viewer/index.html 应存在');
assert.ok(fs.existsSync(path.join(root, 'viewer/app.js')), 'viewer/app.js 应存在');

// 6. package.json 里发布的 scripts 入口必须真的有对应文件并被打包
if (pkg.scripts && pkg.scripts['preflight:host']) {
  const coversPreflight = pkg.files.some((f) => f === 'scripts/host-preflight.mjs' || f === 'scripts/**' || f === 'scripts');
  assert.ok(coversPreflight, 'files 必须包含 scripts/host-preflight.mjs，否则安装后 npm run preflight:host 找不到文件');
  assert.ok(fs.existsSync(path.join(root, 'scripts/host-preflight.mjs')), 'scripts/host-preflight.mjs 应存在');
  assert.equal(typeof pkg.engines?.dsh, 'string', '兼容性预检依赖 package.json 的 engines.dsh 声明');
}

console.log('package files tests passed');
