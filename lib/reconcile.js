// 人工修改对账：规范化、对象级哈希、manifest、增量 diff 与基线快照。
// 目标不是记录“谁改了什么”，而是用当前文件 + 可重建的 manifest 判断“哪里变了”。
import fs from 'node:fs';
import path from 'node:path';
import { pickField, pickPanelFlag, normalizeLoreEntry, readOpeningStatements, sha256 } from './core.js';
import { parseRecord } from './library/records.js';

export const MANIFEST_FILE = '.card-build/reconcile-manifest.json';
const REPORT_DIR = '.card-build/reconcile';
const BASELINE_DIR = '.card-build/baselines';
const MAX_BASELINES = 3;

const STRING_FIELDS = [
  'title', 'summary', 'ppt', 'ptx', 'post_text', 'opening_statement',
  'desc', 'built_in_css', 'ai_variable_tmpl', 'ai_v_prompt', 'ai_v_json',
];
const ROOT_CARD_FILES = [
  'part-1-writing.json', 'part-2-description.json', 'part-3-chat.json',
  'part-4-variable.json', 'card.json',
];
const SOURCE_ORIGINS = ['upload', 'platform', 'chat', 'filesystem', 'manual', 'unknown'];

const text = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const normalizeText = (v) => text(v).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stable(value[key]);
    return out;
  }
  return value;
}

const hashValue = (value) => sha256(JSON.stringify(stable(value)));

function summaryOf(source) {
  const direct = pickField(source, 'summary');
  if (typeof direct === 'string') return direct;
  for (const key of ['sum_info', 'abs_txt', 'smry', 'abstract']) {
    if (typeof source[key] === 'string') return source[key];
  }
  return '';
}

function normalizeEntry(entry) {
  const normalized = normalizeLoreEntry(entry);
  if (entry && Array.isArray(entry.key)) {
    normalized.key = entry.key.length ? `_or_${entry.key.join('@wb@')}` : '';
  }
  return normalized;
}

export function normalizeCard(source) {
  const raw = source && typeof source === 'object' && !Array.isArray(source) ? source : {};
  const card = {};
  for (const field of STRING_FIELDS) {
    const value = field === 'summary'
      ? summaryOf(raw)
      : field === 'opening_statement'
        ? readOpeningStatements(raw).items.join('\n\n')
        : pickField(raw, field);
    card[field] = normalizeText(value);
  }
  const wb = pickField(raw, 'wb');
  card.wb = Array.isArray(wb) ? wb.map(normalizeEntry) : [];
  const rgx = pickField(raw, 'rgx_rep');
  card.rgx_rep = Array.isArray(rgx) ? rgx.map(stable) : [];
  card.ext = { ai_variable_enabled: pickPanelFlag(raw) === true };
  return card;
}

function entryIdentity(entry) {
  return `${text(entry.group)}|${text(entry.match_type)}|${text(entry.key)}`;
}

function entryLabel(entry) {
  const key = text(entry.key).slice(0, 36);
  const group = text(entry.group);
  return group ? `${group}（${key || '无 key'}）` : key || '（无 key）';
}

function entryDigest(entry) {
  return {
    hash: hashValue(entry),
    identity: entryIdentity(entry),
    valueHash: hashValue(entry.value),
    label: entryLabel(entry),
  };
}

export function digestCard(card) {
  const fields = {};
  for (const field of STRING_FIELDS) fields[field] = sha256(card[field]);
  fields.wb = hashValue(card.wb);
  fields.rgx_rep = hashValue(card.rgx_rep);
  fields.ext = hashValue(card.ext);
  return {
    canonicalHash: hashValue(card),
    fields,
    entries: card.wb.map(entryDigest),
  };
}

function lineSummary(before, after) {
  const a = normalizeText(before).split('\n');
  const b = normalizeText(after).split('\n');
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) suffix += 1;
  const removed = a.length - prefix - suffix;
  const added = b.length - prefix - suffix;
  return { changed: removed > 0 || added > 0, added, removed, firstChangedLine: prefix + 1 };
}

