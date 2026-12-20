// 资料条目 → 世界书条目：内容拼装、锚点生成、阶段前缀、平台字段默认值。
const TRIGGER_BY_KIND = {
  character: '内容锚',
  place: '内容锚',
  faction: '内容锚',
  event: '内容锚',
  item: '内容锚',
  relationship: '内容锚',
  rule: '常驻或格式字段锚',
  question: '条件触发',
  visual: '不进世界书',
};

export const PLATFORM_DEFAULTS = {
  sort: 0,
  depth: 0,
  probability: 100,
  value_region: 1,
  key_region: 6,
  value_type: 0,
  match_type: 2,
  enable: true,
};

export function entryContent(record) {
  const head = record.name ? `【${record.name}】\n` : '';
  return head + String(record.body || '').trim();
}

const NAME_KINDS = new Set(['character', 'place', 'faction']);

/**
 * 只把“玩家/AI 真会说出来”的词当 key。
 * - 记录显式给了 triggers 时，只用 triggers（别名/名字不再自动混入，避免把作者侧标签带进触发面）；
 * - 人物/地点/势力允许用姓名/地名/组织名 + 别名，这是内容锚；
 * - 规则/事件/物品/关系/问题等抽象条目没有 triggers 时，只退到 aliases，不拿条目名兜底；
 * - 没有 kind 的旧数据保持原行为（名字 + 别名），避免旧卡直接失效。
 */
export function anchorsOf(record, limit = 8) {
  const kind = String((record && record.kind) || '');
  const triggers = Array.isArray(record && record.triggers) ? record.triggers : [];
  const aliases = Array.isArray(record && record.aliases) ? record.aliases : [];
  let raw;
  if (triggers.length) raw = triggers;
  else if (!kind || NAME_KINDS.has(kind)) raw = [record.name, ...aliases];
  else raw = aliases;
  const seen = new Set();
  const out = [];
  for (const value of raw) {
    const a = String(value || '').trim();
    if (!a || seen.has(a)) continue;
    seen.add(a);
    out.push(a);
    if (out.length >= limit) break;
  }
  return out;
}

export function keySourceOf(record) {
  const triggers = Array.isArray(record && record.triggers) ? record.triggers.filter(Boolean) : [];
  if (triggers.length) return 'triggers';
  const kind = String((record && record.kind) || '');
  const aliases = Array.isArray(record && record.aliases) ? record.aliases.filter(Boolean) : [];
  if (!kind || NAME_KINDS.has(kind)) return 'name+aliases';
  if (aliases.length) return 'aliases';
  return 'none';
}

/** 平台 wb.key 是字符串；资料库只生成 OR 条目，这里统一序列化，避免调用方手拼 @wb@ 时写错。 */
export function serializeKey(tokens, matchType = 2) {
  const list = (Array.isArray(tokens) ? tokens : [tokens]).map((s) => String(s || '').trim()).filter(Boolean);
  if (!list.length) return '';
  if (Number(matchType) === 3) return list[0];
  return (Number(matchType) === 1 ? '_and_' : '_or_') + list.join('@wb@');
}

export function toPlatformEntry(record, { key, content } = {}) {
  const tokens = key === undefined ? anchorsOf(record) : key;
  const matchType = PLATFORM_DEFAULTS.match_type;
  return {
    content: content ?? entryContent(record),
    key: Array.isArray(tokens) ? serializeKey(tokens, matchType) : String(tokens || ''),
    ...PLATFORM_DEFAULTS,
  };
}

export function triggerOf(record) {
  return TRIGGER_BY_KIND[record.kind] || '内容锚';
}

const LATE_PREFIX = '（此信息此刻尚不可知；仅当剧情推进到相应阶段后再使用）\n';

/**
 * 按方案生成世界书条目。
 * 只有 resident 与 conditional 进世界书；background / visual 不进。
 * 阶段晚于开局的条目补一句「尚不可知」前缀。
 */
export function buildEntries(plan, records = [], { startPhase = 0 } = {}) {
  const byId = new Map(records.map((r) => [r.id, r]));
  const entries = [];
  const meta = [];
  const skipped = [];

  const push = (item, bucket) => {
    const rec = byId.get(item.id);
    if (!rec) { skipped.push({ id: item.id, reason: '条目已删除' }); return; }
    const gated = !(rec.known_from === null || rec.known_from === undefined || Number(rec.known_from) <= Number(startPhase));
    const content = (gated ? LATE_PREFIX : '') + entryContent(rec);
    const key = anchorsOf(rec);
    if (!key.length) {
      const abstract = ['rule', 'event', 'item', 'relationship', 'question'].includes(String(rec.kind || ''));
      skipped.push({
        id: rec.id,
        reason: abstract ? '缺少口头触发词（这类条目不能用条目名当 key）' : '没有可用锚点',
      });
      return;
    }
    const keyString = serializeKey(key, PLATFORM_DEFAULTS.match_type);
    entries.push(toPlatformEntry(rec, { key: keyString, content }));
    meta.push({
      id: rec.id,
      name: rec.name,
      kind: rec.kind,
      bucket,
      trigger: triggerOf(rec),
      gated,
      chars: content.length,
      key,
      keyString,
      keySource: keySourceOf(rec),
      status: rec.status || 'inference',
      realm: rec.realm || 'unknown',
      evidence_ids: (rec.evidence || [])
        .map((ev) => (ev && ev.source_id ? `${ev.source_id}/${ev.unit_id}` : ev && ev.unit_id))
        .filter(Boolean),
    });
  };

  for (const item of plan.resident || []) push(item, 'resident');
  for (const item of plan.conditional || []) push(item, 'conditional');
  for (const item of plan.background || []) skipped.push({ id: item.id, reason: item.reason || '只做背景' });
  for (const item of plan.visual || []) skipped.push({ id: item.id, reason: '视觉参考，不进世界书' });

  return {
    entries,
    meta,
    skipped,
    usage: {
      entryCount: entries.length,
      residentChars: meta.filter((m) => m.bucket === 'resident').reduce((a, m) => a + m.chars, 0),
      conditionalChars: meta.filter((m) => m.bucket === 'conditional').reduce((a, m) => a + m.chars, 0),
    },
  };
}
