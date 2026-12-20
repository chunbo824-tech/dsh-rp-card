import { z } from 'zod';
import { PARTS, lintStageJson } from './vendor/lib/core.js';

export const OWNED = {
  writing: ['title','summary','ppt','ptx','post_text','opening_statement','opening_mode','wb','bg_img','mobile_bg'],
  profile: ['desc'],
  chat: ['built_in_css','rgx_rep'],
  variables: ['ai_variable_tmpl','ai_v_prompt','ai_v_json','ext']
};
const entry = z.object({
  value: z.string(), key: z.string(), match_type: z.number(),
  key_region: z.number(), value_region: z.number(), enable: z.boolean()
}).passthrough();
const schemas = {
  writing: z.strictObject({
    title: z.string().min(1), summary: z.string().optional(),
    ppt: z.string().min(1), ptx: z.string().min(1), post_text: z.string().min(1),
    opening_statement: z.string().default(''),
    opening_mode: z.enum(['direct','initializer','fallback']).default('direct'),
    wb: z.array(entry).min(1), bg_img: z.string().optional(), mobile_bg: z.string().optional()
  }),
  profile: z.strictObject({ desc: z.string().min(1) }),
  chat: z.strictObject({ built_in_css: z.string().default(''), rgx_rep: z.array(z.record(z.string(), z.unknown())).default([]) }),
  variables: z.strictObject({
    ai_variable_tmpl: z.string(), ai_v_prompt: z.string(), ai_v_json: z.string(),
    ext: z.strictObject({ ai_variable_enabled: z.boolean() })
  })
};
export function stageSchema(part) {
  if (!PARTS.includes(part)) throw new Error('未知阶段');
  return z.toJSONSchema(schemas[part]);
}
export function validateStage(part, content) {
  const error = message => ({ id: 'STAGE_SCHEMA', severity: 'error', message });
  if (!PARTS.includes(part)) return [error('未知阶段')];
  const parsed = schemas[part].safeParse(content);
  if (!parsed.success) return parsed.error.issues.map(i => error(i.path.join('.') + ' ' + i.message));
  const c = parsed.data;
  if (part === 'writing' && c.opening_mode !== 'initializer' && !c.opening_statement.trim())
    return [error('direct 或 fallback 模式需要开场白')];
  if (part === 'chat' && !c.built_in_css.trim() && !c.rgx_rep.length)
    return [error('聊天页 CSS 与正则至少填写一项')];
  if (part === 'variables') {
    const filled = [c.ai_variable_tmpl, c.ai_v_prompt, c.ai_v_json].map(s => !!s.trim());
    if (c.ext.ai_variable_enabled ? filled.some(v => !v) : filled.some(Boolean))
      return [error('变量面板启用状态与三项内容不一致')];
  }
  const full = {
    title: '', ppt: '', ptx: '', post_text: '', opening_statement: '', desc: '',
    built_in_css: '', ai_variable_tmpl: '', ai_v_prompt: '', ai_v_json: '',
    wb: [], rgx_rep: [], ext: { ai_variable_enabled: false }, ...c
  };
  try { return lintStageJson(part, full); }
  catch { return [error('阶段内容无法完成校验')]; }
}
export function validateBundle(stages, { requireProfile = false } = {}) {
  const issues = [];
  if (stages.writing?.opening_mode === 'initializer' || stages.writing?.opening_mode === 'fallback') {
    if (!stages.profile && !requireProfile) return issues;
    const html = stages.profile?.desc || '';
    if (!/<(?:html|body|div|main|section)\b/i.test(html))
      issues.push({ id: 'OPEN_INIT', severity: 'error', message: '初始化开场模式需要档案页 HTML' });
    else if (!/clipboard|execCommand/i.test(html))
      issues.push({ id: 'OPEN_COPY', severity: 'warning', message: '请核对初始化页是否提供可复制的开场指令' });
  }
  return issues;
}
