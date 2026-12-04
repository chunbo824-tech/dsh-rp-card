// 语义评审管线（beta5 阶段 3，最小形态）：任务包生成、结论回收、引文校验、摘要绑定。
// 工具不调模型：本文件只做确定性工作；评审由 agent 发起子智能体完成。
import fs from 'node:fs';
import path from 'node:path';
import { sha256, loadWbPlan, entryTypeOf, entryFreqOf } from './core.js';

export const SEM_FILE = '.card-build/semantic-review.json';
export const SEM_TASKS_DIR = '.card-build/semantic-tasks';
export const SEM_RUBRIC_VERSION = 1;

/** 进入语义必评的七类：一条错了会沿剧情传播，且字数线看不出来。 */
export const SEM_REQUIRED_TYPES = ['info', 'constraint', 'mechanic', 'relation', 'mystery', 'item', 'routing'];
/** 双评只限三类；其余单评。 */
export const SEM_DUAL_TYPES = ['info', 'constraint', 'mechanic'];

/** 评审问项（rubric）：只问可执行性，不问文风。 */
export const SEM_RUBRIC = {
  info: ['谁知道', '谁不知道', '通过什么途径才可能知道'],
  constraint: ['禁什么', '在什么情况下禁', '违反后如何纠正'],
  mechanic: ['判定条件', '结果', '例外与上限', '收尾状态'],
  relation: ['两方', '方向', '当前状态'],
  mystery: ['问题或目标', '已知线索', '不得提前揭晓项'],
  item: ['使用条件', '当前状态与归属'],
  routing: ['触发条件', '去向（条目名或字段值）', '切换后的落点与回退'],
};

export const SEM_CONFLICT_RULES = [
  '同一事实在两处写得不一样（事件结果、人物立场、时间先后）',
  '条件互斥或覆盖不全（两条规则都能在同一轮成立，结果不同）',
  '认知边界自相矛盾（info 说 A 不知道，其他条目里 A 表现得已经知道）',
  '两套机制口径（对同一判定给出不同流程）',
  '约束与 ppt 已有规则冲突',
  '关系方向矛盾（A 对 B 与 B 对 A 的认知被写成同一件事）',
  '路由指向的条目不存在，或两条路由对同一轮给出不同去向',
];

const VERDICT_RANK = { pass: 0, ambiguous: 1, unusable: 2 };

const digestOf = (value) => sha256(String(value ?? ''));

