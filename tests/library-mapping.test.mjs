import assert from 'node:assert/strict';
import { allocate, PROFILES } from '../lib/library/budget.js';
import { buildEntries, anchorsOf, entryContent, triggerOf, toPlatformEntry, PLATFORM_DEFAULTS } from '../lib/library/mapping.js';

const rec = (id, kind, name, body, extra = {}) => ({
  id, kind, name, body, aliases: [], triggers: [], realm: 'canon', status: 'confirmed', known_from: null, ...extra,
});

const records = [
  rec('rule-1', 'rule', '世界规则', '这个世界有三条铁律。', { triggers: ['铁律'] }),
  rec('char-1', 'character', '阿雨', '她经营一家咖啡馆。', { aliases: ['小雨', '阿雨'] }),
  rec('place-1', 'place', '临街咖啡馆', '两层小楼，靠窗四张桌。'),
  rec('late-1', 'character', '神秘客人', '他其实是通缉犯。', { known_from: 3 }),
  rec('v1', 'visual', '雨夜街景', '霓虹被雨打散。'),
];

// 1. 内容拼装
{
  assert.equal(entryContent({ name: '阿雨', body: '正文' }), '【阿雨】\n正文');
}

// 2. 锚点：显式 triggers 优先；人物/地点用名字+别名；抽象条目不用条目名兜底
{
  assert.deepEqual(anchorsOf({ name: 'A', aliases: ['A', 'B', 'C'] }), ['A', 'B', 'C']);
  assert.equal(anchorsOf({ name: 'A', aliases: Array.from({ length: 20 }, (_, i) => 'x' + i) }).length, 8);
  assert.deepEqual(anchorsOf({ name: '', aliases: [] }), []);
  assert.deepEqual(anchorsOf({ kind: 'character', name: '阿雨', aliases: ['小雨'] }), ['阿雨', '小雨']);
  assert.deepEqual(anchorsOf({ kind: 'rule', name: '余味链', triggers: ['饿了', '肚子饿'] }), ['饿了', '肚子饿']);
  assert.deepEqual(anchorsOf({ kind: 'rule', name: '余味链', aliases: ['肚子饿'] }), ['肚子饿']);
  assert.deepEqual(anchorsOf({ kind: 'rule', name: '余味链' }), []);
}

// 3. 触发方式映射
{
  assert.equal(triggerOf({ kind: 'character' }), '内容锚');
  assert.equal(triggerOf({ kind: 'rule' }), '常驻或格式字段锚');
  assert.equal(triggerOf({ kind: 'visual' }), '不进世界书');
  assert.equal(triggerOf({ kind: 'nonsense' }), '内容锚');
}

// 4. 平台字段默认值与 key 字符串
{
  const e = toPlatformEntry({ name: '阿雨', body: '正文' });
  for (const [k, v] of Object.entries(PLATFORM_DEFAULTS)) assert.deepEqual(e[k], v, '字段 ' + k);
  assert.equal(e.key, '_or_阿雨');
  assert.equal(e.content, '【阿雨】\n正文');
}

// 5. 只把常驻与触发写进世界书
{
  const plan = allocate(records, { scheme: 'A', profile: PROFILES.complex, startPhase: 0 });
  const out = buildEntries(plan, records, { startPhase: 0 });
  const ids = out.meta.map((m) => m.id);
  assert.ok(ids.includes('rule-1'));
  assert.ok(ids.includes('char-1'));
  assert.ok(!ids.includes('v1'), '视觉参考不应进世界书');
  assert.ok(out.skipped.some((s) => s.id === 'v1'));
}

// 6. 阶段晚于开局的条目加提示前缀
{
  const plan = allocate(records, { scheme: 'A', profile: PROFILES.complex, startPhase: 0 });
  const out = buildEntries(plan, records, { startPhase: 0 });
  const late = out.meta.find((m) => m.id === 'late-1');
  assert.equal(late.gated, true);
  const idx = out.meta.indexOf(late);
  assert.match(out.entries[idx].content, /尚不可知/);
}

// 7. 阶段满足时不加前缀
{
  const plan = allocate(records, { scheme: 'A', profile: PROFILES.complex, startPhase: 5 });
  const out = buildEntries(plan, records, { startPhase: 5 });
  const late = out.meta.find((m) => m.id === 'late-1');
  assert.equal(late.gated, false);
  const idx = out.meta.indexOf(late);
  assert.ok(!/尚不可知/.test(out.entries[idx].content));
}

// 8. 无锚点条目被跳过并记录
{
  const r2 = [rec('noanchor', 'character', '', '没有名字也没有别名')];
  const plan = allocate(r2, { scheme: 'A', profile: PROFILES.complex });
  const out = buildEntries(plan, r2, { startPhase: 0 });
  assert.equal(out.entries.length, 0);
  assert.ok(out.skipped.some((s) => /锚点/.test(s.reason)));
}

// 9. 条目被删除时跳过
{
  const plan = allocate(records, { scheme: 'A', profile: PROFILES.complex });
  const out = buildEntries(plan, records.filter((r) => r.id !== 'rule-1'), { startPhase: 0 });
  assert.ok(out.skipped.some((s) => s.id === 'rule-1' && /删除/.test(s.reason)));
}

// 10. 用量统计
{
  const plan = allocate(records, { scheme: 'A', profile: PROFILES.complex });
  const out = buildEntries(plan, records, { startPhase: 0 });
  assert.equal(out.usage.entryCount, out.entries.length);
  assert.ok(out.usage.residentChars > 0);
}

// 11. 规则/事件没有口头触发词时跳过，不拿条目名兜底
{
  const r3 = [rec('rule-no-trigger', 'rule', '余味链', '这是规则正文。')];
  const plan = allocate(r3, { scheme: 'A', profile: PROFILES.complex });
  const out = buildEntries(plan, r3, { startPhase: 0 });
  assert.equal(out.entries.length, 0);
  assert.ok(out.skipped.some((s) => s.id === 'rule-no-trigger' && /口头触发词/.test(s.reason)));
}

// 12. 平台 key 是字符串，meta 保留可反查的来源字段
{
  const r4 = [rec('char-key', 'character', '阿雨', '正文', { triggers: ['阿雨', '小雨'] })];
  const plan = allocate(r4, { scheme: 'A', profile: PROFILES.complex });
  const out = buildEntries(plan, r4, { startPhase: 0 });
  assert.equal(out.entries[0].key, '_or_阿雨@wb@小雨');
  const m = out.meta[0];
  assert.equal(m.keyString, '_or_阿雨@wb@小雨');
  assert.equal(m.keySource, 'triggers');
  assert.equal(m.status, 'confirmed');
  assert.equal(m.realm, 'canon');
  assert.deepEqual(m.evidence_ids, []);
}

console.log('library mapping tests passed');
