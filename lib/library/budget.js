// 预算与两套取舍方案：复杂度判定、常驻/触发/背景分流、降级顺序。
import { WB_BUDGET_PROFILES, selectBudgetProfile } from '../core.js';

const profileOf = (id) => ({ id, ...WB_BUDGET_PROFILES[id] });

export const PROFILES = {
  simple: profileOf('simple'),
  complex: profileOf('complex'),
  large: profileOf('large'),
};

export const SCHEMES = {
  A: { id: 'A', name: '沉浸优先', residentShare: 0.7, note: '常驻占约 70% 预算，世界感强，触发条目少而精' },
  B: { id: 'B', name: '轻量优先', residentShare: 0.4, note: '常驻占约 40% 预算，保留更多触发条目，token 更省' },
};

// 常驻优先顺序：规则 → 人物 → 势力 → 地点 → 事件 → 关系 → 物品
const PRIORITY = {
  rule: 0, mechanic: 0.1, routing: 0.2, character: 1, faction: 2, place: 3,
  setting: 3.5, constraint: 3.6, info: 3.7, event: 4, init: 4.5,
  relationship: 5, relation: 5, item: 6, mystery: 9, question: 9, visual: 99,
};

// 超预算时的降级顺序：事件 → 地点 → 人物细节 → 规则细化（核心规则与主要人物不降级）
const DOWNGRADE_ORDER = ['event', 'init', 'item', 'place', 'setting', 'mystery', 'relation', 'relationship', 'faction', 'character', 'info', 'constraint', 'routing', 'mechanic', 'rule'];

// auto 选档只看“本来就会常驻”的核心类型；事件/物品/关系/问题默认条件触发，不因它们把档位抬高。
// beta5 起类型词表与旧枚举并存：旧枚举（rule/relationship/question）仍按旧位置参与。
const RESIDENT_KINDS = new Set(['rule', 'character', 'faction', 'place', 'mechanic', 'setting', 'constraint', 'info']);

export function residentCandidateChars(records = [], startPhase = 0) {
  return records
    .filter((r) => RESIDENT_KINDS.has(String(r.kind || '')))
    .filter((r) => r.status !== 'uncertain' && !r.conflict && phaseAllowed(r, startPhase))
    .reduce((sum, r) => sum + recordChars(r), 0);
}

/**
 * 预算档位：显式 complexity 优先；否则按“核心常驻候选”字数选档。
 * 不按记录数：114 条但核心常驻少，仍是 simple；10 条但核心常驻 1000 字，进 complex。
 * large 只在核心常驻 >1600 时自动进入；单条超上限由 allocate 提示拆分/显式升档，不自动升 large。
 */
export function detectComplexity(records = [], opts = {}) {
  const raw = opts.complexity;
  const explicit = raw === true ? 'complex' : raw === false ? 'simple' : String(raw || '').toLowerCase();
  if (explicit === 'large' || explicit === 'world' || explicit === 'big') return PROFILES.large;
  if (explicit === 'complex') return PROFILES.complex;
  if (explicit === 'simple') return PROFILES.simple;
  const startPhase = typeof opts.startPhase === 'number' ? opts.startPhase : 0;
  const key = selectBudgetProfile({ residentChars: residentCandidateChars(records, startPhase) });
  return PROFILES[key] || PROFILES.simple;
}

export function recordChars(record) {
  const head = record.name ? `【${record.name}】\n` : '';
  return (head + String(record.body || '')).length;
}

export function phaseAllowed(record, startPhase = 0) {
  const kf = record.known_from;
  if (kf === null || kf === undefined) return true;
  return Number(kf) <= Number(startPhase);
}

function sortByPriority(a, b) {
  const pa = PRIORITY[a.kind] ?? 50;
  const pb = PRIORITY[b.kind] ?? 50;
  if (pa !== pb) return pa - pb;
  return String(a.id).localeCompare(String(b.id));
}

/**
 * 按方案分配：常驻 / 条件触发 / 只做背景 / 视觉参考
 * - uncertain 条目一律不进世界书（进背景，避免把存疑内容当设定）
 * - 未解决冲突条目进背景并在 notes 里点名
 * - visual 条目进视觉清单
 * - 阶段晚于开局的条目只能条件触发
 */
export function allocate(records = [], { scheme = 'A', profile, startPhase = 0 } = {}) {
  const sch = SCHEMES[scheme] || SCHEMES.A;
  const prof = profile || detectComplexity(records, { startPhase });
  const residentBudget = Math.floor(prof.total * sch.residentShare);

  const resident = [];
  const conditional = [];
  const background = [];
  const visual = [];
  const notes = [];
  let used = 0;

  const sorted = [...records].sort(sortByPriority);

  for (const rec of sorted) {
    const chars = recordChars(rec);
    if (rec.kind === 'visual') { visual.push({ id: rec.id, name: rec.name, chars }); continue; }
    if (rec.conflict) {
      background.push({ id: rec.id, name: rec.name, chars, reason: '未解决冲突' });
      notes.push(`条目 ${rec.id} 存在未解决冲突，未进入世界书`);
      continue;
    }
    if (rec.status === 'uncertain') {
      background.push({ id: rec.id, name: rec.name, chars, reason: '确定性存疑' });
      continue;
    }
    const gated = !phaseAllowed(rec, startPhase);
    if (gated) {
      conditional.push({ id: rec.id, name: rec.name, chars, reason: '阶段晚于开局，只能条件触发' });
      continue;
    }
    const overEntry = chars > prof.entry;
    if (overEntry) {
      notes.push(`条目 ${rec.id} 单条 ${chars} 字超过上限 ${prof.entry}（${prof.label}）：需拆分或显式升档；不自动改触发`);
    }
    if (used + chars <= residentBudget) {
      resident.push({ id: rec.id, name: rec.name, chars, kind: rec.kind });
      used += chars;
    } else {
      conditional.push({
        id: rec.id,
        name: rec.name,
        chars,
        reason: overEntry ? `单条超过 ${prof.entry} 且预算不足，需拆分或升档` : '常驻预算已满',
      });
    }
  }

  return {
    scheme: sch.id,
    schemeName: sch.name,
    profile: prof.id,
    profileLabel: prof.label,
    residentBudget,
    entriesCap: prof.entry,
    resident,
    conditional,
    background,
    visual,
    usage: {
      residentChars: used,
      residentBudget,
      residentCount: resident.length,
      conditionalCount: conditional.length,
      backgroundCount: background.length,
      visualCount: visual.length,
      overBudget: used > residentBudget,
    },
    notes,
  };
}

/** 超预算时的建议降级顺序（给方案文档用） */
export function downgradePlan(plan) {
  const movable = plan.resident
    .filter((r) => DOWNGRADE_ORDER.includes(r.kind))
    .sort((a, b) => DOWNGRADE_ORDER.indexOf(b.kind) - DOWNGRADE_ORDER.indexOf(a.kind));
  return {
    order: DOWNGRADE_ORDER,
    first: movable.slice(0, 3).map((r) => r.id),
    text: '超预算时按「事件 → 物品 → 地点 → 关系 → 势力 → 人物 → 规则」降级；核心规则与主要人物不降级',
  };
}
