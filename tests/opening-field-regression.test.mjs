import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  OPENING_SELECTOR_DEFAULT, V2_KEY_ORDER,
  readOpeningStatements, toPlatform,
} from '../lib/core.js';
import {
  normalizeReviewCard, normalizePatch, buildPlatformExport, buildSourceExport, auditReview,
} from '../lib/review.js';
import { normalizeCard as normalizeReconcileCard } from '../lib/reconcile.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const load = (name) => JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', name), 'utf8').replace(/^\uFEFF/, ''));
const NATIVE_MARK = 'OPEN-NATIVE-20261220-B：清晨的钟声响起。';
const LEGACY_MARK = 'OPEN-IMPORT-20261220-A：窗外飘着细雪。';

const nativeCases = [
  ['opening-native-000310.json', 'sq'],
  ['opening-native-000331.json', 'sq'],
  ['opening-native-000352.json', 'suggest_q'],
  ['opening-native-000404.json', 'sug_q'],
];

test('原生导出的开场白：四份随机别名都从数组读正文，按钮文案不算开场白', () => {
  for (const [file, key] of nativeCases) {
    const raw = load(file);
    const info = readOpeningStatements(raw);
    assert.deepEqual(info.items, [NATIVE_MARK], `${file}: 正文应来自 ${key}[0]`);
    assert.equal(info.sourceKey, key);
    assert.equal(info.legacy, false);

    const { card, meta } = normalizeReviewCard(raw);
    assert.equal(card.opening_statement, NATIVE_MARK, `${file}: 归一后的开场白应是正文`);
    assert.deepEqual(card.opening_statements, [NATIVE_MARK]);
    assert.equal(meta.fieldMap.opening_statement, key);
    assert.equal(meta.openingLegacyFallback, false);
    assert.match(meta.openingSelectorLabel, /选择|選擇/);

    const direct = toPlatform(card, 'v2');
    assert.deepEqual(direct.sq, [NATIVE_MARK], 'v2 导出的正文只写 sq 数组');
    assert.equal(direct.opening_statement, OPENING_SELECTOR_DEFAULT, 'v2 导出的 opening_statement 保持按钮占位文案');
    assert.notEqual(direct.opening_statement, NATIVE_MARK);

    const built = buildPlatformExport(raw, card);
    assert.deepEqual(V2_KEY_ORDER.filter((k) => !(k in built.platform)), [], 'v2 键都应存在');
    assert.deepEqual(built.platform.sq, [NATIVE_MARK]);
    assert.match(built.platform.opening_statement, /选择|選擇/);
    assert.equal(built.platform.opening_statement.includes(NATIVE_MARK), false);

    const source = buildSourceExport(raw, card);
    assert.deepEqual(source.platform[key], [NATIVE_MARK], '按原键名导出时仍写回原数组键');
    const occurrences = JSON.stringify(source.platform).split(NATIVE_MARK).length - 1;
    assert.equal(occurrences, 1, '正文只出现一次，不能同时留在按钮文案字段');

    assert.equal(normalizeReconcileCard(raw).opening_statement, NATIVE_MARK, '人工修改对账也要把正文读出来');
    const audit = auditReview(card, { memoryRounds: 5 });
    assert.equal(audit.openingCheck.empty, false, '有正文时不应误报开场白为空');
    assert.equal(audit.questions.some((q) => /开场白为空/.test(q)), false);
  }
});

test('旧插件导出件（A 写在 open_st、sq 为空）：读入兼容，重新导出自动搬到 sq 并清理按钮文案', () => {
  const raw = load('opening-legacy-plugin-a.json');
  const info = readOpeningStatements(raw);
  assert.deepEqual(info.items, [LEGACY_MARK]);
  assert.equal(info.sourceKey, 'open_st');
  assert.equal(info.legacy, true);

  const { card, meta } = normalizeReviewCard(raw);
  assert.equal(card.opening_statement, LEGACY_MARK);
  assert.deepEqual(card.opening_statements, [LEGACY_MARK]);
  assert.equal(meta.openingLegacyFallback, true);

  const built = buildPlatformExport(raw, card);
  assert.deepEqual(built.platform.sq, [LEGACY_MARK], '旧件重新导出：正文写到正确的 sq');
  assert.equal(built.platform.opening_statement, OPENING_SELECTOR_DEFAULT);
  assert.equal('open_st' in built.platform, false, '旧按钮键不留在 v2 件里');
  assert.equal(JSON.stringify(built.platform).split(LEGACY_MARK).length - 1, 1);

  const source = buildSourceExport(raw, card);
  assert.deepEqual(source.platform.sq, [LEGACY_MARK]);
  assert.match(source.platform.open_st, /选择|選擇/, '旧 open_st 不能继续承载正文');
  assert.equal(JSON.stringify(source.platform).split(LEGACY_MARK).length - 1, 1);
});

