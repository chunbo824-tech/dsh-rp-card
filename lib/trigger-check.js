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
  const doSimulate = mode !== 'static' && samples.length > 0;

  const turns = [];
  if (doSimulate) {
    for (const sample of samples) {
      const built = buildTurn({
        card,
        playerInput: sample.player,
        lastAiOutput: sample.ai,
        history: [],
        windowTurns,
      });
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
  lines.push('');
  lines.push(`- 卡：${card.title || '（未命名）'}`);
  lines.push(`- 来源：${source}`);
  lines.push(`- 格式：${imported.format}`);
  lines.push(`- 字段映射：${JSON.stringify(imported.mapping)}`);
  lines.push(`- 世界书：${wb.length} 条`);
  if (imported.missing.length) lines.push(`- 缺失字段：${imported.missing.join('、')}`);
  if (imported.unknownKeys.length) lines.push(`- 未识别键：${imported.unknownKeys.join('、')}`);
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
  lines.push('## 样例模拟');
  if (!turns.length) {
    lines.push('- 未提供 samples，或 mode=static；只做静态检查。');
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
  lines.push('- 不改卡、不自动改触发词；按报告逐条判断。');
  fs.writeFileSync(report, lines.join('\n'), 'utf8');

  const output = [
    `本地检查完成：世界书 ${wb.length} 条；诊断 ${diagnostics.length} 条（需平台实测 ${platformRequired.length}）；样例 ${turns.length}。`,
    `报告：${report}`,
    doSimulate ? `viewer 数据：${live}` : '未提供 samples：只做静态检查，未写 viewer 数据。',
  ].join('\n');

  return {
    ok: true,
    report,
    live: doSimulate ? live : '',
    output,
    diagnostics,
    platformRequired,
    turns,
  };
}
