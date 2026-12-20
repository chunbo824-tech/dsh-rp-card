import fs from 'node:fs';
import path from 'node:path';
import { importCard, loadAliasTable } from './card-import.js';
import { lintWorldbook } from './core.js';
import { buildTurn } from './trigger-engine.js';

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

function safeName(title) {
  return (
    String(title || 'card')
      .replace(/[\\/:*?"<>|\s]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'card'
  );
}

function tokensOf(entry) {
  if (Number(entry.match_type) === 3) return [];
  const key = String(entry.key || '');
  const prefix = key.startsWith('_or_') ? 4 : key.startsWith('_and_') ? 5 : 0;
  const body = prefix ? key.slice(prefix) : key;
  return body.split('@wb@').map((x) => x.trim()).filter(Boolean);
}

function typeOf(entry) {
  if (Number(entry.match_type) === 3) return '正则';
  if (String(entry.key || '').startsWith('_and_')) return 'AND';
  if (String(entry.key || '').startsWith('_or_')) return 'OR';
  return '关键词';
}

function normalizeSamples(samples) {
  if (!Array.isArray(samples)) return [];
  return samples
    .map((s, i) => {
      if (typeof s === 'string') return { turn: i + 1, player: s, ai: '' };
      if (!s || typeof s !== 'object') return null;
      return {
        turn: Number(s.turn) || i + 1,
        player: String(s.player ?? ''),
        ai: String(s.ai ?? ''),
      };
    })
    .filter(Boolean);
}

function loadInput(args, out) {
  if (args.text !== undefined && args.text !== null) {
    const raw = typeof args.text === 'string' ? JSON.parse(args.text) : args.text;
    return { raw, source: '<text>' };
  }
  const file = args.file ? path.resolve(out, String(args.file)) : path.join(out, 'card.json');
  if (!fs.existsSync(file)) {
    throw new Error(`找不到卡文件：${file}。用 file/text 指定，或先导出 card.json。`);
  }
  return { raw: JSON.parse(fs.readFileSync(file, 'utf8')), source: file };
}

/** 只读 key 的结构预检：不跑样例，不判断语义死词。 */
function precheckKeys(wb) {
  const suspects = [];
  for (let i = 0; i < wb.length; i += 1) {
    const entry = wb[i] || {};
    const key = String(entry.key || '');
    const group = String(entry.group || '');
    if (Number(entry.match_type) !== 3) {
      if (/@wb(?!@)/.test(key)) {
        suspects.push({ index: i + 1, group, key, token: '', reasons: ['残缺分隔符：@wb 后缺 @'] });
      }
      if (!key.startsWith('_or_') && !key.startsWith('_and_') && /\s+(?:or|and)\s+/i.test(key)) {
        suspects.push({ index: i + 1, group, key, token: '', reasons: ['字面 or/and 分隔，不是 _or_/_and_ + @wb@'] });
      }
      if (key.startsWith('_or_') || key.startsWith('_and_')) {
        const prefix = key.startsWith('_or_') ? '_or_' : '_and_';
        if (!key.slice(prefix.length).split('@wb@').filter((x) => x !== '').length) {
          suspects.push({ index: i + 1, group, key, token: '', reasons: ['布尔前缀后没有有效词'] });
        }
      }
    }
  }
  return suspects;
}

/** 样例覆盖：条目是否被任一样例命中；OR/AND 每个词是否被任一样例命中。 */
function buildCoverage(wb, turns, scans) {
  const entries = wb.map((entry, i) => ({
    index: i + 1,
    id: entry.id ?? i + 1,
    group: entry.group || '',
    key: entry.key || '',
  }));
  const entryHit = new Set();
  for (const turn of turns) {
    for (const hit of turn.hits) entryHit.add(hit.id);
  }

  const tokens = [];
  wb.forEach((entry, i) => {
    const region = Number(entry.key_region ?? 6);
    for (const token of tokensOf(entry)) {
      tokens.push({ index: i + 1, group: entry.group || '', token, region });
    }
  });

  const tokenHit = new Set();
  for (const scan of scans) {
    for (const item of tokens) {
      const inUser = Boolean(item.region & 2) && scan.user.includes(item.token);
      const inAi = Boolean(item.region & 4) && scan.ai.includes(item.token);
      if (inUser || inAi) tokenHit.add(`${item.index}|${item.token}`);
    }
  }

  const entriesMissed = entries.filter((e) => !entryHit.has(e.id));
  const tokensMissed = tokens.filter((t) => !tokenHit.has(`${t.index}|${t.token}`));

  return {
    entriesTotal: entries.length,
    entriesHit: entryHit.size,
    entriesMissed,
    tokensTotal: tokens.length,
    tokensHit: tokenHit.size,
    tokensMissed,
  };
}

export function triggerCheckAction(args = {}, out = process.cwd()) {
  const { raw, source } = loadInput(args, out);
  const imported = importCard(raw, source, loadAliasTable());
  if (!imported.ok) {
    throw new Error(
      `卡字段不完整：缺少 ${imported.missing.join('、')}；已识别映射 ${JSON.stringify(imported.mapping)}。` +
        '本地写卡用 ppt/ptx/post_text/wb；平台导出件按别名表识别。',
    );
  }

  const card = imported.card;
  const wb = Array.isArray(card.wb) ? card.wb : [];
  const diagnostics = lintWorldbook(wb);
  const platformRequired = diagnostics.filter((d) => d.platformTestRequired);
  const precheck = precheckKeys(wb);

  const prePostText = `${card.ptx || ''}\n${card.post_text || ''}`;
  const prePostOverlap = [];
  for (let i = 0; i < wb.length; i += 1) {
    const entry = wb[i] || {};
    const hit = tokensOf(entry).filter((t) => prePostText.includes(t));
    if (hit.length) prePostOverlap.push({ index: i + 1, key: entry.key, tokens: hit });
  }

  const collisions = [];
  const seen = new Map();
  for (let i = 0; i < wb.length; i += 1) {
    const entry = wb[i] || {};
    const sig = `${Number(entry.match_type)}|${String(entry.key || '')}`;
    if (!seen.has(sig)) seen.set(sig, []);
    seen.get(sig).push(i + 1);
  }
  for (const [sig, indexes] of seen) {
    if (indexes.length > 1) collisions.push({ sig, indexes });
  }

  const samples = normalizeSamples(args.samples);
  const mode = String(args.mode || 'auto');
  const windowTurns = Math.max(1, Number(args.windowTurns) || 5);
  const rounds = Math.max(0, Number(args.rounds) || samples.length);
  const sampleSource =
    args.sampleSource === 'ai' ? 'AI 自测' : args.sampleSource === 'user' ? '用户输入' : '未声明';

  // 硬门：本地模拟必须已经问过样例来源；用户输入模式必须已经有用户样例。
  if (mode === 'simulate' && samples.length === 0) {
    throw new Error('simulate 模式没有样例：先问用户要原话（用户输入），或先生成 AI 自测样例；不能空跑。');
  }
  if (rounds > 0 && samples.length < rounds && mode !== 'static' && mode !== 'precheck') {
    throw new Error(`样例不足 ${rounds} 轮：先按约定把 ${rounds} 轮样例收齐，不要少跑或让 AI 代填用户轮次。`);
  }
  if (samples.length > 0 && mode !== 'static' && mode !== 'precheck' && !['user', 'ai'].includes(String(args.sampleSource || ''))) {
    throw new Error('跑本地模拟前必须先问用户样例来源：AI 自测，还是用户输入；未确认不跑。');
  }
  if (args.sampleSource === 'user' && samples.length === 0) {
    throw new Error('用户输入模式没有样例：先请用户贴出实际会说的话，不要替他生成。');
  }

  const doSimulate = mode !== 'static' && mode !== 'precheck' && samples.length > 0;

  const turns = [];
  const scans = [];
  if (doSimulate) {
    for (const sample of samples) {
      const built = buildTurn({
        card,
        playerInput: sample.player,
        lastAiOutput: sample.ai,
        history: [],
        windowTurns,
      });
      scans.push(built.scans);
      turns.push({
        turn: sample.turn,
        player: sample.player,
        ai: sample.ai,
        window: built.window,
        hits: built.hits.map((h) => ({
          id: h.entry.id,
          group: h.entry.group,
          key: h.entry.key,
          value_region: h.routes,
          user: h.matchedUser,
          ai: h.matchedAi,
          value: h.entry.value,
        })),
        system: built.system,
        ppt: card.ppt,
        pre: built.blocks.pre,
        post: built.blocks.post,
      });
    }
  }
  const coverage = turns.length ? buildCoverage(wb, turns, scans) : null;
  const hitVolumes = turns.map((t) => ({
    turn: t.turn,
    chars: t.hits.reduce((sum, h) => sum + String(h.value || '').length, 0),
  }));
  const totalHitChars = hitVolumes.reduce((sum, x) => sum + x.chars, 0);
  const avgHitChars = hitVolumes.length ? Math.round(totalHitChars / hitVolumes.length) : 0;
  const heaviest = hitVolumes.reduce((a, b) => (b.chars > a.chars ? b : a), { turn: '', chars: 0 });

  const dir = path.join(out, 'card-build', 'trigger-check');
  fs.mkdirSync(dir, { recursive: true });
  const report = path.join(dir, `${safeName(card.title)}-${stamp()}.md`);
  const live = path.join(dir, 'live.json');

  if (doSimulate) {
    fs.writeFileSync(
      live,
      JSON.stringify(
        {
          card: card.title,
          source,
          kind: 'local-check',
          sampleSource,
          rounds,
          coverage,
          updatedAt: new Date().toISOString(),
          turns,
        },
        null,
        2,
      ),
      'utf8',
    );
  }

  const lines = [];
  lines.push('# 触发词检查（本地检查）');
  lines.push('');
  lines.push('> 这是本地检查，不是平台实测。页面与报告都不代表平台已验证。');
  lines.push('> **诊断 0 条 ≠ 全部触发词有效**；必须看下面的「覆盖」。');
  lines.push('');
  lines.push(`- 卡：${card.title || '（未命名）'}`);
  lines.push(`- 来源：${source}`);
  lines.push(`- 格式：${imported.format}`);
  lines.push(`- 字段映射：${JSON.stringify(imported.mapping)}`);
  lines.push(`- 世界书：${wb.length} 条`);
  lines.push(`- 轮次：${rounds || '未声明'}；样例：${turns.length}；样例来源：${sampleSource}`);
  if (imported.missing.length) lines.push(`- 缺失字段：${imported.missing.join('、')}`);
  if (imported.unknownKeys.length) lines.push(`- 未识别键：${imported.unknownKeys.join('、')}`);
  lines.push('');

  lines.push('## 结构预检（只读 key，不跑模拟）');
  if (!precheck.length) {
    lines.push('- 未发现残缺分隔符、字面 or/and、空布尔词等结构问题。');
    lines.push('- 语义死词（如设定写错、AI 幻觉词）不能靠机械预检；需要全局模拟或语言模型做全局语义检查。');
  } else {
    for (const s of precheck) {
      const where = `wb[${s.index}]${s.group ? ' · ' + s.group : ''}`;
      const token = s.token ? `触发词「${s.token}」` : 'key 结构';
      lines.push(`- ${where}：${token} — ${s.reasons.join('；')}`);
    }
  }
  lines.push('');

  lines.push('## 静态诊断');
  if (!diagnostics.length) lines.push('- 无');
  for (const d of diagnostics) {
    const where = Number.isInteger(d.index) ? `wb[${d.index + 1}]` : '-';
    lines.push(`- **${d.id}** ${d.severity} · ${where} · ${d.message}`);
  }
  lines.push('');

  lines.push('## 条目表');
  lines.push('| # | group | 类型 | key | key_region | value_region | enable |');
  lines.push('|---|---|---|---|---|---|---|');
  for (let i = 0; i < wb.length; i += 1) {
    const e = wb[i] || {};
    lines.push(
      `| ${i + 1} | ${e.group || '—'} | ${typeOf(e)} | ${String(e.key || '').replace(/\|/g, '\\|')} | ${e.key_region ?? '—'} | ${e.value_region ?? '—'} | ${e.enable === false ? 'false' : 'true'} |`,
    );
  }
  lines.push('');

  lines.push('## 覆盖');
  if (!coverage) {
    lines.push('- 未跑模拟，无法证明覆盖；至少需要样例或真实玩家输入。');
  } else {
    lines.push(`- 样例来源：${sampleSource}；样例 ${turns.length} 条。`);
    lines.push(`- 条目覆盖：${coverage.entriesHit}/${coverage.entriesTotal}`);
    lines.push(`- 触发词覆盖：${coverage.tokensHit}/${coverage.tokensTotal}`);
    if (coverage.entriesMissed.length) {
      lines.push(`- 未覆盖条目：${coverage.entriesMissed.map((e) => `wb[${e.index}] ${e.group || '—'}`).join('；')}`);
    }
    if (coverage.tokensMissed.length) {
      lines.push(
        `- 样例未命中触发词：${coverage.tokensMissed.map((t) => `wb[${t.index}]「${t.token}」`).join('；')}（只代表这批样例没覆盖，不等于死词）`,
      );
    }
    if (sampleSource === 'AI 自测') {
      lines.push('- 注意：AI 自测只证明这些样例能命中；不能代表真实玩家会这么说。');
    }
  }
  lines.push('');

  lines.push('## 样例模拟');
  if (!turns.length) {
    lines.push('- 未提供 samples，或 mode=static/precheck；只做静态检查。');
  } else {
    for (const t of turns) {
      lines.push(`### 样例 ${t.turn}`);
      lines.push(`- 玩家：${t.player}`);
      if (t.ai) lines.push(`- 上一轮 AI：${t.ai.slice(0, 200)}${t.ai.length > 200 ? '…' : ''}`);
      if (!t.hits.length) lines.push('- 命中：无');
      for (const h of t.hits) {
        lines.push(`- 命中：wb[${h.id}] · ${h.group || '—'} · ${h.key} · ${h.user ? '用户' : ''}${h.ai ? (h.user ? '+AI' : 'AI') : ''}`);
      }
      lines.push(`- 注入：system ${t.system.length} 字 / pre ${t.pre.length} 字 / post ${t.post.length} 字`);
      lines.push(`- AI 窗口：${t.window.messages}/${t.window.turns}`);
      lines.push('');
    }
  }

  lines.push('## 命中体量');
  if (!turns.length) {
    lines.push('- 未跑模拟，无法统计命中体量。');
  } else {
    lines.push(`- 平均命中 ${avgHitChars} 字/轮；最重 ${heaviest.chars} 字（样例 ${heaviest.turn || '—'}）。`);
    lines.push('- 只统计命中条目的正文长度，不含 ppt / ptx / post；不是平台 token，也不是积分。');
  }
  lines.push('');

  lines.push('## 需平台实测');
  if (!platformRequired.length) {
    lines.push('- 本轮没有 WB214 条目。');
  } else {
    lines.push('- 以下条目本地检查无法确认平台行为，需玩家在平台实测有效并告知后才可 Pass：');
    for (const d of platformRequired) {
      lines.push(`  - wb[${d.index + 1}]：${d.message}`);
    }
  }
  lines.push('');
  lines.push('## 风险与未验证');
  if (prePostOverlap.length) {
    lines.push(`- 触发词出现在前置/后置词：${prePostOverlap.map((x) => `wb[${x.index}] ${x.tokens.join('/')}`).join('；')}`);
  }
  if (collisions.length) {
    lines.push(`- 相同 match_type+key 重复：${collisions.map((x) => x.sig).join('；')}`);
  }
  lines.push('- 未验证：AI 侧正则、AI 侧 $/\\z、depth 计数单位、probability/sort 语义、value_region pre/post 注入顺序。');
  lines.push('');
  lines.push('## 结论');
  lines.push('- 本地检查只覆盖结构、RE2 兼容层与样例模拟；平台是否触发仍以玩家平台实测为准。');
  lines.push('- 结构预检抓不到 AI 幻觉产生的语义死词；这类词要靠全局模拟或语言模型做全局语义检查。');
  if (coverage && (coverage.entriesHit < coverage.entriesTotal || coverage.tokensHit < coverage.tokensTotal)) {
    lines.push('- 本次有未覆盖条目/触发词，不能据此说「触发词都有效」；也不等于它们都是死词。');
  }
  lines.push('- 不改卡、不自动改触发词；按报告逐条判断。');
  fs.writeFileSync(report, lines.join('\n'), 'utf8');

  const coverageText = coverage
    ? `覆盖：条目 ${coverage.entriesHit}/${coverage.entriesTotal}，触发词 ${coverage.tokensHit}/${coverage.tokensTotal}；`
    : '未跑模拟（无覆盖数据）；';
  const output = [
    `本地检查完成：世界书 ${wb.length} 条；诊断 ${diagnostics.length} 条（需平台实测 ${platformRequired.length}）；${coverageText}轮次 ${rounds || '未声明'}；样例 ${turns.length}；样例来源 ${sampleSource}。`,
    `报告：${report}`,
    doSimulate ? `viewer 数据：${live}` : '未跑模拟：只做结构预检/诊断，未写 viewer 数据。',
  ].join('\n');

  return {
    ok: true,
    report,
    live: doSimulate ? live : '',
    output,
    diagnostics,
    platformRequired,
    precheck,
    coverage,
    sampleSource,
    rounds,
    turns,
  };
}
