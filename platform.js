import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { normalizeReviewCard } from './vendor/lib/review.js';

export function normalizeSite(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('请输入不含凭据的站点地址');
  return url.origin;
}
function readCard(file) {
  if (!path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.json') throw new Error('需要 JSON 文件的绝对路径');
  const real = fs.realpathSync(file);
  const roots = (process.env.RP_CARD_ALLOWED_DIRS || process.cwd()).split(path.delimiter)
    .filter(dir => dir && fs.existsSync(dir)).map(dir => fs.realpathSync(dir));
  if (!roots.some(root => {
    const relative = path.relative(root, real);
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  })) throw new Error('文件不在允许目录中，请配置 RP_CARD_ALLOWED_DIRS');
  const stat = fs.statSync(real);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error('文件不可用或超过 16 MB');
  const card = JSON.parse(fs.readFileSync(real, 'utf8').replace(/^\uFEFF/, ''));
  if (!card || typeof card !== 'object' || Array.isArray(card)) throw new Error('卡片必须为 JSON 对象');
  return card;
}
export function cardSummary(raw) {
  const { card, meta } = normalizeReviewCard(raw);
  if (!meta.recognized) throw new Error('未识别到角色卡字段');
  const stable = value => Array.isArray(value) ? value.map(stable) :
    value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])])) : value;
  const hash = value => createHash('sha256').update(JSON.stringify(stable(value ?? null))).digest('hex');
  const fields = {};
  for (const key of ['title','desc','ppt','ptx','post_text','opening_statement','wb','built_in_css','rgx_rep','ai_variable_tmpl','ai_v_prompt','ai_v_json']) {
    fields[key] = { hash: hash(card[key]), size: typeof card[key] === 'string' || Array.isArray(card[key]) ? card[key].length : 0 };
  }
  for (const key of ['ext','bg_img','mobile_bg']) fields[key] = { hash: hash(card[key]) };
  const summary = raw.sum_info ?? raw.summary ?? raw.abstract ?? raw.abs_txt ?? raw.smry ?? '';
  fields.summary = { hash: hash(summary) };
  return { title: card.title, worldbookCount: card.wb.length, fields, rawHash: hash(raw) };
}
export function registerPlatform(server) {
  const respond = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });
  const guard = fn => async args => {
    try { return respond(fn(args)); }
    catch (e) { return { ...respond({ error: e.message }), isError: true }; }
  };
  server.registerTool('platform_prepare', {
    description: '检查用户指定的卡片文件和确认的风月站点，生成导入前核对摘要。不会打开浏览器。',
    inputSchema: { file: z.string(), site: z.string() }, annotations: { readOnlyHint: true }
  }, guard(({file, site}) => ({ site: normalizeSite(site), file, summary: cardSummary(readCard(file)) })));
  server.registerTool('platform_compare', {
    description: '比较本地卡片与保存后从平台取得的 JSON 文件。需使用实际读取或导出的平台内容。',
    inputSchema: { original: z.string(), saved: z.string() }, annotations: { readOnlyHint: true }
  }, guard(({original, saved}) => {
    const a = cardSummary(readCard(original)), b = cardSummary(readCard(saved));
    const differences = Object.keys(a.fields).filter(k => a.fields[k].hash !== b.fields[k].hash);
    return { matching: differences.length === 0, scope: 'normalized_core_fields',
      identicalJson: a.rawHash === b.rawHash, differences, original: a, saved: b };
  }));
}