test('平台回导件（旧插件导入后 A 丢失）：空的正文数组 + 按钮文案 → 开场白必须判为空', () => {
  const raw = load('opening-legacy-import-roundtrip.json');
  const info = readOpeningStatements(raw);
  assert.equal(info.found, false);
  assert.deepEqual(info.items, []);
  const { card, meta } = normalizeReviewCard(raw);
  assert.equal(card.opening_statement, '');
  assert.deepEqual(card.opening_statements, []);
  assert.match(meta.openingSelectorLabel, /选择|選擇/);
  assert.equal(JSON.stringify(card).includes(LEGACY_MARK), false);
  const built = buildPlatformExport(raw, card);
  assert.deepEqual(built.platform.sq, []);
  assert.match(built.platform.opening_statement, /选择|選擇/);
  const audit = auditReview(card, { memoryRounds: 5 });
  assert.equal(audit.openingCheck.empty, true, '按钮文案不能冒充开场白正文');
});

test('多个开场白选项与补丁：数组完整保留；补丁只改正文时同步更新列表', () => {
  const raw = {
    name: '多选题', pre_prompt: 'p', lore_bk: [],
    sq: ['第一段开场白。', '第二段开场白。'],
    ost: '選擇一段开场白',
  };
  const { card } = normalizeReviewCard(raw);
  assert.equal(card.opening_statement, '第一段开场白。\n\n第二段开场白。');
  assert.deepEqual(card.opening_statements, ['第一段开场白。', '第二段开场白。']);
  assert.equal(card.opening_statements.join('\n\n'), card.opening_statement);
  const again = normalizeReviewCard(card).card;
  assert.equal(again.opening_statement, card.opening_statement, '归一后的卡片再次归一不能丢正文');
  assert.deepEqual(again.opening_statements, card.opening_statements, '多段开场白再次归一时仍保持数组边界');

  assert.deepEqual(toPlatform(card, 'v2').sq, ['第一段开场白。', '第二段开场白。']);
  assert.deepEqual(buildPlatformExport(raw, card).platform.sq, ['第一段开场白。', '第二段开场白。']);
  assert.equal(buildPlatformExport(raw, card).platform.opening_statement, '選擇一段开场白', '来源里的按钮占位文案可以沿用');
  assert.deepEqual(buildSourceExport(raw, card).platform.sq, ['第一段开场白。', '第二段开场白。']);

  const stringPatch = normalizePatch({ opening_statement: '改写后的单段开场。' });
  assert.equal(stringPatch.opening_statement, '改写后的单段开场。');
  assert.deepEqual(stringPatch.opening_statements, ['改写后的单段开场。']);
  const arrayPatch = normalizePatch({ sq: ['甲', '乙'] });
  assert.equal(arrayPatch.opening_statement, '甲\n\n乙');
  assert.deepEqual(arrayPatch.opening_statements, ['甲', '乙']);
  assert.equal(Object.prototype.hasOwnProperty.call(normalizePatch({ ptx: '只改前缀' }), 'opening_statement'), false);
});

test('权威字段表：正文归 sq 数组，opening_statement 等键归只读按钮文案', () => {
  const registry = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'references', 'platform-fields.json'), 'utf8'));
  const content = registry.fields.find((f) => f.id === 'opening_statement');
  const label = registry.fields.find((f) => f.id === 'opening_selector_label');
  assert.equal(content.type, 'array');
  assert.equal(content.v2Key, 'sq');
  assert.equal(content.authorable, true);
  assert.equal(content.exportMode, 'content');
  for (const key of ['sq', 'sugg_ques', 'sug_q', 'suggest_q', 'suggested_questions']) assert.ok(content.aliases.includes(key));
  assert.equal(label.type, 'string');
  assert.equal(label.v2Key, 'opening_statement');
  assert.equal(label.authorable, false);
  assert.equal(label.exportMode, 'readonly');
  for (const key of ['opening_statement', 'opening', 'greeting', 'greet_st', 'ost', 'open_st']) assert.ok(label.aliases.includes(key));
  assert.equal(registry.fields.some((f) => f.id === 'sq'), false, '旧的“sq＝推荐问题列表”错误条目应移除');
  assert.match(registry.platformBehaviors.opening, /数组字段 sq/);
  assert.match(registry.platformBehaviors.opening, /按钮文案/);
});