function readStage(out, file) {
  const explicit = String(file || '').trim();
  if (explicit) {
    const p = path.isAbsolute(explicit) ? explicit : path.join(out, explicit);
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  const stateFile = path.join(out, '.card-build', 'state.json');
  if (fs.existsSync(stateFile)) {
    try {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      const w = state && state.parts && state.parts.writing;
      const rel = ((w && w.files) || []).map((f) => f.path).find((x) => x && x.endsWith('.json'));
      if (rel) {
        const p = path.join(out, rel);
        if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
      }
    } catch { /* 落到下面的报错 */ }
  }
  throw new Error('找不到写卡阶段文件。两条路：① 用 file 参数指定阶段 JSON（如 stage-1-writing.json）；② 先执行 template --part writing 生成骨架并填写。');
}

function tokensOf(entry) {
  const key = String((entry && entry.key) || '');
  if (!key || Number(entry && entry.match_type) === 3) return [];
  return key.replace(/^_or_|^_and_/g, '').split('@wb@').map((s) => s.trim()).filter((s) => s.length >= 2);
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** 任务包：单条组按类型分桶（≤12），冲突组按共享触发词的依赖链聚类（≤15）。 */
export function buildSemanticTasks(out, file) {
  const stage = readStage(out, file);
  const wb = Array.isArray(stage.wb) ? stage.wb : [];
  const plan = loadWbPlan(out);
  const rows = wb.map((e, i) => ({
    index: i,
    no: i + 1,
    type: entryTypeOf(plan, i),
    freq: entryFreqOf(plan, i),
    len: String(e.value || '').length,
    digest: digestOf(e.value),
    value: String(e.value || ''),
    key: String(e.key || ''),
  }));

  const typed = rows.filter((r) => r.type);
  const required = typed.filter((r) => SEM_REQUIRED_TYPES.includes(r.type));
  const skippedNoType = rows.length - typed.length;
  const skippedType = typed.length - required.length;

  const buckets = [];
  for (const type of SEM_REQUIRED_TYPES) {
    const items = required.filter((r) => r.type === type);
    for (const [bi, part] of chunk(items, 12).entries()) {
      buckets.push({
        id: `single:${type}${items.length > 12 ? `:${bi + 1}` : ''}`,
        kind: 'single',
        type,
        dual: SEM_DUAL_TYPES.includes(type),
        rubric: SEM_RUBRIC[type],
        items: part.map((r) => ({ index: r.no, type: r.type, freq: r.freq, digest: r.digest, body: r.value })),
      });
    }
  }

  // 冲突组：共享触发词的条目聚成链，再切成 ≤15 条
  const parent = new Map(rows.map((r) => [r.no, r.no]));
  const find = (x) => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x))), parent.get(x)));
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const byToken = new Map();
  rows.forEach((r) => {
    for (const t of tokensOf(wb[r.index])) {
      if (!byToken.has(t)) byToken.set(t, []);
      byToken.get(t).push(r.no);
    }
  });
  for (const [, ids] of byToken) {
    for (let i = 1; i < ids.length; i += 1) union(ids[0], ids[i]);
  }
  const clusters = new Map();
  for (const r of rows) {
    const root = find(r.no);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root).push(r);
  }
  const conflictGroups = [];
  for (const members of clusters.values()) {
    if (members.length < 2) continue;
    for (const part of chunk(members, 15)) {
      if (part.length < 2) continue;
      conflictGroups.push({
        id: `conflict:${conflictGroups.length + 1}`,
        kind: 'conflict',
        dual: false,
        rules: SEM_CONFLICT_RULES,
        items: part.map((r) => ({ index: r.no, type: r.type, digest: r.digest, body: r.value })),
      });
    }
  }
  const capped = conflictGroups.slice(0, 8);

  const dir = path.join(out, SEM_TASKS_DIR);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  for (const g of [...buckets, ...capped]) {
    const f = path.join(dir, `${g.id.replace(/[^\w-]/g, '-')}.json`);
    fs.writeFileSync(f, JSON.stringify(g, null, 2), 'utf8');
    files.push(f);
  }
  const manifest = {
    version: 1,
    rubricVersion: SEM_RUBRIC_VERSION,
    generatedAt: new Date().toISOString(),
    counts: { entries: rows.length, typed: typed.length, required: required.length, skippedNoType, skippedType, buckets: buckets.length, conflicts: capped.length, conflictsTotal: conflictGroups.length },
    files: files.map((f) => path.relative(out, f)),
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  const lines = [
    `语义评审任务包：${buckets.length} 个单条组、${capped.length} 个冲突组（共 ${required.length} 条必评条目）。`,
    `- 目录：${path.relative(out, dir)}`,
    `- 未声明类型跳过 ${skippedNoType} 条；类型不在必评 ${skippedType} 条。`,
    '执行方式：逐组交给子智能体（同一组可并行），要求它只回结构化结论，不改稿。',
    '单条组回：{ "bucket": "<id>", "kind": "single", "items": [ { "index": 3, "verdict": "pass|ambiguous|unusable", "quote": "原文一句", "note": "" } ] }',
    '冲突组回：{ "bucket": "<id>", "kind": "conflict", "items": [ { "ids": [3,5], "verdict": "pass|ambiguous|unusable", "quote": "原文一句", "note": "" } ] }',
    '收齐后调用 semantic-collect（content 放结果 JSON 数组），工具会逐字校验引文；引文对不上的结论作废。',
  ];
  if (!typed.length) lines.push('注意：没有任何条目声明类型（wb-plan 缺少 类型）。语义评审无法开始，先补 wb-plan。');
  if (conflictGroups.length > capped.length) lines.push(`冲突组超过 8 组，已截断 ${conflictGroups.length - capped.length} 组：先跑这批，或缩小世界书后重跑。`);
  return lines.join('\n');
}

