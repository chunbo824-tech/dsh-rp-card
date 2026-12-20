import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { PARTS, toPlatform, pickBackground, lintCard } from './vendor/lib/core.js';
import { validateStage, validateBundle, OWNED } from './stage-validation.js';
import { withNativeOpening } from './fengyue-format.js';

const root = path.resolve(process.env.RP_CARD_DATA_DIR || './data');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function file(id) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) throw new Error('无效项目 ID');
  return path.join(root, id + '.json');
}
function save(p) {
  fs.mkdirSync(root, { recursive: true });
  const target = file(p.id);
  const temp = target + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(p, null, 2), { flag: 'wx' });
  fs.renameSync(temp, target);
}
export function createProject(title) {
  const p = { id: randomUUID(), title, stages: {}, approved: {}, dependencies: {}, stale: [] };
  save(p); return p;
}
export function getProject(id) { return JSON.parse(fs.readFileSync(file(id), 'utf8')); }
export function projectStatus(id) {
  const p = getProject(id);
  return { ...p, revisions: Object.fromEntries(Object.entries(p.stages).map(([k,v]) => [k, digest(v)])) };
}
function locked(id, fn) {
  const lock = file(id) + '.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx'); }
  catch (e) { if (e.code === 'EEXIST') throw new Error('项目正在更新，请稍后重试'); throw e; }
  try { return fn(); }
  finally { fs.closeSync(fd); fs.unlinkSync(lock); }
}
function dependenciesOf(p, part) {
  return Object.fromEntries(PARTS.slice(0, PARTS.indexOf(part)).map(k => [k, p.stages[k] ? digest(p.stages[k]) : null]));
}
export function deliver(id, part, content) {
  return locked(id, () => deliverLocked(id, part, content));
}
function deliverLocked(id, part, content) {
  const p = getProject(id);
  p.dependencies ||= {};
  p.stale ||= [];
  const index = PARTS.indexOf(part);
  if (index < 0) throw new Error('未知阶段');
  for (const earlier of PARTS.slice(0, index)) {
    if (!p.stages[earlier] || (p.stale || []).includes(earlier)) throw new Error('请先提交 ' + earlier);
  }
  const issues = validateStage(part, content);
  if (issues.some(i => i.severity === 'error')) return { accepted: false, issues };
  p.stages[part] = content;
  p.dependencies[part] = dependenciesOf(p, part);
  p.stale = p.stale.filter(k => k !== part);
  for (const later of PARTS.slice(index)) {
    delete p.approved[later];
    if (later !== part && p.stages[later] && !p.stale.includes(later)) p.stale.push(later);
  }
  save(p);
  return { accepted: true, revision: digest(content), issues };
}
export function approve(id, part, revision) {
  return locked(id, () => approveLocked(id, part, revision));
}
export function approveBundle(id, revisions) {
  return locked(id, () => {
    const p = getProject(id);
    const parts = PARTS.filter(k => Object.hasOwn(revisions, k));
    if (!parts.length) throw new Error('请提供要确认的阶段版本');
    for (const part of parts) {
      if (!p.stages[part] || (p.stale || []).includes(part) || digest(p.stages[part]) !== revisions[part] ||
          JSON.stringify(p.dependencies?.[part]) !== JSON.stringify(dependenciesOf(p, part)))
        throw new Error('阶段版本或依赖已变更：' + part);
      for (const earlier of PARTS.slice(0, PARTS.indexOf(part))) {
        if (!parts.includes(earlier) && !isApproved(p, earlier)) throw new Error('前置阶段尚未确认：' + earlier);
      }
      p.approved[part] = revisions[part];
    }
    const issues = validateBundle(p.stages);
    if (issues.some(i => i.severity === 'error')) throw new Error(JSON.stringify(issues));
    save(p);
    return { approved: parts, issues };
  });
}
function isApproved(p, part) {
  return Boolean(p.stages[part] && p.approved[part] === digest(p.stages[part]) &&
    !(p.stale || []).includes(part) &&
    JSON.stringify(p.dependencies?.[part]) === JSON.stringify(dependenciesOf(p, part)));
}
function approveLocked(id, part, revision) {
  const p = getProject(id);
  if (!PARTS.includes(part) || !p.stages[part] || digest(p.stages[part]) !== revision) throw new Error('阶段不存在或版本已变更');
  if ((p.stale || []).includes(part) || JSON.stringify(p.dependencies?.[part]) !== JSON.stringify(dependenciesOf(p, part))) throw new Error('阶段依赖已过期，请重新提交');
  for (const earlier of PARTS.slice(0, PARTS.indexOf(part))) if (!isApproved(p, earlier)) throw new Error('前置阶段尚未确认');
  p.approved[part] = revision; save(p); return { approved: part, revision };
}
export function assemble(id) {
  const p = getProject(id);
  const required = PARTS.slice(0, 3);
  if (p.stages.variables) required.push('variables');
  for (const part of required) {
    if (!isApproved(p, part)) throw new Error('阶段尚未确认或依赖已过期：' + part);
  }
  const card = { rgx_rep: [], built_in_css: '', ext: { ai_variable_enabled: false } };
  for (const part of required) {
    const fields = {
      writing: ['title','summary','ppt','ptx','post_text','opening_statement','wb'],
      profile: ['desc'], chat: ['built_in_css','rgx_rep'],
      variables: ['ai_variable_tmpl','ai_v_prompt','ai_v_json','ext']
    }[part];
    for (const key of fields) if (key in p.stages[part]) card[key] = p.stages[part][key];
    for (const [key, value] of Object.entries(pickBackground(p.stages[part]))) {
      if (!card[key]) card[key] = value;
    }
  }
  // Avoid executing user-supplied regular expressions against the prompt.
  const issues = lintCard(card, { requireMainPrompt: true });
  if (issues.some(i => i.severity === 'error')) throw new Error('组装校验失败：' + JSON.stringify(issues.filter(i => i.severity === 'error')));
  const issues2 = validateBundle(p.stages, { requireProfile: true });
  if (issues2.some(i => i.severity === 'error')) throw new Error(JSON.stringify(issues2));
  return withNativeOpening(toPlatform(card, 'v2'));
}
export function fieldSources() { return Object.fromEntries(Object.entries(OWNED).map(([part, fields]) => [part, fields])); }
export function exportProject(id) {
  const card = assemble(id);
  const target = path.join(root, id + '-' + randomUUID() + '.export.json');
  fs.writeFileSync(target, JSON.stringify(card, null, 2), { flag: 'wx' });
  return { file: target };
}