export function matchEntries(before, after) {
  const prev = Array.isArray(before) ? before.slice() : [];
  const next = Array.isArray(after) ? after.slice() : [];
  const prevUsed = new Array(prev.length).fill(false);
  const nextUsed = new Array(next.length).fill(false);
  const modified = [];

  const take = (map, key, index) => {
    const list = map.get(key);
    if (!list) return null;
    const hit = list.shift();
    if (hit == null) return null;
    prevUsed[hit] = true;
    nextUsed[index] = true;
    return hit;
  };

  const byHash = new Map();
  prev.forEach((entry, index) => {
    const hash = entry.hash || hashValue(entry);
    if (!byHash.has(hash)) byHash.set(hash, []);
    byHash.get(hash).push(index);
  });
  for (let i = 0; i < next.length; i += 1) {
    take(byHash, next[i].hash || hashValue(next[i]), i);
  }

  const byIdentity = new Map();
  prev.forEach((entry, index) => {
    if (prevUsed[index]) return;
    const key = entry.identity || entryIdentity(entry);
    if (!byIdentity.has(key)) byIdentity.set(key, []);
    byIdentity.get(key).push(index);
  });
  for (let i = 0; i < next.length; i += 1) {
    if (nextUsed[i]) continue;
    const hit = take(byIdentity, next[i].identity || entryIdentity(next[i]), i);
    if (hit != null) modified.push({ before: prev[hit], after: next[i] });
  }

  const byValue = new Map();
  prev.forEach((entry, index) => {
    if (prevUsed[index]) return;
    const key = entry.valueHash || hashValue(entry.value);
    if (!byValue.has(key)) byValue.set(key, []);
    byValue.get(key).push(index);
  });
  for (let i = 0; i < next.length; i += 1) {
    if (nextUsed[i]) continue;
    const hit = take(byValue, next[i].valueHash || hashValue(next[i].value), i);
    if (hit != null) modified.push({ before: prev[hit], after: next[i] });
  }

  return {
    modified,
    added: next.filter((_, index) => !nextUsed[index]),
    deleted: prev.filter((_, index) => !prevUsed[index]),
  };
}

function fieldDiffs(before, after) {
  const changes = [];
  for (const field of STRING_FIELDS) {
    if (!before || !after || before[field] === after[field]) continue;
    changes.push({ field, ...lineSummary(before[field], after[field]) });
  }
  return changes;
}

function relOf(out, abs) {
  return path.relative(out, abs).split(path.sep).join('/');
}

function absOf(out, rel) {
  const abs = path.resolve(out, rel);
  const root = path.resolve(out);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`路径越界：${rel}`);
  return abs;
}

function safeMtime(stat) {
  return Math.round(stat.mtimeMs);
}

function discoverFiles(out) {
  const rels = new Set(ROOT_CARD_FILES);
  const ignore = new Set(['package.json', 'package-lock.json', 'tsconfig.json', 'jsconfig.json']);
  const rootEntries = fs.readdirSync(out, { withFileTypes: true });
  for (const item of rootEntries) {
    if (!item.isFile() || !item.name.endsWith('.json') || ignore.has(item.name)) continue;
    rels.add(item.name);
  }
  for (const dir of ['records', 'sources']) {
    const abs = path.join(out, '.card-build', 'library', dir);
    if (!fs.existsSync(abs)) continue;
    for (const item of fs.readdirSync(abs, { withFileTypes: true })) {
      if (item.isFile()) rels.add(relOf(out, path.join(abs, item.name)));
    }
  }
  rels.add('.card-build/library/wb-entries.json');
  return [...rels].filter((rel) => {
    const abs = absOf(out, rel);
    return fs.existsSync(abs) && fs.statSync(abs).isFile();
  });
}

function kindOf(rel) {
  if (rel === '.card-build/library/wb-entries.json') return 'wb-entries';
  if (rel.startsWith('.card-build/library/records/')) return 'record';
  if (rel.startsWith('.card-build/library/sources/')) {
    return rel.endsWith('.json') ? 'source-json' : 'source-text';
  }
  return 'card';
}

function readCardFile(abs) {
  const raw = fs.readFileSync(abs, 'utf8');
  try {
    const card = normalizeCard(JSON.parse(raw));
    return { canonical: card, digest: digestCard(card) };
  } catch (e) {
    return { canonical: null, digest: null, error: e.message };
  }
}

