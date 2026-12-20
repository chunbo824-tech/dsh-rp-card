import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateStage, validateBundle } from './stage-validation.js';
import { withNativeOpening } from './fengyue-format.js';

const writing = {
  title: '雪夜', ppt: '山神庙的雪夜故事。\n【时间地点】\n时间：雪夜\n地点：山神庙\n【角色信息】\n记录在场人物。\n【记忆区】\n记录事件。\n【行动建议】\n提供建议。', ptx: '以下为玩家输入：',
  post_text: '玩家输入已结束。\n保持叙事连贯。', opening_statement: '风雪渐紧。',
  wb: [{ group: '地点', key: '_or_山神庙', match_type: 2, key_region: 6,
    value_region: 1, enable: true, value: '山神庙坐落在山路旁。' }]
};
test('stage ownership and opening modes', () => {
  assert(validateStage('chat', { ...writing, built_in_css: '.x{}' }).some(i => i.severity === 'error'));
  assert(validateStage('writing', { ...writing, opening_statement: '' }).some(i => i.severity === 'error'));
  assert(!validateStage('writing', { ...writing, opening_statement: '', opening_mode: 'initializer' }).some(i => i.severity === 'error'));
  assert(validateBundle({ writing: { opening_mode: 'initializer' }, profile: { desc: '文字' } }).some(i => i.severity === 'error'));
  assert.deepEqual(withNativeOpening({ opening_statement: '开场' }), { open_st: '开场' });
});
test('bundle approval and owned field assembly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-workflow-'));
  process.env.RP_CARD_DATA_DIR = dir;
  const w = await import('./workflow.js');
  try {
    const { id } = w.createProject('雪夜');
    const a = w.deliver(id, 'writing', writing);
    assert(a.accepted, JSON.stringify(a.issues));
    const b = w.deliver(id, 'profile', { desc: '<html><body>档案</body></html>' });
    const c = w.deliver(id, 'chat', { built_in_css: '.x{color:white}' });
    assert(b.accepted); assert(c.accepted);
    assert.throws(() => w.assemble(id));
    w.approveBundle(id, { writing: a.revision, profile: b.revision, chat: c.revision });
    const card = w.assemble(id);
    assert.equal(card.open_st, writing.opening_statement);
    assert.equal(card.desc, '<html><body>档案</body></html>');
    assert.equal(card.built_in_css, '.x{color:white}');
    w.deliver(id, 'writing', { ...writing, title: '雪夜续' });
    assert.throws(() => w.assemble(id));
    assert.throws(() => w.approveBundle(id, { profile: b.revision }));
  } finally {
    for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
    fs.rmdirSync(dir);
    delete process.env.RP_CARD_DATA_DIR;
  }
});
