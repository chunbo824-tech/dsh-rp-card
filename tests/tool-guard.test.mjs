import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  evaluateCommand, evaluateWrite, evaluateToolCall, loadAllowlist, resolveAllowlist, SCRIPT_SUFFIX, ruleCodeOf,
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

const EXPORT_PATH = 'C:\\\\Users\\\\hp\\\\Downloads\\\\作品-📜上古卷轴5：从⛓️奴漫城⛓️开始-20261205-172423.json';

test('P1：受保护导出件 + 读取 + JSON 解析同条命令才拒绝', () => {
  assert.ok(evaluateCommand(`[System.IO.File]::ReadAllText("${EXPORT_PATH}", UTF8) | ConvertFrom-Json`, opts), 'ReadAllText + ConvertFrom-Json 应拒绝');
  assert.ok(evaluateCommand(`Get-Content -LiteralPath "${EXPORT_PATH}" -Raw | ConvertFrom-Json`, opts), 'Get-Content + ConvertFrom-Json 应拒绝');
  // 只读取不解析：允许
  assert.equal(evaluateCommand(`Get-Item -LiteralPath "${EXPORT_PATH}" | Select-Object Length`, opts), undefined);
  // 普通 JSON 字符串转换：允许
  assert.equal(evaluateCommand(`'{"a":1}' | ConvertFrom-Json`, opts), undefined);
  // 非受保护配置文件：允许
  assert.equal(evaluateCommand('Get-Content ./config.json -Raw | ConvertFrom-Json', opts), undefined);
});

test('P2：here-string 生成临时脚本并执行才拒绝', () => {
  const here = "@'\nconst fs=require('fs')\n'@";
  assert.ok(evaluateCommand(`${here} | Set-Content $tmp; node $tmp`, opts), 'heredoc + 写临时文件 + node 应拒绝');
  assert.ok(evaluateCommand(`${here} | Set-Content check.mjs`, opts), 'heredoc 写脚本文件应拒绝');
  assert.ok(evaluateCommand(`${here} | Out-File run.py`, opts), 'heredoc 写 .py 应拒绝');
  // 生成普通报告/数据：允许
  assert.equal(evaluateCommand(`${here} | Set-Content report.md`, opts), undefined);
  assert.equal(evaluateCommand(`${here} | Out-File data.json`, opts), undefined);
});

test('规则码映射：新增 P1/P2 有独立 code，旧规则不受影响', () => {
  const here = "@'\nconst fs=require('fs')\n'@";
  const p1 = evaluateCommand(`[System.IO.File]::ReadAllText("${EXPORT_PATH}") | ConvertFrom-Json`, opts);
  const p2 = evaluateCommand(`${here} | Set-Content $tmp; node $tmp`, opts);
  assert.equal(ruleCodeOf(p1), 'protected_parse');
  assert.equal(ruleCodeOf(p2), 'heredoc_script');
  assert.equal(ruleCodeOf('拒绝执行：卡资料处理任务不允许用内联代码（node -e / -c 等）'), 'inline_script');
  assert.equal(ruleCodeOf('拒绝执行：脚本 x.js 不是登记的脚本入口。'), 'unregistered_script');
  assert.equal(ruleCodeOf(undefined), null);
});

test('P3：变量间接执行与动态求值被拒绝', () => {
  // node/python 接变量
  assert.ok(evaluateCommand('node $tmp', opts), 'node $var 应拒绝');
  assert.ok(evaluateCommand('node "$script"', opts), 'node "$var" 应拒绝');
  assert.ok(evaluateCommand('python $f', opts), 'python $var 应拒绝');
  // 调用运算符接变量
  assert.ok(evaluateCommand('& $exe', opts), '& $var 应拒绝');
  // Start-Process 拉运行时或变量
  assert.ok(evaluateCommand('Start-Process node $tmp', opts), 'Start-Process node 应拒绝');
  assert.ok(evaluateCommand('Start-Process powershell -ArgumentList "-c","x"', opts), 'Start-Process powershell 应拒绝');
  // 动态求值
  assert.ok(evaluateCommand('Invoke-Expression $code', opts), 'Invoke-Expression 应拒绝');
  assert.ok(evaluateCommand('iex $code', opts), 'iex 应拒绝');
  // 规则码
  assert.equal(ruleCodeOf(evaluateCommand('node $tmp', opts)), 'dynamic_exec');
  // 负向：不涉及运行时的变量使用、普通进程启动应放行
  assert.equal(evaluateCommand('Get-ChildItem $env:TEMP', opts), undefined);
  assert.equal(evaluateCommand('Start-Process notepad', opts), undefined);
  assert.equal(evaluateCommand('node tests/cli.test.mjs', opts), undefined);
});

test('P3 不误伤：PowerShell 变量赋值段不算命令执行', () => {
  assert.equal(evaluateCommand("$log = Join-Path $env:TEMP 'x'; Get-Content $log", opts), undefined, '赋值段应跳过');
  assert.equal(evaluateCommand('$o = $_ | ConvertFrom-Json; $o', opts), undefined, '赋值内的管道不应判成动态执行');
  assert.equal(evaluateCommand("$x=1; Write-Output $x", opts), undefined, '紧凑赋值应跳过');
  // 真动态执行仍要拦
  assert.ok(evaluateCommand("$tmp = 'x'; node $tmp", opts), '赋值后 node $var 仍应拒绝');
});