function validQuote(text, quote) {
  const q = String(quote || '').trim();
  if (!q) return false;
  return String(text || '').includes(q);
}

function worst(a, b) {
  return (VERDICT_RANK[a] ?? -1) >= (VERDICT_RANK[b] ?? -1) ? a : b;
}

/** 回收评审结论：引文逐字校验、双评分歧并列、按摘要绑定写入。 */
export function collectSemanticResults(out, payload, file) {
  const stage = readStage(out, file);
  const wb = Array.isArray(stage.wb) ? stage.wb : [];
  const plan = loadWbPlan(out);
  let results = payload;
  if (typeof payload === 'string') {
    const raw = payload.trim();
    try { results = JSON.parse(raw); } catch { results = JSON.parse(fs.readFileSync(raw, 'utf8')); }
  }
  const list = Array.isArray(results) ? results : (results && Array.isArray(results.results) ? results.results : null);
  if (!list) throw new Error('collect 需要结果数组：content 放 [{bucket,kind,items}]，或用 file 指向该 JSON。两条路：① content 直接放数组；② file 放文件路径。');

  const entries = new Map();
  const conflicts = new Map();
  const notes = [];

  for (const group of list) {
    if (!group || !Array.isArray(group.items)) continue;
    if (group.kind === 'conflict') {
      for (const it of group.items) {
        const ids = (it.ids || []).map(Number).filter((n) => n >= 1 && n <= wb.length);
        if (ids.length < 2) { notes.push(`冲突结论缺少有效 ids，已跳过：${JSON.stringify(it).slice(0, 80)}`); continue; }
        const bodies = ids.map((n) => String(wb[n - 1].value || ''));
        const okQuote = bodies.some((b) => validQuote(b, it.quote));
        let verdict = String(it.verdict || 'unusable');
        if (!(verdict in VERDICT_RANK)) verdict = 'unusable';
        if (!okQuote) { verdict = 'unusable'; notes.push(`冲突条目 ${ids.join('/')} 的引文不存在，结论作废`); }
        const key = ids.join(',');
        const prev = conflicts.get(key);
        conflicts.set(key, {
          ids,
          verdict: prev ? (prev.verdict === verdict ? verdict : 'ambiguous') : verdict,
          quote: okQuote ? String(it.quote).trim() : '',
          note: prev && prev.verdict !== verdict ? '两个评审结论不一致，按有歧义记录' : String(it.note || ''),
        });
      }
      continue;
    }
    for (const it of group.items) {
      const idx = Number(it.index);
      if (!(idx >= 1 && idx <= wb.length)) { notes.push(`单条结论的 index ${it.index} 超出世界书范围，已跳过`); continue; }
      const body = String(wb[idx - 1].value || '');
      let verdict = String(it.verdict || 'unusable');
      if (!(verdict in VERDICT_RANK)) verdict = 'unusable';
      const okQuote = validQuote(body, it.quote);
      if (!okQuote) { verdict = 'unusable'; notes.push(`第 ${idx} 条的引文不存在，结论作废`); }
      const prev = entries.get(idx);
      entries.set(idx, {
        index: idx,
        type: entryTypeOf(plan, idx - 1),
        digest: digestOf(body),
        verdict: prev ? worst(prev.verdict, verdict) : verdict,
        reviewers: (prev ? prev.reviewers : 0) + 1,
        quote: okQuote ? String(it.quote).trim() : (prev && prev.quote) || '',
        note: prev && prev.quote && it.quote && prev.quote !== String(it.quote).trim()
          ? '两个评审引用的原文不同，按有歧义记录'
          : String(it.note || ''),
      });
    }
  }

  const required = SEM_REQUIRED_TYPES;
  const rows = wb.map((e, i) => ({
    index: i + 1,
    type: entryTypeOf(plan, i),
    digest: digestOf(e.value),
    inScope: required.includes(entryTypeOf(plan, i)),
  }));
  const summary = { pass: 0, ambiguous: 0, unusable: 0, unreviewed: 0, stale: 0, conflicts: conflicts.size };
  const outEntries = rows.filter((r) => r.inScope).map((r) => {
    const got = entries.get(r.index);
    const verdict = got ? got.verdict : 'unreviewed';
    if (verdict === 'pass') summary.pass += 1;
    else if (verdict === 'ambiguous') summary.ambiguous += 1;
    else if (verdict === 'unusable') summary.unusable += 1;
    else summary.unreviewed += 1;
    return {
      index: r.index,
      type: r.type,
      digest: r.digest,
      verdict,
      reviewers: got ? got.reviewers : 0,
      quote: got ? got.quote : '',
      note: got ? got.note : '',
      status: 'fresh',
    };
  });

  const review = {
    version: 1,
    rubricVersion: SEM_RUBRIC_VERSION,
    generatedAt: new Date().toISOString(),
    entries: outEntries,
    conflicts: [...conflicts.values()],
    summary,
  };
  fs.writeFileSync(path.join(out, SEM_FILE), JSON.stringify(review, null, 2), 'utf8');
  const lines = [
    `语义评审已记录：通过 ${summary.pass}／有歧义 ${summary.ambiguous}／不可执行 ${summary.unusable}／未评审 ${summary.unreviewed}／冲突 ${summary.conflicts}。`,
    `- 文件：${SEM_FILE}`,
    '结论只进本地报告，不写进卡、不阻断交付。',
  ];
  if (notes.length) {
    lines.push(`- 作废 ${notes.length} 条：`);
    for (const n of notes.slice(0, 10)) lines.push(`  · ${n}`);
  }
  return lines.join('\n');
}

