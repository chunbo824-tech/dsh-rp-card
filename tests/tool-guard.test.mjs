import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  evaluateCommand, evaluateWrite, evaluateToolCall, loadAllowlist, resolveAllowlist, SCRIPT_SUFFIX,
} from '../lib/tool-guard.js';

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const allowScripts = ['tests/cli.test.mjs', 'viewer/server.mjs', 'viewer/wait-output.mjs'];
const allowSet = resolveAllowlist(allowScripts, pluginRoot);
const opts = { allowlist: allowSet, baseDir: pluginRoot };

test('内联代码一律拒绝：node -e / --eval / -p、python -c / -', () => {
  for (const cmd of [
    'node -e "console.log(1)"',
    'node --eval "require(\'fs\')"',
    'node -p "1+1"',
    'python -c "import json"',
    'python3 -c "print(1)"',
    'py -c "print(1)"',
    'python -',
  ]) {
    assert.ok(evaluateCommand(cmd, opts), cmd + ' 应被拒绝');
  }
});

test('嵌套 shell 内联与包运行器被拒绝', () => {
  for (const cmd of [
    'powershell -Command "Get-Content a.json"',
    'pwsh -c "Get-Content a.json"',
    'npx tsx audit.mjs',
    'npm exec -- node audit.mjs',
  ]) {
    assert.ok(evaluateCommand(cmd, opts), cmd + ' 应被拒绝');
  }
});

test('已登记的脚本入口放行', () => {
  for (const cmd of [
    'node tests/cli.test.mjs',
    'node viewer/server.mjs',
    'node --test tests/cli.test.mjs',
  ]) {
    assert.equal(evaluateCommand(cmd, opts), undefined, cmd + ' 应放行');
  }
});

test('未登记的脚本被拒绝，路径穿越解析到登记文件则放行', () => {
  assert.ok(evaluateCommand('node audit.mjs', opts), '未登记脚本应拒绝');
  assert.ok(evaluateCommand('node ../outside/check.js', opts), '目录外脚本应拒绝');
  assert.equal(evaluateCommand('node tests/../tests/cli.test.mjs', opts), undefined, '规范化后属于登记文件应放行');
});

test('普通命令不受影响', () => {
  for (const cmd of ['Get-ChildItem', 'git status', 'npm test', 'Write-Output "hi"']) {
    assert.equal(evaluateCommand(cmd, opts), undefined, cmd + ' 应放行');
  }
});

test('write：新建脚本被拒绝，普通文件与已有脚本放行', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-write-'));
  const existing = path.join(tmp, 'old.js');
  fs.writeFileSync(existing, 'x');
  assert.ok(evaluateWrite(path.join(tmp, 'audit.mjs'), { baseDir: tmp }), '新建 .mjs 应拒绝');
  assert.ok(evaluateWrite(path.join(tmp, 'check.py'), { baseDir: tmp }), '新建 .py 应拒绝');
  assert.equal(evaluateWrite(path.join(tmp, 'report.json'), { baseDir: tmp }), undefined, '报告 JSON 应放行');
  assert.equal(evaluateWrite(existing, { baseDir: tmp }), undefined, '已有脚本允许编辑');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('标准业务工具不受影响', () => {
  for (const name of ['card_review', 'card_build', 'card_library', 'read', 'grep', 'edit']) {
    assert.equal(evaluateToolCall({ name, arguments: {} }, opts), undefined, name + ' 应放行');
  }
  assert.ok(evaluateToolCall({ name: 'pwsh', arguments: { command: 'node -e "x"' } }, opts), 'pwsh 内联应拒绝');
});

test('白名单文件可读且包含真实脚本', () => {
  const file = path.join(pluginRoot, 'lib', 'guard-allowlist.json');
  const scripts = loadAllowlist(file);
  assert.ok(scripts.length > 0, '白名单不应为空');
  for (const s of scripts) {
    assert.ok(fs.existsSync(path.join(pluginRoot, s)), `白名单里的 ${s} 必须真实存在`);
    assert.ok(SCRIPT_SUFFIX.test(s), `${s} 必须是脚本文件`);
  }
});
