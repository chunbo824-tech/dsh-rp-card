/**
 * cardtest/import-card.mjs
 *
 * 本地写卡：工具使用的就是写卡字段名（ppt / ptx / post_text / wb），不做翻译。
 * 外部导入：平台导出件可能有别名（pre_pt / pre_text / post_tx / world_bk ...），
 *           复用插件已有字段别名表 references/platform-fields.json 识别。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readOpeningStatements } from './core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_ALIAS_PATH =
  process.env.RP_CARD_PLATFORM_FIELDS ||
  path.join(HERE, '..', 'references', 'platform-fields.json');

export const WRITING_IDS = [
  'title',
  'summary',
  'ppt',
  'ptx',
  'post_text',
  'opening_statement',
  'wb',
];

export function loadAliasTable(aliasPath = DEFAULT_ALIAS_PATH) {
  return JSON.parse(fs.readFileSync(aliasPath, 'utf8'));
}

function candidates(field) {
  return [...new Set([field.v2Key, ...(field.aliases || []), field.id].filter(Boolean))];
}

/**
 * @param {object} data 平台导出件或本地写卡对象
 * @param {string} source 来源路径（只用于报告）
 * @param {object} table 别名表
 */
export function importCard(data, source = '', table = loadAliasTable()) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('卡不是 JSON 对象');
  }

  const fields = Array.isArray(table.fields) ? table.fields : [];
  const byId = new Map(fields.map((field) => [field.id, field]));
  const local =
    Object.prototype.hasOwnProperty.call(data, 'ppt') ||
    Object.prototype.hasOwnProperty.call(data, 'wb');

  const card = {
    title: '',
    summary: '',
    ppt: '',
    ptx: '',
    post_text: '',
    opening_statement: '',
    wb: [],
  };
  const mapping = {};
  const missing = [];
  const used = new Set();

  for (const id of WRITING_IDS) {
    const field = byId.get(id);
    if (!field) {
      missing.push(id);
      continue;
    }

    let key = null;
    let importedValue;
    if (id === 'opening_statement') {
      if (local && Object.prototype.hasOwnProperty.call(data, id)) {
        key = id;
        importedValue = typeof data[id] === 'string' ? data[id] : '';
      } else {
        // 平台正文在数组字段（sq / suggest_q / sug_q）；opening_statement/ost 等只是按钮文案。
        const opening = readOpeningStatements(data);
        if (opening.sourceKey) {
          key = opening.sourceKey;
          importedValue = opening.items.join('\n\n');
        }
      }
      if (key == null) {
        missing.push(id);
        continue;
      }
      mapping[id] = key;
      used.add(key);
      card[id] = importedValue;
      continue;
    }
    if (local && Object.prototype.hasOwnProperty.call(data, id)) {
      // 本地写卡：字段名一致，原样取用
      key = id;
    } else {
      for (const candidate of candidates(field)) {
        if (Object.prototype.hasOwnProperty.call(data, candidate)) {
          key = candidate;
          break;
        }
      }
    }

    if (key == null) {
      missing.push(id);
      continue;
    }

    mapping[id] = key;
    used.add(key);
    card[id] = data[key];
  }

  if (!Array.isArray(card.wb)) card.wb = [];
  card.wb = card.wb.map((entry, index) => ({
    ...entry,
    id: entry.id ?? index + 1,
  }));

  const topKeys = Object.keys(data);
  const knownCandidates = new Set();
  for (const field of fields) {
    for (const candidate of candidates(field)) knownCandidates.add(candidate);
  }

  const unknownKeys = topKeys.filter((key) => !knownCandidates.has(key));
  const notUsedKeys = topKeys.filter((key) => !used.has(key));

  const stats = {
    format: local ? 'local' : 'platform',
    wb: card.wb.length,
    pptChars: String(card.ppt || '').length,
    ptxChars: String(card.ptx || '').length,
    postTextChars: String(card.post_text || '').length,
    openingChars: String(card.opening_statement || '').length,
  };

  const ok = !missing.includes('ppt') && !missing.includes('wb');

  return {
    ok,
    format: stats.format,
    mapping,
    missing,
    unknownKeys,
    notUsedKeys,
    stats,
    card: {
      ...card,
      source,
      format: stats.format,
      mapping,
    },
    source,
  };
}