function readRecordFile(abs) {
  const raw = fs.readFileSync(abs, 'utf8');
  try {
    const record = parseRecord(raw);
    const meta = {};
    for (const key of Object.keys(record)) {
      if (key !== 'body' && key !== 'evidence') meta[key] = record[key];
    }
    return {
      record: {
        metaHash: hashValue(meta),
        bodyHash: sha256(text(record.body)),
        evidenceHash: hashValue(record.evidence || []),
        evidenceRefs: (record.evidence || [])
          .map((ev) => (ev && ev.source_id ? `${ev.source_id}/${ev.unit_id}` : ''))
          .filter(Boolean),
      },
    };
  } catch (e) {
    return { error: e.message };
  }
}

function readSourceJson(abs) {
  const raw = fs.readFileSync(abs, 'utf8');
  try {
    const meta = JSON.parse(raw);
    return { source: { id: meta.id || '', unitsHash: hashValue(meta.units || []) }, unitsHash: hashValue(meta.units || []) };
  } catch (e) {
    return { error: e.message };
  }
}

function readWbEntries(abs) {
  const raw = fs.readFileSync(abs, 'utf8');
  try {
    const data = JSON.parse(raw);
    const entries = Array.isArray(data.meta) ? data.meta : Array.isArray(data.entries) ? data.entries : [];
    return { wbEntries: { count: entries.length, hash: hashValue(entries) } };
  } catch (e) {
    return { error: e.message };
  }
}

function readTracked(out, rel, kind, previous, deep) {
  const abs = absOf(out, rel);
  const stat = fs.statSync(abs);
  const sig = { size: stat.size, mtimeMs: safeMtime(stat) };
  if (!deep && previous && previous.size === sig.size && previous.mtimeMs === sig.mtimeMs) {
    return previous;
  }
  const data = { rel, kind, ...sig, rawHash: sha256(fs.readFileSync(abs).toString('base64')) };
  if (kind === 'card') {
    const parsed = readCardFile(abs);
    data.canonical = parsed.canonical;
    data.canonicalHash = parsed.digest ? parsed.digest.canonicalHash : '';
    data.fields = parsed.digest ? parsed.digest.fields : null;
    data.entries = parsed.digest ? parsed.digest.entries : null;
    data.error = parsed.error;
  } else if (kind === 'record') Object.assign(data, readRecordFile(abs));
  else if (kind === 'source-json') Object.assign(data, readSourceJson(abs));
  else if (kind === 'wb-entries') Object.assign(data, readWbEntries(abs));
  return data;
}

export function scan(out, { deep = false } = {}) {
  const manifest = readManifest(out);
  const previous = manifest && manifest.files ? manifest.files : {};
  const files = {};
  for (const rel of discoverFiles(out)) {
    const kind = kindOf(rel);
    files[rel] = readTracked(out, rel, kind, previous[rel], deep);
  }
  return { files, previous };
}

