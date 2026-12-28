import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingHostReason, parseHostChild, resolveCurrentHost, runHostChild } from './helpers/host-runtime.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const EXPECTED_TOOLS = [
  'card_avatar', 'card_build', 'card_evaluate', 'card_library', 'card_platform',
  'card_review', 'image_asset', 'local_test', 'trigger_check',
].sort();
const EXPECTED_COMMANDS = ['card-build', 'card-review'].sort();

const host = resolveCurrentHost();
const skip = host ? false : missingHostReason();

test('package.json 的 engines.dsh 同时声明已验证的下界与 0.5.0 的上界', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(typeof manifest.engines?.dsh, 'string');
  assert.ok(manifest.engines.dsh.trim().length > 0);
  assert.notEqual(manifest.engines.dsh.trim(), '*');
  assert.match(manifest.engines.dsh, /\d+\.\d+\.\d+/, 'engines.dsh 应是具体 semver 范围');
  assert.match(manifest.engines.dsh, />=\s*0\.3\.0-rc\.4\b/, '下界应包含已核对兼容的 0.3.0-rc.4');
  assert.match(manifest.engines.dsh, /<\s*0\.5\.0-0\b/, '上界应排除 0.5.0 的全部预发布与正式版');
});

test('当前 DSH 宿主冒烟：真实服务加载插件、版本门控放行、注册与卸载干净', { skip }, () => {
  const result = runHostChild('smoke');
  const data = parseHostChild(result, 'smoke');
  assert.equal(data.ok, true);
  assert.deepEqual(data.tools, EXPECTED_TOOLS, '真实 tools 服务里的工具清单不符');
  assert.deepEqual(data.commands, EXPECTED_COMMANDS, '真实 commands 服务里的命令清单不符');
  assert.ok(data.promptSections.includes('rp-card-workflow'), '真实 systemPrompt 里缺少 rp-card-workflow 段');
  assert.deepEqual(data.warnings, [], '真实宿主加载插件时不应出现警告或错误日志');
  assert.ok(data.dshVersion && data.cordisVersion, '应报告宿主与 Cordis 版本');
  assert.ok(data.bounds.includes('0.3.0-rc.4:allow'), '版本边界应放行 0.3.0-rc.4');
  assert.ok(data.bounds.includes('0.3.0-rc.6:allow'), '版本边界应放行后续 0.3.x 更新');
  assert.ok(data.bounds.includes('0.4.0-rc.1:allow'), '版本边界应放行已验证的 0.4.0-rc.1');
  assert.ok(data.bounds.includes('0.4.0:allow'), '版本边界应放行 0.4.0 正式版');
  assert.ok(data.bounds.includes('0.5.0-alpha.1:refuse'), '版本边界应拒绝 0.5.0 的预发布版');
  assert.ok(data.bounds.includes('0.5.0:refuse'), '版本边界应拒绝 0.5.0 正式版');
});
