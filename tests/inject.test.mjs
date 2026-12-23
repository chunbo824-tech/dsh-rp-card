import test from 'node:test';
import assert from 'node:assert/strict';
import { missingHostReason, parseHostChild, resolveCurrentHost, runHostChild } from './helpers/host-runtime.mjs';

// 使用当前 DSH Desktop 自带的 Cordis（而不是 npm 全局旧版 dsh 的 Cordis）。
// 找不到宿主时明确标记跳过，不再用 process.exit(0) 静默通过。
const host = resolveCurrentHost();
const skip = host ? false : missingHostReason();
const EXPECTED_REGISTERED = [
  'command:card-build', 'command:card-review', 'prompt:rp-card-workflow',
  'tool:card_avatar', 'tool:card_build', 'tool:card_evaluate', 'tool:card_library',
  'tool:card_platform', 'tool:card_review', 'tool:image_asset', 'tool:local_test', 'tool:trigger_check',
].sort();

test('当前宿主 Cordis：插件先于服务加载，待服务就绪后再注册', { skip }, () => {
  const result = runHostChild('timing');
  const data = parseHostChild(result, 'timing');
  assert.equal(data.ok, true);
  assert.deepEqual(data.registered, EXPECTED_REGISTERED, '服务就绪后应完成全部注册');
  assert.equal(data.waitingNotices.length, 3, '三个尚未就绪的服务应各提示一次');
});

test('当前宿主 Cordis：单个工具注册失败只停用该项并记录警告，其余能力继续注册', { skip }, () => {
  const result = runHostChild('failure');
  const data = parseHostChild(result, 'failure');
  assert.equal(data.ok, true);
  assert.equal(data.toolCalls, 9, '所有九个工具注册都应被尝试');
  assert.ok(!data.registered.includes('tool:card_build'), '失败的工具不应出现在已注册清单里');
  assert.ok(data.registered.includes('command:card-build'), '命令注册不应被工具注册失败阻断');
  assert.ok(data.registered.includes('prompt:rp-card-workflow'), '系统提示词注册不应被工具注册失败阻断');
  assert.equal(data.registered.length, EXPECTED_REGISTERED.length - 1, '除失败的工具外其余注册都应成功');
  assert.equal(data.warnings.length, 1, '注册失败应只写一条警告日志');
});