export function readManifest(out) {
  const file = path.join(out, MANIFEST_FILE);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function compare(previous, current) {
  const added = [];
  const deleted = [];
  const modified = [];
  const prevFiles = previous && previous.files ? previous.files : {};
  for (const [rel, data] of Object.entries(current.files)) {
    const before = prevFiles[rel];
    if (!before) added.push(data);
    else if (before.rawHash !== data.rawHash || before.canonicalHash !== data.canonicalHash) {
      modified.push({ before, after: data });
    }
  }
  for (const [rel, before] of Object.entries(prevFiles)) {
    if (!current.files[rel]) deleted.push(before);
  }

  // 平台回传可能换文件名：内容 hash 相同的一对新文件/旧文件视为“路径变化”，不是一删一增。
  const renamed = [];
  const keepAdded = [];
  const usedDeleted = new Set();
  for (const after of added) {
    const key = after.canonicalHash || after.rawHash;
    const index = deleted.findIndex((before, i) => !usedDeleted.has(i) && (before.canonicalHash || before.rawHash) === key);
    if (index >= 0) {
      usedDeleted.add(index);
      renamed.push({ before: deleted[index], after });
    } else {
      keepAdded.push(after);
    }
  }
  return {
    added: keepAdded,
    deleted: deleted.filter((_, index) => !usedDeleted.has(index)),
    modified,
    renamed,
  };
}

function describeCardChange(before, after) {
  if (before.canonicalHash && after.canonicalHash && before.canonicalHash === after.canonicalHash) {
    return ['内容未变（仅字段名/文件格式变化）'];
  }
  const lines = [];
  if (before.canonical && after.canonical) {
    for (const change of fieldDiffs(before.canonical, after.canonical)) {
      if (change.added || change.removed) {
        lines.push(`${change.field}：+${change.added}/-${change.removed} 行（首变第 ${change.firstChangedLine} 行）`);
      } else {
        lines.push(`${change.field}：已变化`);
      }
    }
    if (before.canonical.ext.ai_variable_enabled !== after.canonical.ext.ai_variable_enabled) {
      lines.push('ext.ai_variable_enabled：已变化');
    }
    if (JSON.stringify(before.canonical.rgx_rep) !== JSON.stringify(after.canonical.rgx_rep)) {
      lines.push('rgx_rep：已变化');
    }
    if (before.entries && after.entries) {
      const diff = matchEntries(before.entries, after.entries);
      if (diff.added.length || diff.deleted.length || diff.modified.length) {
        const bits = [`+${diff.added.length}`, `-${diff.deleted.length}`, `~${diff.modified.length}`];
        lines.push(`世界书：${bits.join('/')}`);
        if (diff.added.length) lines.push(`  新增：${diff.added.slice(0, 5).map((e) => e.label).join('；')}`);
        if (diff.deleted.length) lines.push(`  删除：${diff.deleted.slice(0, 5).map((e) => e.label).join('；')}`);
        if (diff.modified.length) lines.push(`  修改：${diff.modified.slice(0, 5).map((x) => x.after.label).join('；')}`);
      }
    }
  }
  return lines.length ? lines : ['内容有变化（无法细分字段）'];
}

function describeRecordChange(before, after) {
  const lines = [];
  if (!before.record || !after.record) return ['条目格式变化或无法解析'];
  if (before.record.metaHash !== after.record.metaHash) lines.push('元数据变化');
  if (before.record.bodyHash !== after.record.bodyHash) lines.push('正文变化');
  if (before.record.evidenceHash !== after.record.evidenceHash) lines.push('证据变化');
  return lines.length ? lines : ['条目已变化'];
}

function describeSourceChange(before, after) {
  if (before.error || after.error) return ['材料无法解析'];
  if (after.kind === 'source-json') {
    if (before.unitsHash !== after.unitsHash) return ['单元结构变化'];
    return ['材料元数据变化'];
  }
  return ['材料内容变化'];
}

function renderReport(changes, current, manifest) {
  const lines = [];
  lines.push(`基线：${manifest.baselineId || '—'}｜source：${manifest.source || 'unknown'}｜建立：${manifest.createdAt || '—'}`);
  lines.push(`跟踪：${Object.keys(current.files).length} 个文件；变化：新增 ${changes.added.length} / 修改 ${changes.modified.length} / 删除 ${changes.deleted.length}${changes.renamed.length ? ` / 路径变化 ${changes.renamed.length}` : ''}`);
  for (const data of changes.added) lines.push(`+ ${data.rel}（${data.kind}）`);
  for (const data of changes.deleted) lines.push(`- ${data.rel}（${data.kind}）`);
  for (const { before, after } of changes.renamed) lines.push(`→ ${before.rel} 移到 ${after.rel}（内容相同）`);
  for (const { before, after } of changes.modified) {
    lines.push(`~ ${after.rel}（${after.kind}）`);
    let details = [];
    if (after.kind === 'card') details = describeCardChange(before, after);
    else if (after.kind === 'record') details = describeRecordChange(before, after);
    else if (after.kind === 'source-json' || after.kind === 'source-text') details = describeSourceChange(before, after);
    else if (after.kind === 'wb-entries') details = ['条目摘要变化'];
    for (const line of details) lines.push(`  ${line}`);
  }
  return lines;
}

export function reconcileAction(out, args = {}) {
  const manifest = readManifest(out);
  if (!manifest) {
    return '尚无基线：先运行 `card_build baseline --source upload|platform|chat|filesystem` 建立当前版本基线。';
  }
  const current = scan(out, { deep: args.deep === true });
  const changes = compare(manifest, current);
  const total = changes.added.length + changes.modified.length + changes.deleted.length + changes.renamed.length;
  const lines = total ? renderReport(changes, current, manifest) : [
    `与基线 ${manifest.baselineId || '—'} 一致；跟踪 ${Object.keys(current.files).length} 个文件。`,
  ];
  const report = {
    at: new Date().toISOString(),
    baselineId: manifest.baselineId || '',
    changed: total,
    files: {
      added: changes.added.map((x) => x.rel),
      modified: changes.modified.map((x) => x.after.rel),
      deleted: changes.deleted.map((x) => x.rel),
      renamed: changes.renamed.map((x) => ({ from: x.before.rel, to: x.after.rel })),
    },
    detail: lines,
  };
  writeJson(path.join(out, REPORT_DIR, 'last.json'), report);
  fs.mkdirSync(path.join(out, REPORT_DIR), { recursive: true });
  fs.writeFileSync(path.join(out, REPORT_DIR, 'last.md'), `# 人工修改对账\n\n${lines.join('\n')}\n`, 'utf8');
  if (total) lines.push('', '未更新基线；无异常时运行 `card_build baseline --source ...` 作为新基线；有异常先处理。');
  return lines.join('\n');
}

function copyInto(out, rel, destRoot) {
  if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) throw new Error(`非法相对路径：${rel}`);
  const from = absOf(out, rel);
  const to = path.resolve(destRoot, 'files', rel);
  const root = path.resolve(destRoot);
  if (!to.startsWith(root + path.sep)) throw new Error(`路径越界：${rel}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function pruneBaselines(root) {
  if (!fs.existsSync(root)) return;
  const dirs = fs.readdirSync(root, { withFileTypes: true })
    .filter((x) => x.isDirectory())
    .map((x) => x.name)
    .sort();
  while (dirs.length > MAX_BASELINES) {
    fs.rmSync(path.join(root, dirs.shift()), { recursive: true, force: true });
  }
}

function snapshotTo(out, id, source, files, manifest) {
  const dir = path.join(out, BASELINE_DIR, id);
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  for (const rel of Object.keys(files)) copyInto(out, rel, dir);
  const meta = { ...manifest, baselineId: id, source, files };
  writeJson(path.join(dir, 'manifest.json'), meta);
  return dir;
}

export function baselineAction(out, args = {}) {
  const source = SOURCE_ORIGINS.includes(String(args.source || '')) ? String(args.source) : 'manual';
  const current = scan(out, { deep: true });
  const files = current.files;
  if (!Object.keys(files).length) return '没有可跟踪文件：先交付或导入一份卡。';
  const old = readManifest(out);
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${hashValue({ files }).slice(0, 6)}`;
  const manifest = {
    version: 1,
    baselineId: id,
    source,
    createdAt: new Date().toISOString(),
    files,
  };
  snapshotTo(out, id, source, files, manifest);
  writeJson(path.join(out, MANIFEST_FILE), manifest);
  pruneBaselines(path.join(out, BASELINE_DIR));
  return [
    `已建立新基线 ${id}（source=${source}）；跟踪 ${Object.keys(files).length} 个文件。`,
    old ? `上一基线 ${old.baselineId || '—'} 已快照；需要回退时运行 \`card_build restore --id <旧基线>\`。` : '',
    `报告：${REPORT_DIR}/last.md（对账）；基线快照：${BASELINE_DIR}/${id}/files/`,
  ].filter(Boolean).join('\n');
}

export function restoreAction(out, args = {}) {
  const id = String(args.id || '').trim();
  if (!id) throw new Error('restore 需要 --id <基线 id>；不知道 id 时看 .card-build/baselines/ 目录。');
  if (!/^[a-zA-Z0-9._-]+$/.test(id)) throw new Error(`restore 的基线 id 不合法：${id}`);
  const dir = path.join(out, BASELINE_DIR, id);
  const manifestFile = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) throw new Error(`找不到基线 ${id}：${manifestFile}`);
  const baseline = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const current = scan(out, { deep: true });
  const preId = `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  snapshotTo(out, preId, 'pre-restore', current.files, { version: 1, baselineId: preId, source: 'pre-restore', createdAt: new Date().toISOString(), files: current.files });
  for (const rel of Object.keys(baseline.files || {})) {
    if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) continue;
    const from = path.join(dir, 'files', rel);
    const to = absOf(out, rel);
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  writeJson(path.join(out, MANIFEST_FILE), baseline);
  pruneBaselines(path.join(out, BASELINE_DIR));
  return `已回退到基线 ${id}；回退前的当前版本已快照为 ${preId}。`;
}
