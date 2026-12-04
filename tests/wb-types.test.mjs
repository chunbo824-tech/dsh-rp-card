import assert from 'node:assert/strict';
import {
  WB_ENTRY_TYPES, WB_TYPE_LABELS, WB_TYPE_FREQ, WB_FREQ_VALUES,
  normalizeEntryType, entryTypeLabel, normalizeFreq,
  entryTypeOf, entryFreqOf, residentEntryIndexes, expBandOf,
  lintWorldbookPlan,
} from '../lib/core.js';

const entry = (key, value, match_type = 2, extra = {}) => ({
  group: 'g', match_type, key, key_region: 6, value_region: 1,
  value, depth: 0, probability: 100, enable: true, ...extra,
});
const post = ['【时间地点】', '时间：X', '地点：X', '【模式】', '模式：X'].join('\n');

const wb = [
  entry('_or_模式', '路由：按模式取细则。兜底按剧情模式。'),
  entry('_or_模式', '判定总则：1d20 加属性对 DC。'),
  entry('_or_暴风城', '暴风城的描述。'),
];
const plan = (over = []) => ({
  version: 2,
  entries: [
    { index: 1, 类型: 'routing', 职责: '路由', 激活: '格式字段锚', 载体: 'wb', anchorSource: 'post:模式' },
    { index: 2, 类型: 'mechanic', 职责: '规则', 激活: '格式字段锚', 载体: 'wb', anchorSource: 'post:模式' },
    { index: 3, 类型: 'place', 职责: '知识', 激活: '内容锚', 载体: 'wb' },
  ].map((e, i) => ({ ...e, ...(over[i] || {}) })),
});
const stage = (w = wb) => ({ wb: w, post_text: post, ppt: '你是叙事者。', ptx: '· 时间：X' });
const ids = (d) => d.map((x) => x.id);

// 1. 词表完整
assert.equal(WB_ENTRY_TYPES.length, 14);
assert.equal(new Set(WB_ENTRY_TYPES).size, 14);
for (const t of WB_ENTRY_TYPES) assert.ok(WB_TYPE_LABELS[t], `缺标签：${t}`);
assert.equal(WB_FREQ_VALUES.length, 5);
assert.equal(entryTypeLabel('mechanic'), '机制');
assert.equal(entryTypeLabel('rule'), '机制');

// 2. 归一只认声明与旧枚举，不猜新词
assert.equal(normalizeEntryType('character'), 'character');
assert.equal(normalizeEntryType('角色'), '');
assert.equal(normalizeEntryType('rule'), 'mechanic');
assert.equal(normalizeEntryType('relationship'), 'relation');
assert.equal(normalizeEntryType('question'), 'mystery');
assert.equal(normalizeEntryType('visual'), '');
assert.equal(normalizeEntryType(''), '');
assert.equal(normalizeFreq('常驻'), '常驻');
assert.equal(normalizeFreq('always'), '');

// 3. 类型与频率档读取
assert.equal(entryTypeOf(plan(), 0), 'routing');
assert.equal(entryTypeOf(plan(), 99), '');
assert.equal(entryFreqOf(plan(), 0), '', '未声明频率档不推断');
const freqPlan = { version: 2, entries: plan().entries.map((e, i) => ({ ...e, 频率档: i === 0 ? '常驻' : i === 1 ? '条件' : '条件' })) };
assert.equal(entryFreqOf(freqPlan, 0), '常驻');
assert.equal(entryFreqOf(plan([{}, {}, { 频率档: '限时' }]), 2), '限时');
assert.deepEqual(residentEntryIndexes(wb, freqPlan), [0]);
assert.deepEqual(residentEntryIndexes(wb, plan()), [], '未声明频率档的条目不计入常驻');

// 4. 经验值带：角色常驻/其余、机制两槽
assert.equal(expBandOf(plan(), 1, wb[1]).line, 600);     // mechanic 常驻型 300×2
assert.equal(expBandOf(plan([{}, { 激活: '格式标记锚' }]), 1, wb[1]).line, 600);
const charPlan = { version: 2, entries: [{ index: 1, 类型: 'character', 频率档: '常驻' }] };
assert.equal(expBandOf(charPlan, 0, wb[0]).line, 700);
const charCond = { version: 2, entries: [{ index: 1, 类型: 'character', 频率档: '条件' }] };
assert.equal(expBandOf(charCond, 0, wb[0]).line, 300);
assert.equal(expBandOf(plan(), 99, wb[0]), null);

// 5. 未声明类型：WB115 一条聚合提示，且不套经验值
{
  const p = { version: 2, entries: plan().entries.map(({ 类型, ...rest }) => rest) };
  const d = lintWorldbookPlan(stage(), p);
  const hit = d.filter((x) => x.id === 'WB115');
  assert.equal(hit.length, 1);
  assert.match(hit[0].message, /3 条未声明类型/);
  assert.ok(!ids(d).includes('WB114'));
}

// 6. 非法类型：WB114
{
  const p = plan([{ 类型: 'visual' }, { 类型: 'unknown' }, {}]);
  const d = lintWorldbookPlan(stage(), p);
  assert.equal(d.filter((x) => x.id === 'WB114').length, 2);
  assert.match(d.find((x) => x.id === 'WB114').message, /不在类型表内/);
}

// 7. 旁车索引不对齐：WB116
{
  const p = { version: 2, entries: plan().entries.slice(0, 2) };
  assert.ok(ids(lintWorldbookPlan(stage(), p)).includes('WB116'));
  const shifted = plan([{ index: 2 }, { index: 3 }, { index: 4 }]);
  assert.ok(ids(lintWorldbookPlan(stage(), shifted)).includes('WB116'));
}

// 8. 有类型时按经验值带提示（place 300×1.5=450）
{
  const big = [entry('_or_模式', '规'.repeat(451)), entry('_or_暴风城', '城的描述。'), entry('_or_别处', '别处。')];
  const d = lintWorldbookPlan(stage(big), plan([{ 类型: 'place' }]));
  const hit = d.find((x) => x.id === 'WB102');
  assert.ok(hit, '应报 WB102');
  assert.match(hit.message, /地点/);
  assert.match(hit.message, /评审线 450/);
}

// 9. 有类型时不再用旧三档总预算与 budgetNote
{
  const d = lintWorldbookPlan({ ...stage(), complexity: 'large' }, plan());
  assert.ok(!d.some((x) => /budgetNote/.test(x.message)), '有类型时不再检查 budgetNote');
}

console.log('wb types tests passed');
