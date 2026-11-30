import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTurn, matchText, normalizeEntry, formatTurn, formatSubagentSeed } from '../lib/trigger-engine.js';

const card = {
  ppt: 'PPT',
  ptx: 'PTX-BASE',
  post_text: 'POST-BASE',
  wb: [
    { id: 1, key: '_or_UONE', key_region: 2, value_region: 1, value: 'VAL-U', match_type: 2 },
    { id: 2, key: '_or_PREONE', key_region: 2, value_region: 2, value: 'VAL-PRE', match_type: 2 },
    { id: 3, key: '_or_POSTONE', key_region: 2, value_region: 4, value: 'VAL-POST', match_type: 2 },
    { id: 4, key: '_or_BOTHONE', key_region: 2, value_region: 6, value: 'VAL-BOTH', match_type: 2 },
    { id: 5, key: '_or_AIONE', key_region: 4, value_region: 1, value: 'VAL-AI', match_type: 2 },
    { id: 6, key: '_or_PTX-BASE', key_region: 2, value_region: 1, value: 'VAL-PTX', match_type: 2 },
    { id: 7, key: '_or_POST-BASE', key_region: 2, value_region: 1, value: 'VAL-POSTBASE', match_type: 2 },
    { id: 8, key: '_or_VAL-PRE', key_region: 2, value_region: 1, value: 'VAL-NORECUR', match_type: 2 },
    { id: 9, key: '_and_AND1@wb@AND2', key_region: 2, value_region: 1, value: 'VAL-AND', match_type: 1 },
    { id: 10, key: 'RE-\\d+', key_region: 2, value_region: 1, value: 'VAL-RE', match_type: 3 },
  ],
};

const has = (text, marker) => new RegExp(`(^|\\n)${marker}(\\n|$)`).test(String(text ?? ''));

test('matchText：OR / AND / 正则 / match_type 兜底', () => {
  assert.equal(matchText(normalizeEntry({ key: '_or_A@wb@B', match_type: 2 }), 'B'), true);
  assert.equal(matchText(normalizeEntry({ key: '_or_A@wb@B', match_type: 2 }), 'C'), false);
  assert.equal(matchText(normalizeEntry({ key: '_and_A@wb@B', match_type: 1 }), 'A B'), true);
  assert.equal(matchText(normalizeEntry({ key: '_and_A@wb@B', match_type: 1 }), 'A'), false);
  assert.equal(matchText(normalizeEntry({ key: 'RE-\\d+', match_type: 3 }), 'RE-7'), true);
  assert.equal(matchText(normalizeEntry({ key: 'RE-\\d+', match_type: 3 }), 'RE-x'), false);
  assert.equal(matchText(normalizeEntry({ key: 'A@wb@B', match_type: 2 }), 'B'), true);
  assert.equal(matchText(normalizeEntry({ key: 'A@wb@B', match_type: 1 }), 'B'), false);
});

test('三路注入：1→system，2→pre，4→post，6→both', () => {
  const built = buildTurn({
    card,
    playerInput: 'UONE PREONE POSTONE BOTHONE AND1 AND2 RE-7',
    lastAiOutput: '',
  });

  assert.equal(has(built.system, 'VAL-U'), true);
  assert.equal(has(built.system, 'VAL-PRE'), false);
  assert.equal(has(built.system, 'VAL-POST'), false);
  assert.equal(has(built.system, 'VAL-AND'), true);
  assert.equal(has(built.system, 'VAL-RE'), true);

  assert.equal((built.user.match(/VAL-PRE/g) || []).length, 1);
  assert.equal((built.user.match(/VAL-POST/g) || []).length, 1);
  assert.equal((built.user.match(/VAL-BOTH/g) || []).length, 2, 'value_region=6 同时进 pre 与 post');

  assert.match(built.user, /PTX-BASE/);
  assert.match(built.user, /POST-BASE/);
});

test('用户扫描包含 ptx / 玩家输入 / post_text', () => {
  const built = buildTurn({
    card,
    playerInput: 'none',
    lastAiOutput: '',
  });
  assert.equal(has(built.system, 'VAL-PTX'), true);
  assert.equal(has(built.system, 'VAL-POSTBASE'), true);
});