export function loadSemanticReview(out) {
  const f = path.join(out, SEM_FILE);
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
}

/** 按当前正文重算摘要，标出已过期的结论。 */
export function refreshSemanticStatus(out, stage) {
  const review = loadSemanticReview(out);
  if (!review) return null;
  const wb = Array.isArray(stage && stage.wb) ? stage.wb : [];
  let stale = 0;
  for (const e of review.entries || []) {
    const body = String((wb[e.index - 1] && wb[e.index - 1].value) || '');
    if (digestOf(body) !== e.digest) { e.status = 'stale'; stale += 1; } else e.status = 'fresh';
  }
  review.summary = { ...(review.summary || {}), stale };
  return review;
}

/** 交付报告里的一行；没有评审记录时提示怎么跑。 */
export function semanticReportLine(out, stage) {
  const review = refreshSemanticStatus(out, stage);
  if (!review) {
    return '语义评审：未跑（不阻断交付）。跑法：card_build semantic-pack → 子智能体逐组评审 → semantic-collect。';
  }
  const s = review.summary || {};
  return `语义评审：通过 ${s.pass || 0}／有歧义 ${s.ambiguous || 0}／不可执行 ${s.unusable || 0}／未评审 ${s.unreviewed || 0}／已过期 ${s.stale || 0}（本地 QA，不是平台实测；不阻断交付）`;
}

export function semanticStatusText(out, file) {
  const stage = readStage(out, file);
  const review = refreshSemanticStatus(out, stage);
  if (!review) return '还没有语义评审记录：先 semantic-pack 出任务包，评审后用 semantic-collect 回收。';
  const s = review.summary || {};
  return [
    `语义评审：通过 ${s.pass || 0}／有歧义 ${s.ambiguous || 0}／不可执行 ${s.unusable || 0}／未评审 ${s.unreviewed || 0}／已过期 ${s.stale || 0}／冲突 ${s.conflicts || 0}`,
    `生成时间：${review.generatedAt}`,
    '已过期＝条目正文改过、结论失效，需要重评。',
  ].join('\n');
}