test('AI 侧只扫上一条 AI 输出；用户输入不触发 key_region=4', () => {
  const playerTurn = buildTurn({
    card,
    playerInput: 'AIONE UONE',
    lastAiOutput: '',
  });
  assert.equal(has(playerTurn.system, 'VAL-AI'), false);
  assert.equal(has(playerTurn.system, 'VAL-U'), true);

  const aiTurn = buildTurn({
    card,
    playerInput: 'none',
    lastAiOutput: 'AIONE',
  });
  assert.equal(has(aiTurn.system, 'VAL-AI'), true);
  assert.equal(has(aiTurn.system, 'VAL-U'), false);
});

test('无递归：注入的 pre 值不在同轮扫描里', () => {
  const built = buildTurn({
    card,
    playerInput: 'PREONE',
    lastAiOutput: '',
  });
  assert.equal(has(built.system, 'VAL-NORECUR'), false);
  assert.equal(has(built.user, 'VAL-PRE'), true);
});

test('pre 块顺序：世界书 pre 在前、ptx 在后；post 块：post_text 在前、世界书 post 在后', () => {
  const built = buildTurn({
    card,
    playerInput: 'PREONE POSTONE',
    lastAiOutput: '',
  });
  assert.ok(built.user.indexOf('VAL-PRE') < built.user.indexOf('PTX-BASE'));
  assert.ok(built.user.indexOf('POST-BASE') < built.user.indexOf('VAL-POST'));
});

test('只命中一次但可注入两处（value_region=6）', () => {
  const built = buildTurn({
    card,
    playerInput: 'BOTHONE',
    lastAiOutput: '',
  });
  const hit = built.hits.find((h) => h.entry.id === 4);
  assert.ok(hit, 'BOTHONE 应命中一次');
  assert.equal(hit.matchedUser, true);
  assert.equal(hit.matchedAi, false);
  assert.equal((built.user.match(/VAL-BOTH/g) || []).length, 2);
});

test('每轮材料同时带 system 与 user；seed 声明 [测试指令] 不是玩家输入', () => {
  const built = buildTurn({
    card,
    playerInput: 'PREONE',
    lastAiOutput: '',
  });
  const turn = formatTurn(built);
  assert.match(turn, /\[系统\]/);
  assert.match(turn, /PPT/);
  assert.match(turn, /\[平台用户消息\]/);
  assert.match(turn, /PTX-BASE/);

  const seed = formatSubagentSeed(built);
  assert.match(seed, /\[测试指令\]/);
  assert.match(seed, /\[系统\]/);
  assert.match(seed, /\[平台用户消息\]/);
});

test('camelCase 平台导出也能归一化', () => {
  const e = normalizeEntry({
    key: '_or_X',
    keyRegion: 4,
    valueRegion: 2,
    matchType: 3,
    enabled: false,
    value: 'V',
  });
  assert.equal(e.key_region, 4);
  assert.equal(e.value_region, 2);
  assert.equal(e.match_type, 3);
  assert.equal(e.enable, false);
});

test('多轮窗口：AI 侧只扫最近 windowTurns 条 AI 输出', () => {
  const history = [
    { role: 'assistant', content: 'AIONE' },
    { role: 'assistant', content: 'other1' },
    { role: 'assistant', content: 'other2' },
  ];
  const inWindow = buildTurn({ card, playerInput: 'none', history, windowTurns: 3 });
  assert.equal(has(inWindow.system, 'VAL-AI'), true);
  assert.equal(inWindow.window.messages, 3);

  const outWindow = buildTurn({ card, playerInput: 'none', history, windowTurns: 2 });
  assert.equal(has(outWindow.system, 'VAL-AI'), false);
  assert.equal(outWindow.window.messages, 2);
});

test('lastAiOutput 仍可作为单轮快捷入口', () => {
  const built = buildTurn({ card, playerInput: 'none', lastAiOutput: 'AIONE' });
  assert.equal(has(built.system, 'VAL-AI'), true);
  assert.equal(built.window.messages, 1);
});

test('regex 走 RE2 兼容层：不支持的前瞻不命中并给出警告', () => {
  const regexCard = {
    ppt: 'P',
    ptx: '',
    post_text: '',
    wb: [
      { id: 1, key: 'RX40(?=X)', key_region: 2, value_region: 1, value: 'BAD', match_type: 3 },
      { id: 2, key: 'RX\\d+', key_region: 2, value_region: 1, value: 'OK', match_type: 3 },
    ],
  };
  const built = buildTurn({ card: regexCard, playerInput: 'RX123 RX40X' });
  assert.equal(built.hits.some((h) => h.entry.id === 1), false);
  assert.equal(built.hits.some((h) => h.entry.id === 2), true);
  assert.equal(built.regexWarnings.length, 1);
  assert.equal(built.regexWarnings[0].id, 1);
});
