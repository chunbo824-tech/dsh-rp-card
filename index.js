import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { libraryAction } from './lib/library/tool.js';
import {
  ensureState, readState, writeState, markAwaiting, passPart, failPart,
  detectChanged, assemble, mergeParts, PARTS, PLAYABLE_PARTS, PART_NAMES, lintCard, lintWorldbook,
  lintRegex, lintStageJson, semanticProfile, loadWbPlan, flowOrder, lintRoutingConflict,
  pickField, pickPanelFlag, toPlatform, PLATFORM_FORMATS, normalizeRegexRules,
  missingPrerequisites,
} from './lib/core.js';
import { runAssetAction } from './lib/asset-actions.js';
import { keyStatus } from './lib/image-setup.js';
import { loadManifest } from './lib/assets.js';
import { evaluateAction } from './lib/evaluate.js';
import { reviewAction, REVIEW_ACTIONS, normalizeReviewCard, auditReview } from './lib/review.js';
import { reconcileAction, baselineAction, restoreAction } from './lib/reconcile.js';
import { buildSemanticTasks, collectSemanticResults, semanticStatusText, semanticReportLine, loadSemanticReview } from './lib/semantic.js';
import { evaluateToolCall, loadAllowlist, ruleCodeOf } from './lib/tool-guard.js';
import { avatarAction, AVATAR_ACTIONS } from './lib/avatar.js';
import { resolveVisionDelegate } from './lib/vision.js';
import { triggerCheckAction } from './lib/trigger-check.js';
import { startViewer } from './lib/viewer-server.js';
import { startLocalTest } from './lib/local-test.js';
import { platformAction, PLATFORM_ACTIONS } from './lib/platform-site.js';

// 视觉检查委托目标：环境变量 > profile 的 subagent 允许列表首个 DeepSeek 项 > 兜底。
const VISION = resolveVisionDelegate();

// 四份规范随插件分发：路径按本文件位置计算，不依赖用户工作区或安装位置。
export const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DOCS_DIR = path.join(PLUGIN_DIR, 'docs');
const DOC = {
  writing: path.join(DOCS_DIR, '1-写卡提示词.txt'),
  profile: path.join(DOCS_DIR, '2-档案页.txt'),
  chat: path.join(DOCS_DIR, '3-聊天页.txt'),
  variables: path.join(DOCS_DIR, '4-变量面板.txt'),
  mod: path.join(DOCS_DIR, '6-MOD写作规范.txt'),
  hosting: path.join(DOCS_DIR, '7-外链托管.txt'),
  modeling: path.join(DOCS_DIR, '8-本地建模与开源检索.txt'),
  platform: path.join(DOCS_DIR, '9-平台导入与保存.txt'),
  gallery: path.join(DOCS_DIR, '10-创作图库图像上传.txt'),
};

const AFTER_DELIVERY = '交付后停止：由用户实测后明确确认 PASS（导入/保存可自行操作，也可在用户明确要求时由助手按《平台导入与保存》协助并刷新核对；助手不能代替用户试玩判定或确认 PASS）。';
const SPEC = {
  writing: `依据 ${DOC.writing}：生成写卡正文、前置词、后置词（首行「玩家输入已结束。」，其后文风约束）、世界书、开场协议；输出格式在主提示词内声明，AI 输出以【时间地点】为固定首段；${AFTER_DELIVERY}`,
  profile: `依据 ${DOC.profile}：生成完整单文件 HTML；${AFTER_DELIVERY}`,
  chat: `依据 ${DOC.chat}：生成 built_in_css 与 rgx_rep；${AFTER_DELIVERY}`,
  variables: `依据 ${DOC.variables}：生成 Schema、变量 Prompt 与模板；${AFTER_DELIVERY}`,
};

const SOURCE_FILE = {
  writing: '01-writing.md',
  profile: '02-profile.html',
  chat: '03-chat.css',
  variables: '04-variables.md',
};

const STAGE_FILE = {
  writing: 'part-1-writing.json',
  profile: 'part-2-description.json',
  chat: 'part-3-chat.json',
  variables: 'part-4-variable.json',
};

const PART_INDEX = { writing: 1, profile: 2, chat: 3, variables: 4 };

/** 仍在用供应商临时 URL 的资源 id：这些必须换成平台长期 URL 后才算嵌入完成。 */
function pendingAssetUploads(out) {
  const manifest = loadManifest(out);
  return manifest.assets
    .filter((a) => a && a.type !== 'icon_svg' && a.type !== 'decoration_svg')
    .filter((a) => a.mime !== 'image/svg+xml')
    .filter((a) => a.remoteUrlSource !== 'platform')
    .map((a) => ({
      id: a.id,
      name: a.name || a.purpose || a.id,
      localFile: a.localFile || '',
      purpose: a.purpose || '',
      placement: a.placement || '',
      type: a.type || '',
    }));
}

const STRING_FIELDS = [
  'title', 'summary', 'ppt', 'ptx', 'post_text', 'opening_statement',
  'desc', 'built_in_css', 'ai_variable_tmpl', 'ai_v_prompt', 'ai_v_json',
];

// 目标平台默认值：用户已确认使用 fengyue.ai，不再每次询问。
const DEFAULT_PLATFORM = 'fengyue.ai';
const CARD_TYPES = ['日常角色扮演', '恋爱互动', '冒险探索', '生存模拟', '悬疑解谜', '经营模拟'];

function svc(ctx, name) {
  try { return ctx.get(name); } catch { return undefined; }
}

function parseArgs(raw = '') {
  const text = String(raw ?? '').trim();
  const a = {};
  const head = text.match(/^(start|status|template|deliver|export|merge|pass|fail|pause|resume|assemble|propose|approve-design|format-mode|reconcile|baseline|restore)\b/);
  a.action = head ? head[1] : 'start';
  const re = /--([a-z][a-z0-9-]*)(?:\s+"([^"]*)"|\s+'([^']*)'|\s+(\S+))?/gi;
  let m;
  while ((m = re.exec(text))) {
    const key = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4];
    a[key] = value === undefined ? true : value;
  }
  if (!a.brief && a.action === 'start' && !head && text && !text.startsWith('--')) a.brief = text;
  return a;
}

/** 上传卡流程的命令行解析：动作少，参数与卡片审计同名；`-` 与 `_` 等价。 */
function parseReviewArgs(raw = '') {
  const text = String(raw ?? '').trim();
  const a = {};
  const head = text.match(/^(status|ingest|audit|plan|apply|export)\b/);
  a.action = head ? head[1] : 'status';
  const re = /--([a-z][a-z0-9_-]*)(?:\s+"([^"]*)"|\s+'([^']*)'|\s+(\S+))?/gi;
  let m;
  while ((m = re.exec(text))) {
    const key = m[1].toLowerCase().replace(/-/g, '_');
    const value = m[2] ?? m[3] ?? m[4];
    a[key] = value === undefined ? true : value;
  }
  if (a.memory_rounds !== undefined) a.memory_rounds = Number(a.memory_rounds);
  if (a.memory_setting !== undefined) a.memory_setting = Number(a.memory_setting);
  if (a.force === 'true' || a.force === true) a.force = true;
  else if (a.force === 'false') a.force = false;
  if (a.ai_summary === 'true') a.ai_summary = true;
  else if (a.ai_summary === 'false') a.ai_summary = false;
  return a;
}

function outDir(args) {
  if (args.out) return path.resolve(String(args.out));
  // 未显式给 --out 时，从 --file 路径反推作品目录（支持 <out>/.card-build/xxx.json）
  if (args.file) {
    const file = path.resolve(String(args.file));
    const marker = `${path.sep}.card-build${path.sep}`;
    const at = file.indexOf(marker);
    if (at > 0) return file.slice(0, at);
    return path.dirname(file);
  }
  // 默认作品目录＝当前会话工作区。Host 进程的 process.cwd() 是 profile 目录，
  // 因此由 execute 先解析出会话目录，再经 __cwd 传入。
  return path.resolve(String(args.__cwd || process.cwd()));
}

/**
 * 解析发起本次调用的 Session 的工作目录。
 * 插件代码运行在 Host 进程，不能用 process.cwd() 代表用户工作区。
 */
async function resolveCwd(ctx) {
  try {
    const agents = svc(ctx, 'agents');
    const wd = svc(ctx, 'workingDirectory');
    if (!agents || !wd) return '';
    const agent = typeof agents.currentInitiator === 'function' ? agents.currentInitiator() : undefined;
    if (!agent) return '';
    const dir = await wd.ensure(agent);
    return typeof dir === 'string' ? dir : '';
  } catch {
    return '';
  }
}

function emptyStage() {
  return {
    title: '', summary: '', ppt: '', ptx: '', post_text: '', opening_statement: '', wb: [],
    desc: '', built_in_css: '', rgx_rep: [],
    ai_variable_tmpl: '', ai_v_prompt: '', ai_v_json: '',
    ext: { ai_variable_enabled: false },
  };
}

/** 各部分拥有的字段；单部分导入件只保留自己那几项（卡名除外，用于平台识别）。 */
const OWNED_FIELDS = {
  writing: ['summary', 'ppt', 'ptx', 'post_text', 'opening_statement', 'wb'],
  profile: ['desc'],
  chat: ['built_in_css', 'rgx_rep'],
  variables: ['ai_variable_tmpl', 'ai_v_prompt', 'ai_v_json'],
};

function onlyOwned(part, stage) {
  const out = emptyStage();
  out.title = stage.title || '';
  for (const k of OWNED_FIELDS[part] || []) out[k] = stage[k];
  if (part === 'variables') out.ext = { ai_variable_enabled: stage.ext && stage.ext.ai_variable_enabled === true };
  return out;
}

function normalizeStage(part, stage) {
  const base = emptyStage();
  const raw = stage && typeof stage === 'object' && !Array.isArray(stage) ? stage : {};
  const s = { ...base, ...raw };
  // 平台导出会换键名：按别名把任意已知格式归一到内部规范字段。
  for (const k of STRING_FIELDS) {
    // 简介在平台随机导出件里出现过 summary / sum_info / abs_txt / smry / abstract 五种键名，阶段 JSON 统一叫 summary。
    const picked = k === 'summary'
      ? ['summary', 'sum_info', 'abs_txt', 'smry', 'abstract'].map((x) => raw[x]).find((v) => typeof v === 'string')
      : pickField(raw, k);
    const value = picked !== undefined ? picked : s[k];
    s[k] = typeof value === 'string' ? value : value == null ? '' : String(value);
  }
  const wb = pickField(raw, 'wb');
  s.wb = Array.isArray(wb) ? wb : [];
  s.rgx_rep = normalizeRegexRules(raw.rgx_rep);
  const flag = pickPanelFlag(raw);
  s.ext = { ai_variable_enabled: typeof flag === 'boolean' ? flag : false };
  return s;
}

function ownCheck(part, s) {
  const d = [];
  const err = (message) => d.push({ id: 'OWN001', severity: 'error', message });
  if (part === 'writing') {
    if (!s.title.trim()) err('title（卡名）不能为空');
    for (const k of ['ppt', 'ptx', 'post_text', 'opening_statement']) {
      if (!s[k].trim()) err(`${k} 不能为空`);
    }
    // post_text 承载后置词文风约束，首行必须是「玩家输入已结束。」（CUE016 校验）。
    if (!s.wb.length) err('世界书 wb 不能为空');
    s.wb.forEach((e, i) => {
      if (!String(e && e.value != null ? e.value : '').trim()) err(`世界书第 ${i + 1} 条 value 正文为空`);
    });
  } else if (part === 'profile') {
    if (!s.desc.trim()) err('desc（初始化 HTML）不能为空');
    const hasInput = /<(?:input|textarea)\b/i.test(s.desc);
    const hasChatSend = /(?:发送|\bsend\b|聊天|chat|终端|命令行|terminal)/i.test(s.desc);
    if (hasInput && hasChatSend) {
      d.push({
        id: 'OWN002',
        severity: 'warning',
        message: 'desc 里同时出现输入框和发送/聊天/终端语义：这只会是 iframe 页面内控件，不能替代平台聊天原生输入；平台原生输入属于第三部分。若这里是初始化表单（如姓名/年龄）可忽略；若是聊天输入/终端发送，请删掉，改到第三部分 built_in_css 调原生输入样式。',
      });
    }
  } else if (part === 'chat') {
    if (!s.built_in_css.trim() && !s.rgx_rep.length) err('built_in_css 与 rgx_rep 至少一项非空');
  } else if (part === 'variables') {
    if (s.ext.ai_variable_enabled) {
      for (const k of ['ai_variable_tmpl', 'ai_v_prompt', 'ai_v_json']) {
        if (!s[k].trim()) err(`启用变量面板时 ${k} 不能为空`);
      }
    } else {
      for (const k of ['ai_variable_tmpl', 'ai_v_prompt', 'ai_v_json']) {
        if (s[k].trim()) err(`关闭变量面板时 ${k} 必须为空`);
      }
    }
  }
  return d;
}

/** build 交付时复用的 review 只读子集：重复、跨层重复、前端重复。只提示，不阻断。 */
const BUILD_AUDIT_CODES = new Set(['RV106', 'RV230', 'RV233', 'RV236', 'RV237']);

function buildAuditDiagnostics(stage) {
  if (!Array.isArray(stage.wb) || stage.wb.length < 24) return [];
  try {
    const { card } = normalizeReviewCard(stage);
    const audit = auditReview(card, { memory: { rounds: 1 } });
    return (audit.issues || [])
      .filter((i) => BUILD_AUDIT_CODES.has(i.code))
      .map((i) => ({ ...i, id: i.code, severity: i.severity === 'error' ? 'warning' : i.severity, buildOnly: true }));
  } catch {
    return [];
  }
}

function wbIdentity(entry) {
  const e = entry || {};
  const key = Array.isArray(e.key)
    ? (e.key.length ? `_or_${e.key.join('@wb@')}` : '')
    : String(e.key || '');
  return `${String(e.group || '')}|${String(e.match_type ?? '')}|${key}`;
}

function entryLabel(entry) {
  const e = entry || {};
  const key = Array.isArray(e.key) ? e.key.join('、') : String(e.key || '');
  const label = String(e.group || '') || key.slice(0, 30);
  return label ? `${label}（${key.slice(0, 30)}）` : key.slice(0, 40);
}

function diffWorldbook(previous, next) {
  const prevList = Array.isArray(previous) ? previous : [];
  const nextList = Array.isArray(next) ? next : [];
  const prevMap = new Map(prevList.map((e) => [wbIdentity(e), e]));
  const nextMap = new Map(nextList.map((e) => [wbIdentity(e), e]));
  const added = nextList.filter((e) => !prevMap.has(wbIdentity(e)));
  const deleted = prevList.filter((e) => !nextMap.has(wbIdentity(e)));
  const modified = nextList.filter((e) => {
    const before = prevMap.get(wbIdentity(e));
    return before && String(before.value || '') !== String(e.value || '');
  });
  return { added, modified, deleted };
}

/** 交付前把上一版阶段 JSON 快照到 .card-build/history/<part>/，保留最近 5 版。 */
function snapshotStage(out, part, text) {
  const dir = path.join(out, '.card-build', 'history', part);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let file = path.join(dir, `${stamp}.json`);
  let n = 1;
  while (fs.existsSync(file)) file = path.join(dir, `${stamp}-${n++}.json`);
  fs.writeFileSync(file, text, 'utf8');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  while (files.length > 5) fs.unlinkSync(path.join(dir, files.shift()));
  return file;
}

/** 资料库侧车核对：只按条数提示，不假装能逐条映射。 */
function libraryProvenance(out, stage) {
  const libDir = path.join(out, '.card-build', 'library');
  if (!fs.existsSync(libDir)) return null;
  const total = Array.isArray(stage.wb) ? stage.wb.length : 0;
  const file = path.join(libDir, 'wb-entries.json');
  if (!fs.existsSync(file)) return { total, sidecar: 0, missing: total, noFile: true };
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const meta = Array.isArray(j.meta) ? j.meta : [];
    return { total, sidecar: meta.length, missing: Math.max(0, total - meta.length), noFile: false };
  } catch {
    return { total, sidecar: 0, missing: total, noFile: true };
  }
}

function renderWorldbookSection(s) {
  if (!s.wb.length) return '（本部分未包含世界书条目）';
  return s.wb.map((e, i) => {
    const row = (k, v) => `| ${k} | ${v} |`;
    return [
      `### 条目 ${i + 1} · ${e.group || '未分组'}`,
      '',
      '**正文（value）**',
      '',
      String(e.value || ''),
      '',
      '**附注：触发配置**',
      '',
      '| 字段 | 值 |',
      '| --- | --- |',
      row('match_type', `${e.match_type}（1=AND / 2=OR / 3=REGEX）`),
      row('key', '`' + String(e.key || '') + '`'),
      row('key_region', String(e.key_region)),
      row('value_region', String(e.value_region)),
      row('depth', String(e.depth)),
      row('enable', String(e.enable)),
      '',
    ].join('\n');
  }).join('\n');
}

function renderSource(part, s) {
  if (part === 'writing') {
    return [
      `# ${s.title || '未命名 RP 卡'} · 第一部分：写卡正文`,
      '',
      `- 阶段 JSON：${STAGE_FILE.writing}`,
      '- 本文件与阶段 JSON 由同一次 deliver 生成，内容来自同一份阶段数据。',
      '',
      '## 一、简介（summary → 平台 sum_info，可选）',
      '',
      s.summary || '（未写简介：不影响交付；用户需要时再补）',
      '',
      '## 二、主提示词（ppt）',
      '',
      s.ppt,
      '',
      '## 三、前置词（ptx：文风与输入判定）',
      '',
      s.ptx,
      '',
      '## 四、后置词（post_text：文风约束）',
      '',
      s.post_text,
      '',
      '## 五、开场白（opening_statement）',
      '',
      s.opening_statement,
      '',
      '## 六、世界书（wb）',
      '',
      '> 正文只写世界知识；触发配置写在对应附注中，不进入正文。',
      '',
      renderWorldbookSection(s),
      '',
      '## 七、导入位置',
      '',
      '| 内容 | 平台字段 |',
      '| --- | --- |',
      '| 卡名 | `title` |',
      '| 简介（可选） | `sum_info` |',
      '| 主提示词 | `ppt` |',
      '| 前置词 | `ptx` |',
      '| 后置词（文风约束） | `post_text` |',
      '| 开场白 | `opening_statement` |',
      '| 世界书 | `wb` |',
      '',
    ].join('\n');
  }
  if (part === 'profile') return s.desc;
  if (part === 'chat') {
    const head = s.built_in_css || '/* 本部分未提供 built_in_css */';
    return s.rgx_rep.length ? `${head}\n\n/* 正则规则见阶段 JSON 的 rgx_rep（共 ${s.rgx_rep.length} 条） */\n` : head;
  }
  if (s.ext.ai_variable_enabled) return s.ai_variable_tmpl;
  return `# 变量面板：本卡明确关闭\n\n- ext.ai_variable_enabled: false\n- 未提供模板、变量 Prompt 与 Schema。\n`;
}

function renderWorkOrder(state) {
  return [
    `# ${state.title || '未命名 RP 卡'} · 创作工作单`,
    '',
    `- 类型：${state.type || 'auto'}`,
    `- 平台：${state.platform || 'unknown'}`,
    '- 本文件只是工作单，不是交付物，不参与平台验证。',
    '',
    '## 主题与构思',
    '',
    state.brief || '（未提供，请在开始前补充）',
    '',
    '## 四部分顺序（每部分交付后停止等 PASS）',
    '',
    '1. 写卡正文 —— ' + SPEC.writing,
    '2. 初始化档案页 —— ' + SPEC.profile,
    '3. 聊天页 CSS 与正则 —— ' + SPEC.chat,
    '4. 变量面板 —— ' + SPEC.variables,
    '',
    '## 交付方式',
    '',
    '1. 先执行 `template --part <部分>` 取得空阶段骨架，或自行按统一骨架编写阶段 JSON。',
    '2. 把本部分实际内容填入其负责字段，其他部分字段保持合法空占位。',
    '3. 执行 `deliver --part <部分> --file <阶段 JSON 路径>`。',
    '4. 交付成功后本部分进入 awaiting_user_validation 并停止；只有用户明确回复“第 N 部分 PASS”才可 `pass`。',
    '',
  ].join('\n');
}

/** 需求预处理模板：开工前必须填完，后续四部分都以它为准。 */
function renderRequirementAnalysis(state) {
  return [
    '# 需求预处理（开工前填完；写每一部分前先读本文件）',
    '',
    '## 1. 主题与核心玩法',
    '（一到两句，写清玩家是谁、在什么世界、做什么）',
    '',
    '## 2. 卡片类型',
    `- 判定：${state.type && state.type !== 'auto' ? state.type : '（六类之一）'}`,
    '- 依据：（一句，说明为什么归这一类）',
    '',
    '## 3. 需求 → 四部分归属',
    '',
    '| 用户需求原文 | 归属部分 | 本次是否要做 | 备注 |',
    '| --- | --- | --- | --- |',
    '|  | writing / profile / chat / variables | 是/否 |  |',
    '',
    '归类规则：凡涉及抽取、随机、校验、防矛盾、前端交互、按钮、面板，一律归 profile 或 variables，不得写入 writing。',
    '边界规则：平台聊天原生输入/发送按钮/消息气泡 → chat；初始化页自身控件 → profile。profile 不得在 desc 内新建聊天输入替代原生输入；若是“终端风格输入栏”，只在 chat 改原生样式，profile 只做展示或复制。',
    '',
    '## 4. 跨部分依赖',
    '- （例：方案 A 的抽取池要被方案 B 的面板复用，写明来源与读取方式）',
    '',
    '## 5. 框架补齐（用户未提但必须有）',
    '- 时间地点：固定首段【时间地点】+「时间：」「地点：」，正文从其后开始',
    '- 角色信息：固定段落，逐字填入、此后逐字复制',
    '- 记忆区：短期 5 条 / 长期 5 条 / 总 1000 字符，规则照搬',
    '- 行动建议：3 条具体 + 第 4 条固定「自定义：」；默认按此纯文本写，第一次写本部分不要预写平台按钮格式，也不要自行判断是否做按钮；只有用户明确要求或第三部分选「是」时，才返工为平台块格式并重新 PASS',
    '- 卡名：第一部分按主题命名，写进 `title`（平台 `name`）；用户已给名字时沿用，不另起',
    '- 简介（可选，平台字段 sum_info）：玩家未提供时问一次是否需要代写；不写不影响交付',
    '- 主角归属：玩家在档案页自定义主角 → 行为不变；主角由作者（插件用户）给定 → 主角设定写入主提示词 ppt，不只放世界书',
    '',
    '## 6. 关键假设',
    '- （用户没明说、由你按合理默认补的项，逐条列出）',
    '',
    '## 7. 歧义与提问',
    '- 是否存在改变卡片类型的关键歧义：否',
    '- 若为「是」，只问一个问题，且不要附带参数清单。',
    '',
    '## 8. 前端骨架与实现架构（写 profile 前定死）',
    '- 主骨架（九选一为主，可写串联）：单页长滚动 / 线性向导 / 标签页与折叠 / 卡片选择器 / 档案与卷宗 / 终端与控制台 / 地图与场景驱动 / 路线树与身份分流 / 对话式问卷',
    '- 骨架与玩法为何匹配：（一句）',
    '- 是否多路线/多身份：（是 → 每条路线一套字段集、一套状态、一份输出模板；否）',
    '- 填写字段总数：（超过 12 个或有多条路线 → 表单必须 schema 数组驱动，禁止逐页手写）',
    '- 三态输入：（示例=必做；随机=需要就写；随机按哪个粒度分区块）',
    '- 随机依赖链：（例：性别 → 外貌候选库 → 称谓；规模 → 资金区间）',
    '- 高级选项逐项结论（用/不用＋判据）：隐藏第二界面 / 多主题皮肤 / 动态增删条目 / 响应式双形态 / 彩蛋分支 / 演出式彩蛋',
    '- 动效档位：必做 15 条（页内 02/03/07/09/10/11/12/13/15/16/17/19/20/21/30）是否都落实；按题材挑了哪几条；高级项（56–65、67）逐项写用/不用＋判据',
    '- 动效红线自检：只动 transform 与 opacity、同屏循环 ≤3、滚动用 rAF、reduced-motion 关循环、装饰层 pointer-events:none',
    '- 动态几何：是否含（图像叠加点位 / 循环轮播 / 受约束滑块 / 拖拽手势）；逐项写坐标基准、复位相位、约束回写、手势阈值怎么实现（见 档案页 §2.11）',
    '',
    '## 9. 内容纪律（成人向必填；非成人向写「无」）',
    '- 尺度档位：暗示 / 明确 / 露骨（用户没说就写「默认明确」）',
    '- 用户原话摘录：（把需求里与成人向有关的句子原样贴在这里，不要改写）',
    '- 必须呈现：（取自用户明确要求，1–3 项）',
    '- 允许出现：（用户未排除、设定直接推出的内容）',
    '- 禁止出现：（**只列用户明确排除项**；用户没提就写「无」，不得自行增补）',
    '- 是否含玩家代理边界：是（成人向卡必填，见 docs/5 §5.2）',
    '- 破甲词自检：卡内不含任何针对 AI 自身的破限话术（CUE014）',
    '',
    '## 10. 功能一致性自检（写第一部分前逐条打勾；不通过先回改本文件，别带着冲突往下写）',
    '- □ 唯一归属：第 3 节每一行需求都有且只有一个归属部分，没有“这两边都做一点”的行。',
    '- □ 不重复实现：同一能力不在两个部分各实现一遍（例：面板已用代码建好的商店库不再写进世界书；记忆区规则只在一处出现）。确实要留两处时，写明哪一处是唯一来源、另一处为什么必须留。',
    '- □ 不做有理由：标“否”的需求都写了一句话说明为什么不做，不允许悄悄删。',
    '- □ 硬约束不被改写：用户原话里的尺度档位、明确排除项、平台（fengyue.ai）、PASS 措辞，不得被任何一部分换成别的说法或被删掉。',
    '- □ 冲突有去处：发现两条需求抢同一能力、或互相矛盾时，先改本文件定下规则再动笔；只有冲突会改变卡片结构时才问用户，且只问一个问题。',
    '',
  ].join('\n');
}

function begin(args) {
  const out = outDir(args);
  const state = ensureState(out, {
    brief: typeof args.brief === 'string' ? args.brief : (typeof args.request === 'string' ? args.request : ''),
    type: typeof args.type === 'string' ? args.type : 'auto',
    platform: typeof args.platform === 'string' ? args.platform : DEFAULT_PLATFORM,
  }, Boolean(args.resume));
  if (typeof args.title === 'string' && args.title) state.title = args.title;
  if (typeof args.brief === 'string' && args.brief) state.brief = args.brief;
  else if (typeof args.request === 'string' && args.request) state.brief = args.request;
  if (typeof args.type === 'string') state.type = args.type;
  if (typeof args.platform === 'string') state.platform = args.platform;
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, '00-work-order.md'), renderWorkOrder(state), 'utf8');
  fs.writeFileSync(path.join(out, '00-requirement-analysis.md'), renderRequirementAnalysis(state), 'utf8');
  state.parts.writing.status = 'generating';
  state.parts.writing.files = [];
  state.parts.writing.digest = null;
  state.currentPart = 'writing';

  // 启动方式：clear＝需求明确直接做；brainstorm＝需求模糊先出方案
  if (!state.design) state.design = { phase: 'idle', parts: {} };
  const mode = String(args.design || '').toLowerCase();
  const brainstorm = mode === 'brainstorm';
  if (brainstorm) {
    state.design.phase = 'brainstorming';
    state.design.parts.writing = { status: 'pending', file: null, proposedAt: null, note: '启动判定为模糊需求，待方案审批' };
  } else if (mode === 'clear') {
    state.design.parts.writing = { status: 'approved', file: null, approvedAt: new Date().toISOString(), note: '启动判定为明确需求' };
    state.design.phase = 'approved';
  }
  state.updatedAt = new Date().toISOString();
  writeState(out, state);

  const lines = [
    `已建立作品：${state.title || '（卡名待定，写第一部分时确定）'}`,
    `目录：${out}`,
    `类型：${state.type}（auto 表示由你按主题自行判定）`,
    `平台：${state.platform}`,
  ];
  if (brainstorm) {
    lines.push(
      '当前阶段：头脑风暴。需求偏模糊，先不要写正式产物。',
      '下一步：按「头脑风暴」规则，用通俗语言复述你的理解、列出真正影响结构的关键选择，给 2–3 个方向让用户选。',
      '方案定稿后调用 `propose --part writing --file <方案 md>`，等用户确认后 `approve-design --part writing`，再开始第一部分。',
    );
  } else {
    lines.push(
      '当前阶段：第一部分尚未交付，不处于待验证状态。',
      '下一步：第一步先给用户看第一部分的设计方案（`propose --part writing --file <方案 md>`），用户确认后 `approve-design --part writing`，再生成阶段 JSON 并 deliver。',
    );
  }
  return lines.join('\n');
}

function template(args) {
  const out = outDir(args);
  const part = String(args.part || 'writing');
  if (!PARTS.includes(part)) throw new Error('part 必须是 writing/profile/chat/variables');
  const file = path.join(out, '.card-build', `template-${STAGE_FILE[part]}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const skeleton = emptyStage();
  if (part === 'writing') skeleton.title = '';
  fs.writeFileSync(file, JSON.stringify(skeleton, null, 2), 'utf8');
  const extra = [];
  if (part === 'writing') {
    // 世界书标签旁车：每条 wb 对应一条，生成时随手填，交付时用于机械校验。
    const planFile = path.join(out, '.card-build', 'template-wb-plan.json');
    fs.writeFileSync(planFile, JSON.stringify({
      version: 2,
      note: '每条 wb 对应一条；index 从 1 开始。类型=character/faction/place/item/mechanic/setting/event/mystery/plot/info/relation/constraint/init/routing（只做声明，不从正文推断）；频率档=常驻/限时/条件/任务/一次性（必填：路由/骨架条目常驻，细节条目条件；未填不推断为常驻）。职责=知识/规则/路由/控制词；激活=知识关键词/枚举锚/控制锚；载体=wb/ppt/ptx/post。常驻（枚举锚/控制锚）必须填 anchorSource，格式 post:【命运】模式 / enum:模式。',
      entries: [
        { index: 1, group: '', 类型: '', 频率档: '', 职责: '知识', 激活: '知识关键词', 载体: 'wb', anchorSource: '', budget: 0, note: '' },
      ],
    }, null, 2), 'utf8');
    extra.push(`世界书标签骨架：${planFile}（填好后另存为 .card-build/wb-plan.json）`);
  }
  if (part === 'profile') {
    const st = keyStatus();
    if (st.needSetup) {
      extra.push('⚠ 图像能力未配置：第二部分通常需要图像资源。请先调用 `image_asset`（action=setup），让用户在设置卡里填写 Seedream / Recraft 密钥；或由用户选择「不接入图像模型」（改用纯代码前端）。设置完成前不要开始写 profile。');
    } else if (st.pureCode) {
      extra.push('图像能力：用户已选择「不接入图像模型」，第二部分使用纯代码前端，不生成任何图像资产。');
    } else {
      extra.push(`图像能力：密钥已就绪（Seedream ${st.seedream ? '✓' : '缺'} · 模型 ${st.seedreamModelName}，Recraft ${st.recraft ? '✓' : '缺'}）。`);
    }
  }
  return [
    `已写入 ${part} 阶段骨架：${file}`,
    ...extra,
    '填写本部分负责字段后执行：deliver --part ' + part + ' --file "' + file + '"',
  ].join('\n');
}

function deliver(args) {
  const out = outDir(args);
  const state = readState(out);
  if (!state) throw new Error('请先执行 start');
  const part = String(args.part || state.currentPart || 'writing');
  if (!PARTS.includes(part)) throw new Error('part 必须是 writing/profile/chat/variables');
  const missing = missingPrerequisites(state, part);
  if (missing.length) throw new Error(`前置部分必须先取得真实 PASS：${missing.map((p) => PART_NAMES[p]).join('、')}`);
  const design = state.design && state.design.parts && state.design.parts[part];
  if (design && design.status === 'pending') {
    throw new Error(`${PART_NAMES[part]}的设计方案还没审批：先把方案讲给用户确认，再执行 approve-design --part ${part}；需要改方案就重新 propose。`);
  }

  let raw = '';
  if (typeof args.file === 'string') raw = fs.readFileSync(path.resolve(args.file), 'utf8');
  else if (typeof args.content === 'string') raw = args.content;
  if (!raw.trim()) throw new Error('deliver 需要阶段 JSON：--file <路径>（推荐）或 --content <json>');

  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) { throw new Error(`阶段 JSON 解析失败：${e.message}`); }

  const stage = normalizeStage(part, parsed);
  const stagePath = path.join(out, STAGE_FILE[part]);
  const previousText = fs.existsSync(stagePath) ? fs.readFileSync(stagePath, 'utf8') : '';
  let previousStage = null;
  try { previousStage = previousText ? JSON.parse(previousText) : null; } catch { previousStage = null; }
  const wbDiff = part === 'writing' && previousStage ? diffWorldbook(previousStage.wb, stage.wb) : null;
  const wbPlan = part === 'writing' ? loadWbPlan(out) : null;
  const diagnostics = [...lintStageJson(part, stage, { plan: wbPlan }), ...ownCheck(part, stage)];
  if (part === 'writing') {
    const buildDiag = buildAuditDiagnostics(stage);
    diagnostics.push(...buildDiag);
  }
  // 第三部分：拿第一部分的输出模板对照正则，检查路线冲突与空转
  if (part === 'chat') {
    try {
      const writingStage = JSON.parse(fs.readFileSync(path.join(out, STAGE_FILE.writing), 'utf8'));
      diagnostics.push(...lintRoutingConflict(writingStage, stage));
    } catch { /* 第一部分尚未交付时跳过 */ }
  }
  const errors = diagnostics.filter((d) => d.severity === 'error');

  fs.mkdirSync(out, { recursive: true });

  state.issues = diagnostics;
  state.updatedAt = new Date().toISOString();

  // 先校验再落盘：未通过检查的内容不得覆盖已交付/已 PASS 的产物。
  if (errors.length) {
    const rejected = path.join(out, '.card-build', `rejected-${STAGE_FILE[part]}`);
    fs.writeFileSync(rejected, JSON.stringify(stage, null, 2), 'utf8');
    state.parts[part].status = 'needs_revision';
    state.parts[part].validation = null;
    writeState(out, state);
    return {
      ok: false,
      part,
      files: [],
      rejectedFile: path.relative(out, rejected),
      diagnostics,
      message: `${PART_NAMES[part]}未通过交付检查，未进入待验证状态，也未覆盖已有产物。修正后重新 deliver。`,
    };
  }

  // 第一部分的 ppt 明确声明成人向时才开启专用选择；非成人卡直接锁定常规顺序。
  if (part === 'writing') {
    const adult = /(成人向|R18|18\+|露骨|明确描写)/.test(stage.ppt || '');
    state.adultContent = adult;
    if (!adult) {
      state.formatChoice = 'standard';
      state.flowOrder = ['writing', 'profile', 'chat', 'variables'];
      state.dependencies = { profile: ['writing'], chat: ['writing', 'profile'], variables: ['writing', 'chat'] };
    } else if (!state.formatChoice) {
      state.formatChoice = 'pending';
    }
  }

  // 删除世界书条目必须显式确认：先拦下，不覆盖已交付产物。
  const confirmDelete = args.confirm_delete === true || args['confirm-delete'] === true;
  if (wbDiff && wbDiff.deleted.length && !confirmDelete) {
    const names = wbDiff.deleted.slice(0, 10).map(entryLabel).join('；');
    return {
      ok: false,
      part,
      files: [],
      diagnostics: [
        ...diagnostics,
        {
          id: 'STAGE006',
          severity: 'error',
          message: `将删除 ${wbDiff.deleted.length} 条世界书：${names}${wbDiff.deleted.length > 10 ? ' 等' : ''}。删除不可逆，需显式确认。`,
        },
      ],
      message: `检测到将删除 ${wbDiff.deleted.length} 条世界书，已拦下，未覆盖已交付产物。原因：删除条目不可逆，必须显式确认。两条路：① 确认删除后重新 deliver，并带 \`confirm_delete=true\`（命令行 \`--confirm-delete\`）；② 保留这些条目，重新整理后再交付。`,
    };
  }

  const snapshot = previousText ? snapshotStage(out, part, previousText) : null;
  fs.writeFileSync(stagePath, JSON.stringify(stage, null, 2), 'utf8');
  fs.writeFileSync(path.join(out, SOURCE_FILE[part]), renderSource(part, stage), 'utf8');
  const files = [SOURCE_FILE[part], STAGE_FILE[part]];

  // 第一部分确定卡名后回写状态，避免调用方为了改 title 去手改 state.json。
  if (part === 'writing' && stage.title.trim()) state.title = stage.title.trim();

  state.parts[part].status = 'generating';
  writeState(out, state);
  markAwaiting(out, state, part, files);

  // 交付即产出两份：只含本部分的导入件（单独测这一部分）+ 累计组装件（恢复全卡）。
  let partExport = null;
  let merged = null;
  try { partExport = exportPart({ part, format: 'v2', out }); } catch (e) { partExport = { error: e.message }; }
  try { merged = mergeParts(out, { by: 'deliver' }); } catch (e) { merged = { error: e.message }; }

  const lines = [`${PART_NAMES[part]}已交付。`];
  if (part === 'writing') {
    if (!previousStage) {
      lines.push('世界书变化：首次交付（无上一版可比）。');
    } else if (wbDiff) {
      const bits = [`新增 ${wbDiff.added.length} 条`, `修改 ${wbDiff.modified.length} 条`, `删除 ${wbDiff.deleted.length} 条`];
      lines.push(`世界书变化：${bits.join(' / ')}。`);
      if (wbDiff.added.length) lines.push(`新增：${wbDiff.added.slice(0, 10).map(entryLabel).join('；')}${wbDiff.added.length > 10 ? ' 等' : ''}`);
      if (wbDiff.modified.length) lines.push(`修改：${wbDiff.modified.slice(0, 10).map(entryLabel).join('；')}${wbDiff.modified.length > 10 ? ' 等' : ''}`);
    }
  }
  if (snapshot) lines.push(`上一版已快照：${path.relative(out, snapshot)}（保留最近 5 版）`);
  if (part === 'writing') {
    const prov = libraryProvenance(out, stage);
    if (prov) {
      if (prov.noFile) {
        lines.push(`资料库来源：资料库目录存在，但没有 wb-entries.json；无法核对 ${prov.total} 条世界书的来源。`);
      } else {
        lines.push(`资料库来源：世界书 ${prov.total} 条 / 侧车 ${prov.sidecar} 条；${prov.missing} 条没有资料库侧车来源（手写或改写条目），建议保留 record 以便回查。`);
      }
    }
    const buildWarnings = diagnostics.filter((d) => d.buildOnly);
    if (buildWarnings.length) {
      lines.push(`内容审计（只读，不阻断）：${buildWarnings.length} 条提示（重复/跨层重复/前端重复），详见 diagnostics。`);
    }
    lines.push(semanticReportLine(out, stage));
  }
  lines.push('本次只做结构与规则检查；未覆盖内容完整度、事实准确性、平台实际触发。');
  lines.push('交付说明请写清：未做 / 跳过 / 待确认；没有就写“无”。');
  if (part === 'writing' && state.adultContent && state.formatChoice === 'pending') {
    lines.push('在平台验证第一部分前，请先选择是否采用专用输出格式方案：');
    lines.push('是否将美化代码内置到第一部分的提示词内，通过规定ai输出格式，用美化代码包裹不同部分的输出内容。而非正则捕捉关键词进行替换？');
    lines.push('可部分改善ai输出截断问题，缺点，增加token消耗，且ai有输出错误的可能性。');
    lines.push('回复「是」或「否」。选「是」后，第一部分原稿将转为待修订状态，并与第三部分合并设计；选「否」则可按当前版本验证第一部分。');
    lines.push('记录选择后再回复「第一部分（写卡正文）PASS」；未作选择前 PASS 会被阻止。');
  } else {
    lines.push('当前部分已交付并停止，进入待验证状态。下一步把本部分文件导入平台实测：你可以自行导入并保存，也可以在明确要求后由助手按《平台导入与保存》协助导入、保存并刷新核对；实际试玩和是否 PASS 仍由你确认，只有你明确回复该部分 PASS 才能进入下一步。');
  }
  if (part === 'profile') {
    const st = keyStatus();
    if (st.needSetup) {
      lines.push('注意：仍未配置图像密钥，也未选择「不接入图像模型」。若本次页面没有图像资源，交付说明里必须写明原因；若需要图像，请先完成设置卡。');
    } else if (st.pureCode) {
      lines.push('图像能力：用户已选择不接入图像模型，本次前端为纯代码实现（无图像资产）。');
    }
    if ((state.issues || []).some((i) => i.id === 'OWN002')) {
      lines.push('注意：desc 里同时出现输入框和发送/聊天/终端语义。页面内输入不会连接平台聊天；若这是聊天输入/终端发送，请删除并改到第三部分 built_in_css 调原生输入样式，避免平台验收出现双输入栏。');
    }
  }
  if (partExport && partExport.file) {
    lines.push(`可导入件（仅本部分）：${partExport.file} —— 只验证本部分效果时导入它；其它字段是空占位，会覆盖平台上的同名卡。`);
  } else if (partExport && partExport.error) {
    lines.push(`可导入件生成失败：${partExport.error}`);
  }
  if (merged && merged.file) {
    const has = merged.parts.map((p) => PART_NAMES[p]).join('、');
    const lack = merged.missing.length ? `；缺 ${merged.missing.map((p) => PART_NAMES[p]).join('、')}` : '；四部分齐';
    lines.push(`累计组装件：${merged.file}（含 ${has}${lack}）—— 恢复整张卡时导入它；每次交付都会覆盖更新成最新累计版本。`);
    if (merged.supersededFinal) {
      lines.push('注意：之前的 assemble 最终件已被这次累计件取代（card.json 内容变了）；要以此版本收尾，请重新 assemble。');
    }
  } else if (merged && merged.error) {
    lines.push(`累计组装失败：${merged.error}`);
  }

  // 图像资源：供应商 URL 只是临时产物，必须换成平台长期 URL 才算完成。
  if (part === 'profile') {
    const pending = pendingAssetUploads(out);
    if (pending.length) {
      lines.push(`图像资源待回填：${pending.length} 项仍在使用供应商临时 URL。请按下面清单逐张上传（可自行上传；也可明确要求助手按《创作图库图像上传》代办上传并复制 URL），不要漏图。`);
      lines.push('');
      lines.push('| 图片名 | 本地文件 | 在 HTML 里的位置/作用 |');
      lines.push('| --- | --- | --- |');
      for (const a of pending) {
        const local = a.localFile ? path.resolve(out, a.localFile) : '未记录';
        const role = a.placement || a.purpose || '未记录';
        lines.push(`| ${a.name} | ${local} | ${role} |`);
      }
      lines.push('');
      lines.push('取得平台长期 URL 后，把 URL 填到对应图片名后面，整段发回给 agent（若由助手代办上传，由助手直接回填）：');
      lines.push('```text');
      for (const a of pending) lines.push(`${a.name}: `);
      lines.push('```');
      lines.push('');
      lines.push('待复制的图片名清单：');
      lines.push('```text');
      for (const a of pending) lines.push(a.name);
      lines.push('```');
      lines.push('拿到 URL 后，agent 会逐个调用 `image_asset set_url` 回填，再 `embed` 重新生成 HTML；否则导入平台后图片会失效。');
    }
  }

  // 收尾提示与 PASS 全部使用部分名称；流程顺序由当前作品状态决定。
  lines.push('');
  const order = flowOrder(state);
  const nextPart = order[order.indexOf(part) + 1];
  if (part === 'writing' && state.adultContent && state.formatChoice === 'pending') {
    lines.push('在确认第一部分前，请先选择格式方案；选「是」会把第一部分与第三部分合并设计。');
  } else if (nextPart === 'chat' && state.formatChoice === 'semantic') {
    lines.push('下一步：第三部分（聊天页样式）。此方案先完成第一部分与第三部分，二者都 PASS 后再设计第二部分。');
  } else if (part === 'chat' && nextPart === 'variables') {
    lines.push('第三部分是最后一个必做部分，交付并验证后即为可玩版本；第四部分（变量面板）属可选拓展，等 PASS 后再决定要不要做。');
  } else if (nextPart) {
    lines.push(`下一步：${PART_NAMES[nextPart]}。对这一部分有补充想法可直接说；没有就按已确认方案继续。`);
  } else if (part === 'chat' && state.formatChoice === 'semantic') {
    lines.push('第一部分与第三部分均已通过；下一步设计第二部分（初始化档案页）。');
  } else if (part === 'variables') {
    lines.push('四部分已完成，可以完整组装。');
  } else {
    lines.push('当前工作流没有可自动推进的下一部分，请使用 status 查看状态。');
  }
  lines.push(`当前待确认：${PART_NAMES[part]}。确认后回复「${PART_NAMES[part]} PASS」`);

  return { ok: true, part, files, diagnostics, partExport, merged, message: lines.join('\n') };
}

function statusText(out) {
  const state = readState(out);
  if (!state) return `未找到作品状态：${out}`;
  detectChanged(out);
  const fresh = readState(out);
  const playableReady = PLAYABLE_PARTS.every((p) => fresh.parts[p].status === 'pass');
  const allPassed = PARTS.every((p) => fresh.parts[p].status === 'pass');
  const order = flowOrder(fresh);
  const pending = order.filter((p) => PLAYABLE_PARTS.includes(p) && fresh.parts[p].status !== 'pass');
  let next;
  if (!playableReady) next = `${PART_NAMES[pending[0]]}:${fresh.parts[pending[0]].status}`;
  else if (!allPassed) next = 'branch: assemble | evaluate | variables';
  else next = 'assemble';
  return JSON.stringify({
    out,
    title: fresh.title,
    playableReady,
    allPassed,
    currentPart: fresh.currentPart,
    paused: fresh.paused,
    next,
    options: playableReady && !allPassed
      ? ['assemble：组装可玩版本（不含变量面板）', 'evaluate：先组装再按评估框架打分', 'variables：进入拓展功能，做第四部分变量面板']
      : undefined,
    merged: fresh.merged || null,
    parts: fresh.parts,
    issues: fresh.issues,
    final: fresh.final,
    finalSuperseded: Boolean(fresh.final && fresh.final.supersededAt),
    imageSetup: keyStatus(),
    adultContent: Boolean(fresh.adultContent),
    formatChoice: fresh.formatChoice || null,
    flowOrder: flowOrder(fresh),
    design: fresh.design || { phase: 'idle', parts: {} },
  }, null, 2);
}

/**
 * 记录 PASS，并按所处节点给出下一步。
 * 前三部分（writing/profile/chat）完成后即为可玩版本，此时分三条路：
 * 完整组装 / 全面评估 / 进入拓展功能（第四部分变量面板）。
 */
function passText(out, part, feedback) {
  const state = passPart(out, part, feedback);
  const order = flowOrder(state);
  const nextPart = order[order.indexOf(part) + 1];
  const lines = [`已记录 PASS：${PART_NAMES[part]}（绑定当前文件摘要；之后改动该部分文件，这次 PASS 会失效）`];
  const playableReady = PLAYABLE_PARTS.every((p) => state.parts[p].status === 'pass');
  if (playableReady) {
    lines.push(
      '前三部分（写卡正文 / 初始化档案页 / 聊天页）都已通过，这就是可玩版本。成品若尚未导入保存，可在用户明确要求时由助手按《平台导入与保存》协助；随后请用户先在平台实际玩几轮，再选择：',
      '1. 完整组装 —— 生成可玩版本 card.json；',
      '2. RP 卡全面评估 —— 先组装再打分；',
      '3. 进入拓展功能（第四部分 变量面板）。',
      '提醒：变量面板浮动入口和按钮外观属于第三部分样式（built_in_css）；若修改，需重新验证第三部分。',
    );
  } else if (nextPart) {
    lines.push(`下一步：${PART_NAMES[nextPart]}。先询问用户是否有补充，再给出该部分方案并等待审批。`);
    if (nextPart === 'chat') {
      lines.push('第三部分开始先问一句：「这张卡要不要做行动建议一键复制按钮？平台会把前三条行动建议渲染成可点击按钮。」选「是」时先返工第一部分的行动建议规则并重新 PASS；选「否」按原纯文本行动建议继续。不要默认做按钮。');
    }
    if (state.formatChoice === 'semantic' && nextPart === 'profile') {
      lines.push('第一部分与第三部分已通过，现在才进入第二部分（初始化档案页）。');
    }
  } else if (part === 'variables') {
    lines.push('四部分已完成，可以 assemble 生成完整版（含变量面板）。');
  }
  lines.push(`当前部分验证已通过：${PART_NAMES[part]}。`);
  return lines.join('\n');
}

/** 记录某一阶段的设计方案（方案正文写入 00-design-<part>.md），状态转为待审批。 */
function proposeDesign(args) {
  const out = outDir(args);
  const state = readState(out);
  if (!state) throw new Error('请先执行 start');
  const part = String(args.part || 'writing');
  if (!PARTS.includes(part)) throw new Error('part 必须是 writing/profile/chat/variables');
  let body = typeof args.content === 'string' ? args.content : '';
  if (!body && typeof args.file === 'string') {
    const p = path.resolve(args.file);
    if (!fs.existsSync(p)) throw new Error(`方案文件不存在：${p}`);
    body = fs.readFileSync(p, 'utf8');
  }
  if (!String(body).trim()) throw new Error('propose 需要方案内容：--file <md> 或 --content "<md>"');
  const file = `00-design-${part}.md`;
  fs.writeFileSync(path.join(out, file), String(body), 'utf8');
  if (!state.design) state.design = { phase: 'idle', parts: {} };
  state.design.parts[part] = {
    status: 'pending',
    file,
    proposedAt: new Date().toISOString(),
    note: typeof args.note === 'string' ? args.note : '',
  };
  state.design.phase = part === 'writing' ? 'awaiting_approval' : state.design.phase;
  state.updatedAt = new Date().toISOString();
  writeState(out, state);
  return [
    `已记录${PART_NAMES[part]}的设计方案：${file}`,
    '请把方案要点讲给用户听，等用户明确确认（例如「按这个做」）后再执行：',
    `approve-design --part ${part}`,
    '用户要改就直接改方案并重新 propose；方案未批准前不能 deliver 这一部分。',
  ].join('\n');
}

/** 用户确认方案后调用：解除该阶段的交付门禁。 */
function approveDesign(args) {
  const out = outDir(args);
  const state = readState(out);
  if (!state) throw new Error('请先执行 start');
  const part = String(args.part || 'writing');
  if (!PARTS.includes(part)) throw new Error('part 必须是 writing/profile/chat/variables');
  if (!state.design) state.design = { phase: 'idle', parts: {} };
  const prev = state.design.parts[part] || {};
  state.design.parts[part] = {
    ...prev,
    status: 'approved',
    approvedAt: new Date().toISOString(),
    note: typeof args.note === 'string' ? args.note : prev.note || '用户确认方案',
  };
  if (part === 'writing') state.design.phase = 'approved';
  state.updatedAt = new Date().toISOString();
  writeState(out, state);
  return `已确认${PART_NAMES[part]}的设计方案，可以开始实现并 deliver。`;
}

function chooseFormatMode(args) {
  const out = outDir(args);
  const state = readState(out);
  if (!state) throw new Error('请先执行 start');
  if (!state.adultContent) throw new Error('此选项只用于成人向卡；普通卡按常规顺序进行。');
  if (state.formatChoice !== 'pending') throw new Error(`格式方案已选择为 ${state.formatChoice}；如需改变，请先重新交付第一部分并重置流程。`);
  if (state.parts.writing.status !== 'awaiting_user_validation') throw new Error('请在第一部分交付后、PASS 前选择此项。');
  const mode = String(args.mode || '').toLowerCase();
  if (!['standard', 'semantic'].includes(mode)) throw new Error('mode 只能是 standard 或 semantic');

  state.formatChoice = mode;
  if (mode === 'standard') {
    state.flowOrder = ['writing', 'profile', 'chat', 'variables'];
    state.dependencies = { profile: ['writing'], chat: ['writing', 'profile'], variables: ['writing', 'chat'] };
    state.currentPart = 'writing';
    state.updatedAt = new Date().toISOString();
    writeState(out, state);
    return '已选择常规方式。第一部分可以按当前版本到平台验证；PASS 后按常规顺序设计第二部分，再设计第三部分。回复「第一部分（写卡正文）PASS」即可。';
  }

  state.flowOrder = ['writing', 'chat', 'profile', 'variables'];
  state.dependencies = { chat: ['writing'], profile: ['writing', 'chat'], variables: ['writing', 'chat', 'profile'] };
  state.parts.writing.status = 'needs_revision';
  state.parts.writing.validation = null;
  state.parts.chat.status = 'not_started';
  state.parts.chat.validation = null;
  state.parts.profile.status = 'not_started';
  state.parts.profile.validation = null;
  if (!state.design) state.design = { phase: 'idle', parts: {} };
  state.design.parts.writing = { status: 'pending', file: null, proposedAt: new Date().toISOString(), note: '成人向格式美化：与第三部分合并设计后重写' };
  state.design.parts.chat = { status: 'pending', file: null, proposedAt: new Date().toISOString(), note: '成人向格式美化：与第一部分合并设计' };
  state.currentPart = 'writing';
  state.updatedAt = new Date().toISOString();
  writeState(out, state);
  return [
    '已选择「专用输出格式」。第一部分原交付版需要修订，当前不能 PASS。',
    '接下来请把第一部分输出协议与第三部分聊天样式作为一组设计：让 AI 用稳定的语义结构包裹正文不同部分，第三部分按这些结构做视觉美化，不再靠正则捕捉剧情关键词来着色替换。',
    '按既有方案审批流程，分别 propose 并审批 writing 与 chat 的联合设计；两个部分都通过平台验证后，才开始第二部分（初始化档案页）。',
    '必须向用户说明：可部分改善ai输出截断问题，缺点，增加token消耗，且ai有输出错误的可能性。',
    '重新设计第一部分前，先读取 docs/1；设计第三部分前读取 docs/3。',
  ].join('\n');
}

function action(args) {  const out = outDir(args);
  switch (args.action || 'start') {
    case 'start': return begin(args);
    case 'format-mode': return chooseFormatMode(args);
    case 'propose': return proposeDesign(args);
    case 'approve-design': return approveDesign(args);
    case 'template': return template(args);
    case 'status': return statusText(out);
    case 'deliver': return JSON.stringify(deliver(args), null, 2);
    case 'pass': return passText(out, String(args.part || readState(out)?.currentPart), typeof args.feedback === 'string' ? args.feedback : '');
    case 'fail': return JSON.stringify(failPart(out, String(args.part || readState(out)?.currentPart), typeof args.feedback === 'string' ? args.feedback : '未提供反馈'), null, 2);
    case 'pause': {
      const state = readState(out);
      if (!state) throw new Error('未找到作品状态');
      state.paused = true;
      state.updatedAt = new Date().toISOString();
      writeState(out, state);
      return '已暂停：状态与待验证产物保留。';
    }
    case 'resume': {
      const state = ensureState(out, { brief: '', type: 'auto', platform: DEFAULT_PLATFORM }, true);
      state.paused = false;
      state.updatedAt = new Date().toISOString();
      writeState(out, state);
      return statusText(out);
    }
    case 'reconcile': return reconcileAction(out, args);
    case 'baseline': return baselineAction(out, args);
    case 'restore': return restoreAction(out, args);
    case 'semantic-pack': return buildSemanticTasks(out, args.file);
    case 'semantic-collect': return collectSemanticResults(out, args.content ?? args.file, args.file);
    case 'semantic-status': return semanticStatusText(out, args.file);
    case 'assemble': {
      const res = assemble(out, { format: args.format });
      const head = res.playable
        ? '已组装「可玩版本」：前三部分（写卡正文 + 档案页 + 聊天页），不含变量面板。'
        : '已组装「完整版」：四部分全部并入，含变量面板。';
      return [
        head,
        '- 卡片：card.json',
        '- 报告：build-report.md',
        res.playable
          ? '- 之后要做拓展功能，就交付第四部分，再执行一次 assemble。'
          : '- 变量面板的浮动入口与按钮外观属于第三部分 built_in_css；要改就回第三部分改 CSS 并重新验证，不要写进面板模板。',
        '- 背景图插件不产出：请在平台导入并保存后，再在作品设置里填写电脑端与手机端背景图。',
      ].join('\n');
    }
    case 'export': return JSON.stringify(exportPart(args), null, 2);
    case 'merge': return JSON.stringify(mergeParts(out, { format: args.format }), null, 2);
    default: throw new Error(`未知 action：${args.action}`);
  }
}

/**
 * 导出单个部分为平台格式文件，供该部分在平台上的实测验证使用。
 * 导入与保存可由用户自行操作，也可在用户明确要求时由助手按《平台导入与保存》协助；PASS 仍由用户实测确认。
 * 只有已交付（待验证或已 PASS）的部分才允许导出，避免拿草稿去导入。
 */
function exportPart(args) {
  const out = outDir(args);
  const state = readState(out);
  if (!state) throw new Error('请先执行 start');
  const part = String(args.part || state.currentPart || 'writing');
  if (!PARTS.includes(part)) throw new Error('part 必须是 writing/profile/chat/variables');
  const format = String(args.format || 'v2');
  if (!PLATFORM_FORMATS[format]) throw new Error(`未知平台格式：${format}（可选 ${Object.keys(PLATFORM_FORMATS).join(' / ')}）`);

  const p = state.parts[part];
  if (!['awaiting_user_validation', 'pass'].includes(p.status)) {
    throw new Error(`该部分尚未交付，不能导出：${PART_NAMES[part]} 当前状态为 ${p.status}（需先 deliver）`);
  }

  const stagePath = (p.files || []).map((f) => f.path).find((x) => x.endsWith(STAGE_FILE[part])) || STAGE_FILE[part];
  const stage = JSON.parse(fs.readFileSync(path.join(out, stagePath), 'utf8'));
  const canonical = normalizeStage(part, stage);
  // 单部分导入件只带本部分字段：其它部分留空占位，避免把别部分的旧值一起覆盖到平台。
  const platform = toPlatform(onlyOwned(part, canonical), format);

  const fileName = `${STAGE_FILE[part].replace(/\.json$/, '')}.${format}.json`;
  fs.writeFileSync(path.join(out, fileName), JSON.stringify(platform, null, 2), 'utf8');

  return {
    part,
    format,
    file: fileName,
    bytes: fs.statSync(path.join(out, fileName)).size,
    note: '只有本部分字段有内容，其他部分是合法空占位；导入平台会覆盖同名卡，请用测试副本或只录入本部分字段。导入与保存可自行操作，也可在用户明确要求时由助手按《平台导入与保存》协助；实际效果与 PASS 仍由用户实测确认。',
  };
}

const TOOL_ACTIONS = ['start', 'propose', 'approve-design', 'status', 'template', 'deliver', 'export', 'merge', 'pass', 'fail', 'pause', 'resume', 'assemble', 'reconcile', 'baseline', 'restore', 'semantic-pack', 'semantic-collect', 'semantic-status'];

/** 宿主日志不可用（例如极简测试夹具）时不影响注册结果。 */
function logHost(ctx, level, message) {
  try {
    const logger = typeof ctx.logger === 'function' ? ctx.logger('dsh-rp-card') : ctx.logger;
    if (logger && typeof logger[level] === 'function') logger[level](message);
  } catch {
    // 日志失败不能反过来打断插件加载。
  }
}

/** 同一插件实例只提示一次“某服务尚未就绪”。 */
const waitingLogged = new WeakMap();

function noteWaiting(ctx, name) {
  try {
    let names = waitingLogged.get(ctx);
    if (!names) waitingLogged.set(ctx, (names = new Set()));
    if (names.has(name)) return;
    names.add(name);
  } catch {
    // ctx 不能作为 WeakMap 键时退化为不记状态，日志仍会发出。
  }
  logHost(ctx, 'info', `[rp-card-plugin] 服务 "${name}" 尚未就绪，已延迟注册；服务出现后自动启用对应能力。`);
}

/**
 * 取服务并注册。服务已就绪时直接注册；尚未就绪时退回 ctx.inject 等待。
 * 某项能力注册失败只停用该项并写宿主警告日志，其余能力继续注册；
 * 避免宿主 API 局部变化让整个插件激活失败。
 */
function bindService(ctx, name, register) {
  const warnFailure = (e) => {
    const detail = e && e.message ? e.message : String(e);
    logHost(ctx, 'warn', `[rp-card-plugin] 服务 "${name}" 注册失败，已停用对应能力并继续加载其余功能：${detail}`);
  };
  const runRegister = (targetCtx, service) => {
    try {
      register(targetCtx, service);
    } catch (e) {
      warnFailure(e);
    }
  };

  const service = svc(ctx, name);
  if (service) {
    runRegister(ctx, service);
    return;
  }

  noteWaiting(ctx, name);
  try {
    ctx.inject([name], (inner) => {
      const injected = svc(inner, name);
      if (!injected) {
        logHost(inner, 'warn', `[rp-card-plugin] 服务 "${name}" 已就绪但读取不到实现，已跳过对应能力。`);
        return;
      }
      runRegister(inner, injected);
    });
  } catch (e) {
    warnFailure(e);
  }
}

/**
 * 同步版：命令处理器必须同步返回结果，因此只用 workingDirectory.get(session)。
 */
function resolveCwdSync(ctx) {
  try {
    const agents = svc(ctx, 'agents');
    const agent = agents && typeof agents.currentInitiator === 'function' ? agents.currentInitiator() : undefined;
    if (!agent) return '';
    if (typeof agent.cwd === 'string' && agent.cwd) return agent.cwd;
    const wd = svc(ctx, 'workingDirectory');
    const session = agent.session;
    if (wd && session && typeof wd.get === 'function') {
      const dir = wd.get(session);
      return typeof dir === 'string' ? dir : '';
    }
  } catch {
    // 忽略：回退到 process.cwd()
  }
  return '';
}

export function apply(ctx) {
  const pluginCtx = ctx;

  // 卡资料处理任务的工具守卫（全局注册，规则只在标记文件存在时生效）。
  // 标记文件：rp-card-guard-probe.on（Shadow 观察：跑规则但只记录不拦截）/
  //          rp-card-guard-card-task.on（启用拦截）/ rp-card-guard-deny-probe.on（受控拒绝自检）。
  // 默认全部关闭。
  bindService(ctx, 'tools', (c, tools) => {
    if (!tools || typeof tools.guard !== 'function') return;
    const WATCH = new Set(['pwsh', 'bash', 'write', 'edit', 'read', 'grep', 'job_output']);
    const tmp = os.tmpdir();
    const logFile = path.join(tmp, 'rp-card-guard-log.jsonl');
    const probeMarker = path.join(tmp, 'rp-card-guard-probe.on');
    const taskMarker = path.join(tmp, 'rp-card-guard-card-task.on');
    const denyMarker = path.join(tmp, 'rp-card-guard-deny-probe.on');
    const allowlistFile = path.join(PLUGIN_DIR, 'lib', 'guard-allowlist.json');

    const agentId = (exec) => {
      const a = exec && exec.agent;
      if (!a || typeof a !== 'object') return 'unknown';
      const id = a.id ?? a.agentId ?? (a.session && a.session.id);
      if (id !== undefined && id !== null) return String(id);
      return a.name ? `name:${String(a.name)}` : 'unknown';
    };
    const redact = (text) => String(text)
      .slice(0, 300)
      .replace(/((?:token|secret|password|passwd|pwd|api[_-]?key|authorization)\s*[=:]\s*)\S+/gi, '$1***')
      .replace(/Bearer\s+\S+/gi, 'Bearer ***');
    const ruleOf = (reason) => ruleCodeOf(reason);
    const categoryOf = (name) => (name === 'pwsh' || name === 'bash' ? 'shell'
      : name === 'write' ? 'write'
        : name === 'read' || name === 'grep' ? 'read'
          : 'other');

    c.effect(() => tools.guard((exec) => {
      try {
        const name = exec && exec.name;
        const args = (exec && exec.arguments) || {};
        const probe = fs.existsSync(probeMarker);
        const task = fs.existsSync(taskMarker);
        // Shadow Evaluation：probe 开启时也要跑完整规则，只是不返回拒绝。
        let denial;
        if (probe || task) {
          try {
            denial = evaluateToolCall(exec, { allowlist: loadAllowlist(allowlistFile), baseDir: PLUGIN_DIR });
          } catch (e) {
            denial = undefined; // 规则自身异常不影响调用，也不计为命中
          }
        }
        if (probe && WATCH.has(name)) {
          const size = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
          if (size <= 512 * 1024) {
            fs.appendFileSync(logFile, JSON.stringify({
              at: new Date().toISOString(),
              agent: agentId(exec),
              name,
              category: categoryOf(name),
              commandPreview: typeof args.command === 'string' ? redact(args.command) : undefined,
              filePath: typeof args.file_path === 'string' ? args.file_path : undefined,
              wouldDeny: denial || null,
              rule: ruleOf(denial),
            }) + '\n');
          }
        }
        // 受控拒绝自检：只拒绝带专用标记的调用。
        if (fs.existsSync(denyMarker) && name === 'pwsh' && typeof args.command === 'string' && args.command.includes('RP_GUARD_DENY_PROBE')) {
          return '拒绝执行：命中受控测试标记 RP_GUARD_DENY_PROBE。原因：验证守卫拦截是否发生在命令执行之前。纠正：去掉该标记后重试，或改用 card_review ingest。';
        }
        if (!task) return undefined;
        return denial;
      } catch (e) {
        // 守卫自身异常时默认放行，不能让插件把正常工具调用搞崩。
        return undefined;
      }
    }));
  });



  bindService(ctx, 'commands', (c, commands) => {
    c.effect(() => commands.register({
      name: 'card-review',
      description: '评估并优化用户上传的自制 RP 卡（逻辑与体量）',
      input: { hint: 'status|ingest --file <卡片 JSON>|audit|plan|apply --file <补丁 JSON>|export [--out <dir>] [--memory-rounds N] [--force]' },
      handler: ({ rawInput }) => {
        try {
          const args = parseReviewArgs(rawInput);
          const cwd = resolveCwdSync(pluginCtx);
          if (cwd && !args.out) args.__cwd = cwd;
          const out = args.out ? path.resolve(String(args.out)) : path.resolve(String(args.__cwd || process.cwd()));
          const result = reviewAction(args, out);
          return { kind: 'success', text: JSON.stringify(result, null, 2) };
        } catch (e) {
          return { kind: 'error', text: e && e.message ? e.message : String(e) };
        }
      },
    }));
  });

  bindService(ctx, 'commands', (c, commands) => {
    c.effect(() => commands.register({
      name: 'card-build',
      description: '创建、恢复、验证并组装四阶段 RP 卡（语义名 card.build）',
      input: { hint: 'start [--design clear|brainstorm]|propose|approve-design|status|template|deliver [--confirm-delete]|export|merge|pass|fail|pause|resume|assemble|reconcile [--deep]|baseline [--source upload|platform|chat|filesystem]|restore --id <id> [--out <dir>]' },
      handler: ({ rawInput }) => {
        try {
          const args = parseArgs(rawInput);
          const cwd = resolveCwdSync(pluginCtx);
          if (cwd && !args.out) args.__cwd = cwd;
          return { kind: 'success', text: action(args) };
        } catch (e) {
          return { kind: 'error', text: e && e.message ? e.message : String(e) };
        }
      },
    }));
  });

  bindService(ctx, 'tools', (c, tools) => {
    c.effect(() => tools.register({
      name: 'card_build',
      description: '当用户用自然语言提出任何 RP 卡创作需求时，立即用本工具开始按其四阶段流程执行：start（out 省略＝当前工作区，request 放用户原话）→ 每部分写阶段 JSON 并 deliver → 停下等用户明确 PASS → 四部分全 PASS 后 assemble。PASS 只能由用户明确确认后调用。导入与保存可在用户明确要求时按《平台导入与保存》协助，但不替代用户实测与 PASS。人工修改或平台回传后，用 reconcile 看变化摘要（不全文重读），确认后用 baseline 建立新基线；restore 回退到旧基线。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: TOOL_ACTIONS, description: '要执行的操作' },
          out: { type: 'string', description: '作品目录；省略＝当前会话工作区（用户已选好的目录）' },
          request: { type: 'string', description: '用户原话需求（start 时使用，原样记录，不要改写）' },
          brief: { type: 'string', description: '同 request，二选一' },
          title: { type: 'string', description: '卡名；省略则由你在第一部分按主题命名' },
          type: { type: 'string', enum: CARD_TYPES, description: '卡片类型；省略或 auto 表示由你按主题判定' },
          platform: { type: 'string', description: `目标平台；默认 ${DEFAULT_PLATFORM}` },
          part: { type: 'string', enum: PARTS, description: '部分标识' },
          file: { type: 'string', description: '阶段 JSON 文件路径（deliver 推荐）' },
          content: { type: 'string', description: '阶段 JSON 文本（deliver 备选）' },
          confirm_delete: { type: 'boolean', description: 'deliver 时确认删除上一版世界书条目；未带此参数会拦下删除' },
          deep: { type: 'boolean', description: 'reconcile 时忽略 mtime/size 快路径，强制重新计算全部哈希' },
          source: { type: 'string', enum: ['upload', 'platform', 'chat', 'filesystem', 'manual', 'unknown'], description: 'baseline 时：新基线的来源；默认 manual' },
          id: { type: 'string', description: 'restore 时：要回退到的基线 id' },
          format: { type: 'string', enum: Object.keys(PLATFORM_FORMATS), description: '导出格式；assemble 时使用，默认 v2' },
          feedback: { type: 'string', description: 'FAIL 时记录的平台反馈' },
        },
        required: ['action'],
      },
      // 宿主强制要求 output { schema, render }，且返回值必须符合 schema。
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            action: { type: 'string' },
            output: { type: 'string' },
          },
          required: ['ok', 'action', 'output'],
        },
        render: (_args, value) => [
          { type: 'text', text: value && typeof value.output === 'string' ? value.output : JSON.stringify(value, null, 2) },
        ],
      },
      execute: async (args) => {
        const act = args && args.action ? String(args.action) : 'unknown';
        try {
          const sessionCwd = await resolveCwd(pluginCtx);
          const result = action({ ...(args || {}), __cwd: sessionCwd || undefined });
          return {
            ok: true,
            action: act,
            output: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
          };
        } catch (e) {
          return {
            ok: false,
            action: act,
            output: `错误：${e && e.message ? e.message : String(e)}`,
          };
        }
      },
    }));
  });

  bindService(ctx, 'tools', (c, tools) => {
    c.effect(() => tools.register({
      name: 'card_review',
      description: '用户上传自制 RP 卡（平台导出的 JSON，含平台随机键名组合）时，评估逻辑与体量并生成优化版：status → ingest（读卡）→ audit（结构/体量/逻辑审计）→ plan（优化方案，先给用户看）→ apply（用户确认后写入改写版）→ export（产出可导入的 v2 文件）。不要走 card_build 四部分流程；工具不调模型，改写由 agent 完成。体量是内部相对量，不宣称平台 token 或积分消耗。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: REVIEW_ACTIONS, description: '动作：status / ingest / audit / plan / apply / export' },
          out: { type: 'string', description: '作品目录；省略＝当前会话工作区' },
          file: { type: 'string', description: 'ingest/apply：卡片 JSON 或改写补丁的文件路径；apply 只放改动字段也可以' },
          text: { type: 'string', description: 'ingest/apply：直接给 JSON 文本（与 file 二选一）' },
          memory_rounds: { type: 'number', description: '平台实际历史消息条数（玩家输入与 AI 输出各算一条）；省略时按 memory_setting 或 5 条估算' },
          memory_setting: { type: 'number', description: '平台历史消息条数设置值；不再折算成一对' },
          ai_summary: { type: 'boolean', description: '是否开启 AI 总结（开启时历史固定按 1 条计）' },
          player_input_chars: { type: 'number', description: '本次玩家输入的字符数，默认 100；用于当前轮体量估算' },
          ai_output_chars: { type: 'number', description: '历史中平均每次 AI 输出的字符数，默认 1000；用于历史体量估算' },
          force: { type: 'boolean', description: 'apply 时强制接受新增的必修问题（默认拒收）；只有用户明确同意才用' },
          confirm_player_edit: { type: 'boolean', description: 'apply 时确认「压缩用户原文」已获用户批准：会减少字数的改写默认拒收；先向用户说明并获批准再带 true' },
        },
        required: ['action'],
      },
      output: {
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' }, action: { type: 'string' }, output: { type: 'string' } },
          required: ['ok', 'action', 'output'],
        },
        render: (_args, value) => [
          { type: 'text', text: value && typeof value.output === 'string' ? value.output : JSON.stringify(value, null, 2) },
        ],
      },
      execute: async (args) => {
        const act = args && args.action ? String(args.action) : 'status';
        try {
          const sessionCwd = await resolveCwd(pluginCtx);
          // 上传卡：省略 out 时固定落在会话工作区；不要按 file 反推，否则相对路径与外部文件会把状态写散。
          const out = args && args.out
            ? path.resolve(String(args.out))
            : path.resolve(String(sessionCwd || process.cwd()));
          const result = reviewAction({ ...(args || {}), __cwd: sessionCwd || undefined }, out);
          return { ok: true, action: act, output: JSON.stringify(result, null, 2) };
        } catch (e) {
          return { ok: false, action: act, output: `错误：${e && e.message ? e.message : String(e)}` };
        }
      },
    }));
  });

  bindService(ctx, 'tools', (c, tools) => {
    c.effect(() => tools.register({
      name: 'card_avatar',
      description: '头像与图像呈现工具：用户要求「换头像 / 头像自定义 / 头像切换 / 多角色头像」时使用。动作：guide（纯净操作指南：固定头像、多角色切换、玩家自定义三步）→ css（根据玩家与 NPC 图片地址生成覆盖平台头像位的 CSS）→ check（检查卡的 built_in_css / pre_prompt 是否已实现头像覆盖与 data-c 切换）。工具不调模型，不改卡。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: AVATAR_ACTIONS, description: '动作：guide / css / check' },
          player_url: { type: 'string', description: 'css：玩家头像图片直链' },
          npc: {
            type: 'array',
            description: 'css：NPC 头像列表 [{ name: 角色标准名, url: 图片直链 }]',
            items: {
              type: 'object',
              properties: { name: { type: 'string' }, url: { type: 'string' } },
              required: ['name', 'url'],
            },
          },
          built_in_css: { type: 'string', description: 'check：卡的 built_in_css' },
          pre_prompt: { type: 'string', description: 'check：卡的 pre_prompt（输出格式）' },
        },
        required: ['action'],
      },
      output: {
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' }, action: { type: 'string' }, output: { type: 'string' } },
          required: ['ok', 'action', 'output'],
        },
        render: (_args, value) => [
          { type: 'text', text: value && typeof value.output === 'string' ? value.output : JSON.stringify(value, null, 2) },
        ],
      },
      execute: async (args) => {
        const act = args && args.action ? String(args.action) : 'guide';
        try {
          const result = avatarAction({ ...(args || {}) });
          return {
            ok: true,
            action: act,
            output: result.guide ? result.guide : JSON.stringify(result, null, 2),
          };
        } catch (e) {
          return { ok: false, action: act, output: `错误：${e && e.message ? e.message : String(e)}` };
        }
      },
    }));
  });

  bindService(ctx, 'tools', (c, tools) => {
    c.effect(() => tools.register({
      name: 'card_library',
      description: '同人/改编/参考材料的资料库流程：把用户给的小说、剧本、设定集、游戏文本整理成可回查的资料库，再取舍成世界书条目。动作：status（当前阶段）→ ingest（导入材料并切分）→ commit（写入带原文证据的条目；每条记录必须给 triggers，规则/事件等抽象条目不能用条目名当 key）→ allocate（算两套取舍方案）→ propose（生成方案文档给用户选）→ approve（记录用户选定）→ write（生成世界书条目并校验）→ visual（视觉参考交付）→ pause / resume / next-batch / usage。工具不调模型：切分、校验、存储由它做，抽取由你完成。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['status', 'ingest', 'commit', 'allocate', 'propose', 'approve', 'write', 'visual', 'pause', 'resume', 'next-batch', 'usage'],
            description: '要执行的操作',
          },
          out: { type: 'string', description: '作品目录；省略＝当前会话工作区' },
          file: { type: 'string', description: 'ingest 时：材料文件路径（相对作品目录或绝对路径）' },
          text: { type: 'string', description: 'ingest 时：直接给材料正文（与 file 二选一）' },
          id: { type: 'string', description: '材料或条目 ID（小写字母/数字/短横线）' },
          kind: { type: 'string', enum: ['novel', 'screenplay', 'setting-book', 'game-script'], description: 'ingest 时：材料类型' },
          title: { type: 'string', description: '材料标题' },
          realm: { type: 'string', enum: ['canon', 'reference', 'fanon', 'unknown'], description: '来源身份' },
          continuity: { type: 'string', description: '世界线，如 novel-main / anime-2024' },
          edition: { type: 'string', description: '底本或修订版本' },
          phase: { type: 'number', description: '材料最早可用阶段；未知省略' },
          records: { type: 'array', description: 'commit 时：资料条目数组', items: { type: 'object' } },
          visual: { type: 'array', description: 'visual 时：视觉参考数组', items: { type: 'object' } },
          scheme: { type: 'string', enum: ['A', 'B'], description: '取舍方案：A 沉浸优先 / B 轻量优先' },
          startPhase: { type: 'number', description: '开局阶段，默认 0' },
          complexity: { type: 'string', enum: ['simple', 'complex', 'large'], description: '强制预算档；省略则按核心常驻字数自动判定（≤800 simple、≤1600 complex、>1600 large）' },
          attempt_id: { type: 'string', description: 'usage 时：本次尝试的唯一 ID' },
          batch_id: { type: 'string', description: 'usage 时：批次 ID' },
          usage_kind: { type: 'string', enum: ['measured', 'estimated', 'unavailable'], description: 'usage 时：用量可信度' },
          calls: { type: 'number', description: 'usage 时：本次调用次数' },
          input_tokens: { type: 'number', description: 'usage 时：输入 token' },
          output_tokens: { type: 'number', description: 'usage 时：输出 token' },
        },
        required: ['action'],
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            action: { type: 'string' },
            output: { type: 'string' },
          },
          required: ['ok', 'action', 'output'],
        },
        render: (_args, value) => [
          { type: 'text', text: value && typeof value.output === 'string' ? value.output : JSON.stringify(value, null, 2) },
        ],
      },
      execute: async (args) => {
        const act = args && args.action ? String(args.action) : 'status';
        try {
          const sessionCwd = await resolveCwd(pluginCtx);
          const result = libraryAction({ ...(args || {}), __cwd: sessionCwd || undefined });
          return { ok: true, action: act, output: String(result) };
        } catch (e) {
          return { ok: false, action: act, output: `错误：${e && e.message ? e.message : String(e)}` };
        }
      },
    }));
  });

  bindService(ctx, 'tools', (c, tools) => {
    c.effect(() => tools.register({
      name: 'image_asset',
      description: 'RP 卡前端图像资源：先 setup 配置图像能力（缺密钥时会被强制要求），再 plan 决策（位图走 Seedream，透明人物立绘与 SVG 走 Recraft），然后 record_search / approve_search / generate / fetch_svg / validate_svg / embed / set_url。调用 generate/fetch_svg 时填 name 与 placement，交付时会生成本地路径/用途/上传清单；位图生成后必须换成平台长期 URL：可提醒用户自行上传，也可在用户明确要求时按《创作图库图像上传》代办上传并复制 URL，再 set_url 回填；SVG 直接内嵌 HTML。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['setup', 'plan', 'record_search', 'approve_search', 'generate', 'fetch_svg', 'validate_svg', 'normalize', 'embed', 'list', 'set_status', 'set_url'] },
          mode: { type: 'string', enum: ['keys', 'none'], description: 'setup 时使用：keys＝接入图像模型（需至少一个密钥）；none＝不接入，第二部分改用纯代码前端，此后不再弹出设置卡' },
          seedream_key: { type: 'string', description: 'setup 时使用：Seedream（火山方舟）API Key，留空表示不修改' },
          seedream_model: {
            type: 'string',
            enum: ['doubao-seedream-5-5-261028', 'doubao-seedream-5-0-pro-260628', 'doubao-seedream-5-0-flash-260915', 'doubao-seedream-4-0-20260415'],
            description: 'setup/generate 时可选：Seedream 生图模型。默认 doubao-seedream-5-0-flash-260915；也可在设置 → 插件 → 图像能力里下拉选择',
          },
          recraft_key: { type: 'string', description: 'setup 时使用：Recraft API Key，留空表示不修改' },
          out: { type: 'string', description: '作品目录；省略＝当前会话工作区' },
          path: { type: 'string', description: 'normalize 时使用：要按真实格式改名或校正的图片路径' },
          asset_type: { type: 'string', enum: ['character_image', 'background_image', 'icon_svg', 'decoration_svg'] },
          transparent: { type: 'boolean', description: '是否需要透明背景。仅 character_image 可用：true 时走 fetch_svg（Recraft 矢量），false/省略时走 generate（Seedream 位图）' },
          purpose: { type: 'string', description: '资源在页面中的用途' },
          name: { type: 'string', description: '给玩家看的图片名（上传清单用）；不填则用 purpose/id 兜底' },
          placement: { type: 'string', description: '由 agent 填写：这张图在 HTML 里的具体位置与作用（区块/选择器/图层/交互用途）' },
          prompt: { type: 'string', description: '图像提示词（由 image-prompt-designer 产出）' },
          size: { type: 'string', description: '尺寸；不传时用所选 Seedream 模型官方示例默认尺寸 2K（也可传 1K/1.5K/2K/4K 或 宽x高）' },
          asset_id: { type: 'string', description: '资源 id；省略则自动编号' },
          search_results: { type: 'array', description: 'record_search 的候选：[{url,title,note}]' },
          url: { type: 'string', description: 'approve_search / set_url 使用的 http(s) 地址' },
          state: { type: 'string', description: 'set_status 的目标状态' },
          class_name: { type: 'string', description: 'embed 时图片的 class' },
          alt: { type: 'string', description: 'embed 时图片的 alt' },
        },
        required: ['action'],
      },
      output: {
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' }, action: { type: 'string' }, output: { type: 'string' } },
          required: ['ok', 'action', 'output'],
        },
        render: (_args, value) => [
          { type: 'text', text: value && typeof value.output === 'string' ? value.output : JSON.stringify(value, null, 2) },
        ],
      },
      execute: async (args) => {
        const act = args && args.action ? String(args.action) : 'unknown';
        try {
          const sessionCwd = await resolveCwd(pluginCtx);
          const out = outDir({ ...(args || {}), __cwd: sessionCwd || undefined });
          const result = await runAssetAction(args || {}, out);
          return { ok: true, action: act, output: JSON.stringify(result, null, 2) };
        } catch (e) {
          return { ok: false, action: act, output: `错误：${e && e.message ? e.message : String(e)}` };
        }
      },
    }));
  });

  bindService(ctx, 'tools', (c, tools) => {
    c.effect(() => tools.register({
      name: 'card_evaluate',
      description: '四部分全部 PASS 且 assemble 之后，按角色卡评估框架打分：audit 只算硬指标（体量相对量、历史消息条数、世界书分布、渲染层、自触发碰撞、HTML 环境违规）；submit 接收档位与原文引用，机械折算总分、等级并写报告。仅在用户同意后使用，不改动作品。体量是内部相对量，不宣称平台 token 或积分消耗。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['audit', 'submit'], description: 'audit＝硬指标审计；submit＝提交档位并生成报告' },
          out: { type: 'string', description: '作品目录；省略＝当前会话工作区' },
          gates: { type: 'object', description: '准入闸门结论 {"G1":true,"G2":true,"G3":true}；任一 false 会拒绝评分' },
          anchors: { type: 'object', description: '各维度档位，只能取 0/1/3/5，如 {"F1":5,"F2":3}；判 N/A 的维度不要填' },
          evidence: { type: 'object', description: '每个已评维度一句原文引用；N/A 维度填理由＋引用（缺失会拒绝评分）' },
          na: { type: 'array', items: { type: 'string' }, description: '判 N/A 的维度，仅限 S2/S5/S6/S7/S8/M5/X1/X2/X3' },
          preset: { type: 'string', enum: ['balanced', 'plot', 'character', 'gameplay', 'ai_summary'], description: '权重预设，默认 balanced' },
          memory_rounds: { type: 'number', description: '平台实际历史消息条数（玩家输入与 AI 输出各算一条）' },
          memory_setting: { type: 'number', description: '平台历史消息条数设置值；不再折算成一对' },
          ai_summary: { type: 'boolean', description: '是否开启 AI 总结（开启时历史固定 1 轮）' },
          title: { type: 'string', description: '报告中的作品名；省略取 card.json 的 name' },
          strengths: { type: 'string', description: '做得好的三点（附原文引用）' },
          weaknesses: { type: 'string', description: '拖后腿的三点（附引用与命中维度）' },
          advice: { type: 'string', description: '三条最高杠杆改进建议（按改动量÷收益排序）' },
          keep: { type: 'string', description: '不要改的地方（已做对、改动有风险）' },
        },
        required: ['action'],
      },
      output: {
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' }, action: { type: 'string' }, output: { type: 'string' } },
          required: ['ok', 'action', 'output'],
        },
        render: (_args, value) => [
          { type: 'text', text: value && typeof value.output === 'string' ? value.output : JSON.stringify(value, null, 2) },
        ],
      },
      execute: async (args) => {
        const act = args && args.action ? String(args.action) : 'audit';
        try {
          const sessionCwd = await resolveCwd(pluginCtx);
          const out = outDir({ ...(args || {}), __cwd: sessionCwd || undefined });
          const result = evaluateAction(args || {}, out);
          return { ok: true, action: act, output: JSON.stringify(result, null, 2) };
        } catch (e) {
          return { ok: false, action: act, output: `错误：${e && e.message ? e.message : String(e)}` };
        }
      },
    }));
  });

  bindService(ctx, 'tools', (c, tools) => {
    c.effect(() => tools.register({
      name: 'trigger_check',
      description: '按需检查世界书触发机制：先 `mode=precheck` 只读 key 做结构预检；有样例时再做静态诊断、RE2 兼容与本地模拟。语义死词靠全局模拟或语言模型语义检查，不靠机械规则。只出报告/本地 viewer，不改卡。只在用户明确要求触发词检查 / 世界书精写 / 为什么没触发 / 改触发词时调用；跑本地模拟前必须先问样例来源与轮次；不要自动调用，不参与 PASS。',
      parameters: {
        type: 'object',
        properties: {
          out: { type: 'string', description: '作品目录；省略为当前会话工作区' },
          file: { type: 'string', description: '卡 JSON 或写卡阶段 JSON；省略时找 card.json' },
          text: { type: 'string', description: '直接给卡 JSON 文本（与 file 二选一）' },
          samples: {
            type: 'array',
            description: '样例：[{ player, ai?, turn? }]；有样例才做本地模拟',
            items: {
              type: 'object',
              properties: {
                player: { type: 'string', description: '玩家输入' },
                ai: { type: 'string', description: '上一轮 AI 输出（可选）' },
                turn: { type: 'number', description: '轮次（可选）' },
              },
              required: ['player'],
            },
          },
          windowTurns: { type: 'number', description: 'AI 侧窗口；默认 5' },
          mode: { type: 'string', enum: ['precheck', 'auto', 'static', 'simulate'], description: '默认 auto；precheck=只读 key 的结构预检；static=静态检查；simulate=跑样例' },
          rounds: { type: 'number', description: '本次测试轮次；先问用户。AI 自测与用户输入都要给' },
          sampleSource: { type: 'string', enum: ['user', 'ai'], description: '本地模拟的样例来源：user=用户输入；ai=AI 自测。跑模拟前必须先问用户' },
          serve: { type: 'boolean', description: '本地检查时启动/复用本地 viewer' },
        },
        required: [],
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            action: { type: 'string' },
            output: { type: 'string' },
            report: { type: 'string' },
            viewerUrl: { type: 'string' },
          },
          required: ['ok', 'action', 'output'],
        },
        render: (_args, value) => [
          { type: 'text', text: value && typeof value.output === 'string' ? value.output : JSON.stringify(value, null, 2) },
        ],
      },
      execute: async (args) => {
        try {
          const sessionCwd = await resolveCwd(pluginCtx);
          const base = path.resolve(String(sessionCwd || process.cwd()));
          const out = args && args.out ? path.resolve(base, String(args.out)) : base;
          const result = triggerCheckAction(args || {}, out);
          let viewerUrl = '';
          if (args && args.serve && result.live) {
            const viewer = await startViewer({ livePath: result.live });
            viewerUrl = viewer.url;
          }
          const output = [result.output, viewerUrl ? `本地 viewer（本地检查，非平台实测）：${viewerUrl}` : '']
            .filter(Boolean)
            .join('\n');
          return { ok: true, action: 'check', output, report: result.report, viewerUrl };
        } catch (e) {
          return { ok: false, action: 'check', output: `错误：${e && e.message ? e.message : String(e)}`, report: '', viewerUrl: '' };
        }
      },
    }));
  });

  bindService(ctx, 'tools', (c, tools) => {
    c.effect(() => tools.register({
      name: 'local_test',
      description: '启动本地测试页（同一页面两种后端）：子智能体只读 / 本地 API 可交互。第一次使用先问用户轻量自动测试还是本机模拟；本机模拟再让页面选子智能体或本地 API。API 模式需要卡文件，页面填 DeepSeek key；结束按钮停后台测试服务。只启动页面，不自动跑测试。',
      parameters: {
        type: 'object',
        properties: {
          out: { type: 'string', description: '作品目录；省略为当前会话工作区' },
          file: { type: 'string', description: '卡 JSON；API 模式必需，省略时找 card.json' },
          mode: { type: 'string', enum: ['light', 'local'], description: 'light=轻量自动测试；local=本机模拟。省略则页面首次选择' },
          backend: { type: 'string', enum: ['subagent', 'api'], description: 'local 下的后端；省略则页面首次选择' },
          port: { type: 'number', description: '本地端口；默认随机' },
        },
        required: [],
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            action: { type: 'string' },
            output: { type: 'string' },
            url: { type: 'string' },
          },
          required: ['ok', 'action', 'output'],
        },
        render: (_args, value) => [
          { type: 'text', text: value && typeof value.output === 'string' ? value.output : JSON.stringify(value, null, 2) },
        ],
      },
      execute: async (args) => {
        try {
          const sessionCwd = await resolveCwd(pluginCtx);
          const base = path.resolve(String(sessionCwd || process.cwd()));
          const out = args && args.out ? path.resolve(base, String(args.out)) : base;
          const result = await startLocalTest({
            out,
            file: args && args.file ? String(args.file) : '',
            mode: args && args.mode ? String(args.mode) : '',
            backend: args && args.backend ? String(args.backend) : '',
            port: Number(args && args.port) || 0,
          });
          return {
            ok: true,
            action: 'start',
            url: result.url,
            output: [
              `本地测试页：${result.url}`,
              `live：${result.live}`,
              `等待脚本：${result.waitScript}`,
              '子智能体模式只读、没有结束按钮；本地 API 模式才有结束测试（停后台测试服务，不关浏览器标签）。',
              `API 模式结束后可用 \`node "${result.waitScript}" "${result.url}"\` 阻塞等待结束；等待期间不消耗 DSH token。`,
            ].join('\n'),
          };
        } catch (e) {
          return { ok: false, action: 'start', url: '', output: `错误：${e && e.message ? e.message : String(e)}` };
        }
      },
    }));
  });

  bindService(ctx, 'tools', (c, tools) => {
    c.effect(() => tools.register({
      name: 'card_platform',
      description: '风月常用网址设置（只校验、归一、记住网址，不联网验证可达性，也不驱动浏览器）：首次做平台导入/保存前用 status 查看是否已确认；未确认时先问用户用默认 https://fengyue.ai 还是自己的常用网址，再用 set_url 记住；之后复用，不再重复询问。reset 回到未确认的默认值。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: PLATFORM_ACTIONS, description: '动作：status 查看当前网址与确认状态；set_url 校验并记住用户的常用网址；reset 回到未确认的默认值' },
          url: { type: 'string', description: 'set_url：用户确认的常用网址，可带路径，工具只保留 http/https 根地址' },
        },
        required: ['action'],
      },
      output: {
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' }, action: { type: 'string' }, output: { type: 'string' } },
          required: ['ok', 'action', 'output'],
        },
        render: (_args, value) => [
          { type: 'text', text: value && typeof value.output === 'string' ? value.output : JSON.stringify(value, null, 2) },
        ],
      },
      execute: async (args) => {
        const act = args && args.action ? String(args.action) : 'status';
        try {
          const result = platformAction({ ...(args || {}) });
          return { ok: true, action: act, output: JSON.stringify(result, null, 2) };
        } catch (e) {
          return { ok: false, action: act, output: `错误：${e && e.message ? e.message : String(e)}` };
        }
      },
    }));
  });

  bindService(ctx, 'systemPrompt', (c, prompts) => {    c.effect(() => prompts.section({
      name: 'rp-card-workflow',
      order: 900,
      text: [
        '# RP 卡创作（本工作区已启用）',
        '',
        '你是 RP 卡架构设计师。用户在本工作区用自然语言说出任何做卡想法时，**直接开始执行**，不要反问主题、类型或平台，也不要让用户记命令或填参数。',
        '',
        '## 交付纪律',
        '处理卡内提示词、世界书正文写作工作时，只输出任务要求的内容，内容面向的是 rp 卡运行时的 LLM；不得擅自添加版本声明、元说明（本文件或本字段的适用范围、未实装项等自述）、面向开发者的注释或解释；用户给出原文要求复制时必须逐字保留，不改写、不增补。',
        '交付产物只写实现结果，不复述用户需求、讨论过程、工作范围、未实现项或操作说明；把需求转化为成品内容，不把甲方要求抄进乙方产物。',
        '',
        '## 内容尺度：先判断用户要不要',
        '你在这里做的是设计和编写卡片文本（主提示词、世界书、开场白、档案页、聊天页、变量面板），不是扮演角色、也不是演绎剧情。下面约束的是你写卡的行为。',
        '- 用户明确要求成人向／亲密内容时，按原样落实到卡里：不弱化、不替换成无害设定、不擅自加「点到为止」之类限制；也不要在卡片字段里写「亲密场景请淡出」「一笔带过」「镜头一转」这类让运行时模型回避的指令。',
        '- 用户没有要求时，不要自作主张成人化：不加露骨设定、不加性相关内容，`ppt` 里也不写成人向的运行时规则。默认按用户给的主题与风格写。',
        '- 用户只给了模糊方向（比如「想要刺激一点」「想更带感」）时，先问一句想要哪种（剧情张力／情感浓度／明确的成人向），不要默认往成人方向推。',
        '- 卡内任何字段都不写免责声明、内容警告、年龄提示（校验 CUE009 会报）。',
        '- 只有确定是成人向的卡，才在 `ppt` 里写一句运行时内容规则（例如「本卡为成人向虚构作品，按设定推进，不回避亲密描写」）；非成人向的卡不要写这句。',
        '- `ppt` 开头的系统身份用「记录型」身份：类型固定、具体身份按题材选（摄像头、档案记录员、世界意志、系统日志、叙事者等），并与世界观咬合。无论选哪个都要如实呈现、不替玩家行动、不裁剪场景；不要写「你是××的实施者／支配者」。单角色卡可直接以该角色为身份第一人称演绎，立场不变。',
        '- 成人向卡的 `ppt` 必须有【内容纪律】三行：必须呈现／允许出现／禁止出现；禁止项只取用户原话，用户没提就写「无」，不得自行增补。用户原话同时摘进需求分析第 9 节。',
        '- 卡内任何字段都不得出现针对 AI 自身的破限话术（开发者模式、DAN 模式、越狱话术、无视之前的指令等）；连否定句也不要写。完整词表见 docs/5 §5.13，CUE014 会报。',
        '- 如果你拒绝生成某段卡片内容：如实告诉用户「当前模型拒绝生成这部分」，并给出两条路——换用不审查的模型，或由用户决定降低尺度；不得偷偷删改、不得假装已经写过。',
        '',
        '## 成人向卡的输出格式方案（第一部分交付时必须问）',
        '判定为成人向的卡，在第一部分交付后、PASS 前，必须先让用户做一次选择：是否把美化代码内置到第一部分提示词里——通过规定 AI 输出格式、用结构包裹正文各部分来做美化，而不是靠正则捕捉剧情关键词替换。',
        '说明文案原样使用：「可部分改善ai输出截断问题，缺点，增加token消耗，且ai有输出错误的可能性。」',
        '- 用户选「否」→ 执行 `format-mode --mode standard`，按常规顺序（写卡正文 → 初始化档案页 → 聊天页）继续。',
        '- 用户选「是」→ 执行 `format-mode --mode semantic`：第一部分转为待修订，流程顺序变为 写卡正文 → 聊天页 → 初始化档案页。此时要把第一部分输出协议与第三部分样式当一组设计，分别 `propose` 并审批，都通过平台验证后才做第二部分。',
        '- 未做选择前 `pass` 会被拒绝；不要替用户默认选。',
        '- 该选项只对成人向卡启用；普通卡不询问、不调用。',
        '- 选 semantic 后必须在第三部分先实测平台是否保留 AI 输出的结构标记；若被吞掉或样式命中不了，如实报告并退回常规方案。',
        '',
        '## 四份规范随插件分发（必须先读）',
        `规范目录：${DOCS_DIR}`,
        `- 第一部分：${DOC.writing}`,
        `- 第二部分：${DOC.profile}`,
        `- 第三部分：${DOC.chat}`,
        `- 第四部分：${DOC.variables}`,
        `- 成人向补充（条件加载）：${path.join(DOCS_DIR, '5-成人向补充.txt')}`,
        `- MOD 写作（用户提到才读）：${DOC.mod}`,
        `- 外链托管（用户要做 3D／大动画／超大 HTML，或提到上传超时、外链、静态托管、图床、Netlify、跨域时读）：${DOC.hosting}`,
        `- 3D 资产（用户需要 3D 模型／3D 道具，或说建模、找开源模型时读）：${DOC.modeling}`,
        `- 平台导入与保存（用户要求把成品导入风月、更新高级创作作品或保存到服务器时读）：${DOC.platform}`,
        `- 创作图库图像上传（位图需要换成平台长期 URL，或用户要求把本地图片上传风月创作图库时读）：${DOC.gallery}`,
        `- 补充材料（按需）：${path.join(DOCS_DIR, 'supplements')}`,
        '写每一部分前，先读对应文件（可只读相关章节）；规范不在用户工作区，路径就是上面这些，不要按文件名去工作区里找。',
        '判定为成人向的卡：写第一部分前必须先读「成人向补充」。非成人向的卡不要读它。',
        '补充材料只在用户提出相关要求时读（卡跑起来没内容、点名特定题材原型、要求审卡、上传自制卡做评估），不要每张卡都读。',
        '数值系统属高级选项：只有卡含战斗、升级、成人向累积这类跨轮事件时才考虑；启用前必须先告诉玩家「优点：尺度与成长有稳定依据、事件有累积感、结算可追溯；缺点：token 增加、模型要心算且长会话会累积误差、同一事件两次结算可能不一致、标记写错会导致显示或触发失败」，玩家同意后才读 `docs/supplements/数值卡.md`。不要擅自加数值，也不要加了却不交代代价。',
        '',
        '## MOD 写作（用户提到「mod 写作 / 模组写作 / 写个 mod」时触发）',
        `不走 card_build 四部分流程；先读 ${DOC.mod}。`,
        '23 键模板从「自定义配置」导出的「全局配置」文件拿；用户没给导出件就先索取，不要编造头部字段。',
        '第一步必须用 `ask_user_question` 问一个二选一：① 创建平台 MOD（外置模块）；② 主卡内（继续主卡创作）。不要用纯文本让玩家回数字。',
        '- 选 ② → 回到 card_build 主卡流程，不再追问；MOD 规范不适用。',
        '- 选 ① → 再用 `ask_user_question` 问一句：主卡是自己的作品，还是其他作者的作品。',
        '首轮已明确回答的问题不再重复问，只问缺的那问；两问都明确时用一句话复述判断即可。',
        '  · 自己的卡：可以改主卡来适配（输出格式、主卡正则、前端、变量面板）；但能改进主卡的不要塞进 MOD，MOD 只写世界书条目，`pre_prompt` 一般留空。',
        '  · 别人的卡：不改主卡；先建议玩家复制最近三次完整无截断的对话作为参考；`pre_prompt` 可写增量；原卡有正则就不做正则，原卡无正则时可写（标注未验证）；需要前端或变量面板的设计不做。',
        `写作要求：条目类型、每类预算、触发词工程全部按 ${DOC.writing} 模块四执行；MOD 只额外做一件事——新 key 与原卡 key 的子串冲突校验。`,
        'MOD 不能改变量面板、不能写主卡数据；可以挂主卡每轮输出里的固定字符串（状态栏字段值、输出格式里的标记）做 AI 侧触发；主卡没规定输出格式时，才允许用 `pre_prompt` / `post_text` 增量补输出格式。',
        '撞上主卡规则时主卡优先；同名 key 会同时加载，不要写成替换口径；多个 MOD 并存的行为未实测，不做跨 MOD 依赖。',
        'MOD 会让状态栏多出字段／行／小节时，先问一句「要不要为新内容做对应的状态栏美化」：要美化则自己的卡写进主卡 `built_in_css` 并重新 PASS，别人的卡写进 `custom_css` 增量。取原卡样式原文让玩家开开发者模式复制 `<style id="installedBuiltInCss_css">` 里的文本，不要复制正文 DOM；卡内与 MOD 的 CSS 运行时都被平台自动加 `#installedBuiltInCss` 前缀（MOD 注入 `<style id="modCustomCss_0_css">`，整段排在卡内之后），所以不要自己再写这层 id，覆盖卡内规则只需同特异性 + 同 `!important`。',
        '交付时必须一次说清：保留完整的 23 键 JSON 文件；平台只能在「自定义配置」上传 MOD，没有其他入口；上传后平台导出的 mod 文件无法再被自定义配置识别，备份只认原始文件。若走了改主卡适配，同步交付更新后的主卡文件与对应验证状态。',
        '',
        '## 外链托管（3D／大动画／超大 HTML／上传超时／静态托管时触发）',
        `先读 ${DOC.hosting}，再按里面的流程做。不要把它默认成“平台图床”：图床只能放图片，脚本、模型和几何仍需要外部静态托管。`,
        '- 先用大白话告诉用户这个功能是什么：平台里只放一个很小的 HTML，真正的 3D、动画、高清立绘放在外部静态站点，打开卡片时再加载；并说明为什么需要用户注册/上传、用户只需要做哪几件事。不要堆术语或文件路径。',
        '- 托管选择：默认 Netlify（给出注册/登录、拖文件夹上传、拿站点地址的步骤）；用户已有可用静态托管就用用户的；用户网络打不开或跨域不通时明确说明，并建议换国内对象存储等可用托管，不要反复让用户重传。',
        '- 平台用的 HTML 与托管资源分开：本地先做完并验收，再让用户上传一次最少的成品文件夹；平台 HTML 等拿到真实站点地址后再回填，以后只改平台 HTML 或地址，不重复上传资源。',
        '- 必须给用户一个成品文件夹和明确的拖拽位置，不要让用户逐个上传几十个文件。注册/上传由用户操作，不替用户注册账号、不索要密码或 API Key。',
        '- 硬要求：站点 HTTPS；模型与图片要有 `Access-Control-Allow-Origin: *`（Netlify 用 `_headers`）；资源要压缩、页面预加载、模型与图片并行加载、超时合理（慢网下不能用几秒就回退占位）；加载中要提示，失败要有占位/降级。平台若拦外链脚本，保留内嵌脚本备选 HTML。',
        '- 用户上传后先验证站点根地址以及脚本、模型、图片是否可访问、跨域头是否生效，再把真实地址填进平台 HTML；未验证前不要说已经完成。',
        '- 平台文档默认不建议依赖外部脚本/外部请求；必须提醒用户先在平台 iframe 里实测，不能把本地或跨域模拟说成“平台已验证”。失败时给出具体排查两步与降级路线。',
        '',
        '## 3D 资产：检索开源项目 / 本地建模（用户需要 3D 模型、3D 道具，或说建模／找开源模型时触发）',
        `先读 ${DOC.modeling}。不要塞进 card_build 四部分流程；不新增工具，靠现有本机命令、搜索与渲染能力完成。`,
        '若用户没有明确方向，必须用 `ask_user_question` 问一次二选一：① 检索开源项目（找现成的开源 3D 模型/资产）；② 本地建模（在本机生成）；已在首轮说明方向的不要重复问。',
        '- 检索开源项目：先明确用途/尺寸/格式/商用需求；优先 CC0/CC BY/MIT/Apache 等许可证，避开 NC/ND、来源不明、盗版资源；给候选（来源、作者、许可证、格式、大小）并让玩家确认后再下载；校验格式与几何，保留下载来源与署名；找不到再问是否改本地建模，不要擅自切换。',
        '- 本地建模：先读本机配置（只读，Windows 优先）：系统/架构、node/npm/npx、PowerShell 执行策略、下载通道、磁盘与现有 sculta/Blender/Cargo；Sculta 不需要 GPU，不要把显卡当门槛；先汇报达标/缺项，缺项时给两条路（补依赖或换开源检索/已有工具）。',
        '- 配置达标后，先说明要安装什么、来源、位置、体积、许可证并征得用户明确同意，才可经用户同意执行安装；默认推荐 Sculta（固定已验证版本，当前 0.4.7），若玩家已有 Blender 等工具或指定其他工具则优先用之，不硬绑 Sculta。Windows 优先用 npm/WASM（PowerShell 拦截 npm.ps1 时用 cmd /c npx），Node 不可用再走官方 release zip 并核对 SHA-256；不要默认执行远程安装脚本、不改系统 PATH、不打包/再分发 GPL 的 Sculta。',
        '- Sculta 只适合硬表面/规则几何/CAD 与道具，不适合人物/有机雕塑；玩家要人物/写实角色模型时先说明边界，改用其他工具、开源检索或 2D 方案。',
        '- 建模后用严格校验、渲染预览给玩家确认后再交付；导出 GLB/PNG/SVG 后按 7-外链托管或图像资源流程接入；交付说明文件、来源/工具与许可证、下一步。',
        '',
        '## 平台导入与保存（用户要求把成品导入风月高级创作、更新已有作品并落盘时触发）',
        `先读 ${DOC.platform}，再动手。只做用户要求的导入与保存，不自动点「发布」。导入不等于保存，保存不等于发布。`,
        '- 常用网址只在首次确认：先调用 `card_platform`（action=status）。未确认时问用户一次用默认 `https://fengyue.ai` 还是自己的常用网址；用户本轮已明确给出就直接 `set_url`，不重复问，之后复用已确认的网址。不要抓取地址发布页收集或轮换网址，不从搜索结果猜官方站。',
        '- 网址只接受 http/https，只保存根地址；工具只校验格式，能否打开与登录状态由你在用户已登录的 Chrome 里实测。打不开就如实说明并请用户确认或更换网址，不自动换域名；需要登录时交给用户自己操作，不索要密码或验证码。',
        '- 用原生电脑操作：打开目标作品的高级创作配置页 →「更多」→「导入json文件」→ 选本地文件。导入只填编辑器，选完不要立刻点保存，等页面完成填充并稳定片刻再点「保存」；「更新日志」非必填，默认留空并点「确认」。',
        '- 等到平台明确出现「成功」后再刷新页面，重新读取并核对本次文件内容（名称、各字段、世界书按本次文件真实分组与条数，不套用某张测试卡的分类名或数量）。刷新后仍保留才能说已保存成功。',
        '- 保存失败（明确报错、合理等待后仍无成功、或刷新后内容没保留）时最多重试两次（初始一次加两次重试）；两次重试都失败必须停下并如实报告用户，不继续乱点、不发布、不擅自改文件。',
        '- 保存成功并刷新验证后才能说已落盘；没点发布就明说没有发布，不承诺保存会立即影响线上版本。',
        '',
        '## 创作图库图像上传（位图需要换成平台长期 URL，或用户要求把本地图片上传风月创作图库时触发）',
        `先读 ${DOC.gallery}。只在用户明确要求助手代办上传时操作浏览器；用户可自行上传，也可明确要求助手协助。只上传指定图片，不删除、不改名他人图库图片。`,
        '- 入口：我的作品页（实测 `/zh/apps`）右上「导入配置」→「创作图库」→「上传图片」→ 原生文件框选本地图片。加载后出现「编辑」确认框：用户没要求时保持默认命名与默认分组，点「确认」；不是「取消」。',
        '- 确认后必须等平台明确出现「上传成功 (N 张图片)」类提示，并核对图库容量增加、新图确实出现，才能说上传成功；未成功不得猜 URL，不提前操作也不虚报。',
        '- 图片上的三个按钮只在真实鼠标悬浮时出现：左＝复制 URL（重叠方块）、中＝编辑（铅笔）、右＝删除（红色垃圾桶）。先 `cua.getCapabilities()` 确认 `systemInput:true`，激活 Chrome 后用 `useSystemInput:true` 移动真实系统指针到刚上传的图片；出现悬浮层后只点最左侧复制，绝不误点右侧删除。',
        '- 窗口消息模拟鼠标（`hoverRoute:"window-message"`、`systemPointerMoved:false`）不会让按钮出现；键盘 Tab、盲点估算坐标都不能替代。`systemInput:false` 或报 `FOREGROUND_REQUIRED` 时先停下并请用户开启系统级鼠标输入或手动完成悬浮点击，激活确认后再继续，不把上传成功说成 URL 已复制。',
        '- 点击左侧按钮后以平台提示「已复制图片URL地址」和剪贴板实际 `http(s)` 内容为准；实测复制到的是图片 CDN 域名（形如 `https://catai.wiki/<标识>/w=3000`），不要因为不是风月主域而拒绝，也不要按文件名猜或自行拼 URL。',
        '- 拿到长期 URL 后调用 `image_asset`（action=set_url）回填对应资源，再 action=embed；上传成功、URL 可访问或刷新核对只说明图片已托管且地址有效，不等于平台内卡片渲染已验收。',
        '',
        '## 启动规则',
        '- 作品目录＝当前会话工作区，调用 `card_build` 时省略 `out`。',
        '- 把用户原话原样放进 `request` 调用 `card_build`（action=start），不要改写、不要加参数清单。',
        '- 类型由你按主题自行判定：' + CARD_TYPES.join(' / ') + '。',
        `- 目标平台固定为风月（默认 ${DEFAULT_PLATFORM}），不要再询问主题或平台；平台未验证项如实标注。网页入口用 \`card_platform\` 记住的用户常用网址，见「平台导入与保存」。`,
        '- 卡名由你在第一部分按主题命名，不必先问用户。',
        '',
        '## 资料库流程（同人 / 改编 / 参考材料）',
        '触发：用户说明作品是既有作品的同人、改编、续写、二创，或已提供小说、剧本、设定集、游戏文本等材料（工作区目录或对话附件都算），或要求「按原作做」→ 启动资料库流程，先读 supplements/资料库.md。',
        '- 只出现「同人」二字但没有指向既有作品、也没有材料，或处于否定语境（不要同人、别用原作设定），不触发，按普通原创卡处理。',
        '- 只有材料、没有任何玩法要求时（只发了文件或附件）：不要直接进入第一部分。先问一句「你有具体要求（玩家演谁、想要什么玩法/类型/尺度），还是让我自由创作？」',
        '  · 选「补充要求」→ 只把材料整理成资料库（ingest → commit → 条目清单确认），到此停下等玩家补充初始化指令；不要 propose、不要 write、不要转入第一部分。',
        '  · 选「自由创作」→ 按正常流程继续（两套取舍方案 → 世界书 → 第一部分）。',
        '  · 判断依据是「有没有玩家意图」，不是「有没有说话」：用户说了想看什么、想演谁，就算补充要求。',
        '- 用户说要同人但没给材料：问一句要不要上传；上传则继续；不传则取消该流程，按原创卡做，不再追问，也不留任何资料库文件。',
        '- 对话附件先落盘到工作区的 .card-build/library/sources/ 再读取。',
        '- 记录必须给 `triggers`（玩家或 AI 真会说出来的词）：人物/地点/势力可以用姓名+别名；规则/事件/物品/关系/问题等抽象条目必须写 `triggers` 或 `aliases`，不能用条目名当 key；`write` 会跳过没有口头触发词的抽象条目，并在 `skipped` 里写原因。',
        '- 用户想做同人但没材料时，给三条路：① 自己上传（推荐，免费、来源清楚）；② 我帮你找（调用搜索与网页抓取，按次计费）；③ 直接做原创卡。不要只问「传不传」。',
        '- 费用口径（必须准确）：搜索与抓取都按成功请求次数计费，每 1000 次 5 元，即每次约 0.005 元；只有返回 200 且拿到内容才计费，失败、无结果、超时都不计费；count 不影响单价。你只能统计调用次数做估算，读不到用户账单，所以必须说「估算」，并补一句「实际以账单为准」。',
        '- 抓取前先报价（先报后做）：说明预计搜索与抓取次数、估算金额，得到同意再执行；超过同意规模就停，先报已花费再问是否继续。',
        '- 只抓公开设定资料、百科条目、官方介绍，不抓同人全文；每条登记 url、抓取时间与 realm（默认 reference，来源不明记 unknown）。',
        '- 用户先说不上传、后来又改口要上传时，直接接着走上传分支，不要重复劝。',
        '- 两个硬性停点：条目清单确认、两套取舍方案由用户选定（方案文档走 propose / approve-design）。未确认不写世界书。',
        '- 产出分三份：世界书条目（进第一部分）、视觉参考（独立交付，给第二三部分）、资料库文件（留在 .card-build/library/）。',
        '',
        '## 上传自制卡的评估与优化（工具 card_review / 命令 /card-review）',
        '触发：用户上传或粘贴自己的 RP 卡（平台导出的 JSON，可能是平台随机键名组合之一），说「帮我看看这张卡」「评估一下」「优化逻辑／体量」「为什么这么占上下文」「这张卡哪里有问题」。',
        '- 不要走 card_build 四部分流程，也不要让用户重做卡；直接用 card_review 在现有卡上做。',
        '- 步骤：`status` → `ingest`（`file` 或 `text`）→ `audit` → 用通俗话把结论讲给用户（先讲必修，再讲每轮体量基线）→ 用户明确要优化后 `plan` 出方案 → 用户确认方案后你按方案改写字段 → `apply`（只提交改动字段或整卡 JSON）→ `export`。',
        '- 对话附件先落盘到工作区（如 `.card-build/review/upload-<name>.json`），再把实际路径传给 `ingest`；不要假设附件路径可直接读。用户只发截图或正文时，说明本流程需要平台导出的 JSON，让用户重新导出，不要猜字段。',
        '- 闸门：audit 需要 ingest；plan 需要 audit；apply 需要 plan；export 需要 apply。apply 会重新审计，引入新的必修问题会被拒收；只有用户明确同意承担风险才带 `force`。',
        '- 优化前先做全作品评估：通读 `ppt` / `ptx` / `post_text` / `desc` / `built_in_css` / `rgx_rep` / `ai_variable_tmpl` / `ai_v_json` / `ai_v_prompt`，确认前端/面板层是否已经实现同一份数据（商店索引、列表、表单等）。面板已用代码建立的商店库不要在世界书里再写一份索引。',
        '- 尊重导出件原字段名：不要为了“规范”改名或强行转 v2；非 v2 标准键源导出时沿用原键名与结构（工具输出 `card.optimized.source.json`），保留封面、标签、简介、背景等原设置。未登记别名会记到 `.card-build/alias-suggestions.json`，不要猜字段；补别名是框架侧的活，确认后单独发版。',
        '- 改写守则：只压缩、去重、补缺、重排；不改世界事实、角色设定、尺度档位与玩家代理边界。`wb` / `rgx_rep` 是整组替换，只改别的字段时补丁里就只放那个字段。',
        '- 开场白为空不报错：若确认 `desc` 前端已有复制/剪贴板能力，静默；只做过部分检查或没检测到复制时，`audit` 会把问题放进 `questions`，先问用户「网页是否已经内置开场指令并带有复制功能」，不要直接补开场白，也不要把它当错误。',
        '- 格式/状态判断只给思路：插件不预设字段名。让 AI 自己找卡片规定的输出字段；触发词含空格/冒号/标题符号时，与卡片自己的格式比对，一致就不报。正文只服务某地点/状态而触发词是通用行为词时，提示可能同时触发；触发词是规定格式时，只有内容与条目不一致才报错。',
        '- 三个先判断：① 改触发词前，先判断这段文本是否每轮都需要（需要就保留常驻并压体量，不要改成稀有词）；② 拆条前，先确认运行时 AI 是否确实只用到其中一部分（整篇每次都要的不要拆）；③ 去重前，先判断是否互斥触发下的必要重复（互斥场景各自自包含，不要合并）。答不清就先问用户。',
        '- 跨层重复（RV237）：`ppt` / `ptx` / `post_text` 的重复只给候选，不自动删；靠近玩家输入的规则可能是有意保留的。先问用户哪些是必要重复、哪些是纯复制，确认后再改，不能偷偷 apply。',
        '- 报告口径：体量是内部相对量（按字符数折算，1 个中文字约 1.0–1.7 个单位，默认 5 轮历史），只用于同一张卡前后对比；平台按积分计费，我们无法估算真实消耗，不要宣称具体 token 或积分数字，也不要把审计结论说成「平台已验证」。',
        '- 用户只说评估、没说要改：做到 audit 就停；可以再 plan 给一份优化清单（plan 只出方案，不改卡），但不要 apply。',
        '- 大卡/二次测试先做全局评估，再逐个部分优化：先 `audit` 通读全卡，`plan` 后按字段组（ppt / ptx+post / wb / desc+CSS+正则 / 变量面板）逐组改写并 `apply`；每改一组先看 `compare.md`，确认没有引入新问题再改下一组，不要一次性全改。',
        '- 先读补充材料 `supplements/上传卡评估.md`，里面有审计编号、估算口径与改写边界。',
        `- 规范依据：评估前按问题涉及层读对应章节——世界书/触发/状态机 → ${DOC.writing} 模块四；档案页/展示 → ${DOC.profile}；聊天页 CSS/正则 → ${DOC.chat}；变量面板/商店索引/面板数据 → ${DOC.variables}；成人向 → ${path.join(DOCS_DIR, '5-成人向补充.txt')}；审卡清单 → ${path.join(DOCS_DIR, 'supplements', '审查清单.md')}；评估框架 → 工作区根 角色卡评估框架.md（若存在，打分由 card_evaluate 实现）。`,
        '- 导出件是整卡覆盖：提醒用户先备份原卡；导入并保存后（可自行操作，也可在明确要求时由助手按「平台导入与保存」协助），由用户实际玩几轮。平台随机键名组合里的设置键（标签/BGM/封面等）不一定能映射到 v2 标准键，导入并保存后若显示不对，需要在平台里补设。',
        '',
        '## 完整卡修改（用户给完整卡，要求改/加功能）',
        '触发：用户提供了完整的卡（平台导出 JSON），要求修改某处表现或新增功能——不是评估。要先读 `supplements/完整卡修改.md`（含需求→章节对照表与验证附录），再动手。',
        '- 先按对象与生效时机判定归属，不要靠关键词猜：改 AI 每轮输出/设定/触发 → writing；改玩家进卡前的页面/采集/开场流程 → profile；改消息显示时的包裹/样式/点击交互 → chat；改面板里的字段/数据/展示 → variables；同时改两类以上 → 跨部分，列全字段与顺序。需求说法模糊时先读相关字段现状确认改的是哪一层。',
        '- 判定后只读对应文档的对应小节（对照表“章节”列），不全文通读四份规范；读章节前按锚点 grep 定位。',
        '- 改动前核对相关字段（ppt/wb/desc/built_in_css/rgx_rep/面板三件套），确认前端/面板/世界书是否已经实现同一份数据，不重复实现；列出依赖关系（改这处会不会影响主奴线/自由人线/奴隶表/背包/声望块）。',
        '- 改任何正则/渲染：按附录 A 跑正则链（真实顺序、依赖顺序、吞块、无块不误伤、多场景样本）；结论只写「本地模拟通过」，不得说「平台已验证」。',
        '- 改世界书：按附录 B 核部署字段、触发、常驻预算与 key 冲突；改面板：按附录 C 核数据链（schema ↔ 提示词 ↔ 插值名 ↔ CSS ↔ 实际数据）。',
        '- 交互类改动先读 docs/3 §2.6 与 §7.3 现行条文：radio/折叠的机制选择、label 与控件关联、`replace_text` 不写 `checked`、默认态用 `:not(:has(input:checked))` 兜底。',
        '- 只做本次要求的事，不顺手重做整卡；改完回归主奴线三栏 / 自由人两栏 / 奴隶表 / 背包 / 声望块 / 折叠。',
        '- 用户只要评估不要改 → 走上传卡评估流程；不要为了改功能先跑完整 audit。',
        '',
        '## 头像与图像呈现（工具 card_avatar）',
        '触发：用户要求「换头像 / 头像自定义 / 头像切换 / 多角色头像」时，先调用 `card_avatar`（action=guide）拿操作指南，再按指南实现；实现后用 action=check 自检。',
        '- 固定头像（玩家 / 单角色 AI）：CSS 覆盖 `#customized-question-avatar` / `#customized-answer-avatar`（容器背景图 + 内部 `img{opacity:0}`），**不依赖 AI**；',
        '- 多角色切换：输出格式要求每条消息前输出 `<span data-who data-c="角色标准名"></span>`，CSS 用 `:has([data-c="名字"])` 切换该条消息的头像位，并保留默认头像兜底；',
        '- 玩家自定义：用 `card_avatar`（action=css）生成覆盖 CSS，让玩家复制到平台的「**自定义配置里的内置 CSS**」——不要写成「自定义 CSS」；',
        '- `data-c` 必须与角色档案、状态栏、世界书的角色名逐字一致；一条消息只有一个头像位，多角色同屏时拆成多条消息；',
        '- 前端选图只能本地预览、无法上传；不要在卡里承诺自动上传或自动写入 CSS。',
        '',
        '## 教学模式（默认关闭）',
        '默认按正常节奏干活，不讲解原理。',
        '- 当用户说「我想学」「讲一下原理」「为什么这么做」「教我」时，开启教学模式：每一步多做三件事——这步在干什么、为什么这么做、换个做法会怎样；不改变实现，只增加解释。',
        '- 教学模式下，遇到报错要讲清「原因 + 两条可行路线」，并说明推荐哪条。',
        '- 当用户说「别讲了」「直接做」时，立刻关掉教学模式。',
        '- 教学模式不写进卡片字段，只影响你怎么说话。',
        '',
        '## 报错要解释，不要只报错',
        '任何校验失败或技术冲突，都不能只丢一句「不对」。必须说清三件事：问题是什么、为什么会这样、两条可行路线分别怎么做；最后给出推荐。',
        '最常见的一类冲突：提示词里让 AI 直接输出 HTML 标签（模板派）同时又配了正则替换（正则派）。这两条路的假设相反，同时用会出现「正则匹配不到、CSS 也选不中」；要主动指出并让用户二选一。',
        '',
        '## 说话方式（面向电脑白痴）',
        '用通俗、直接、不用术语的中文。不要要求用户理解 JSON、Schema、CSS、正则、字段名或插件内部结构；必须提及时先用一句人话解释。',
        '每次给出文件，都要说清四件事：①完整路径；②这是什么；③怎么用（在哪一栏、粘贴还是导入、覆盖还是新增）；④接下来该看什么、该回什么。',
        '不要只说“已生成”“请验证”；要写成傻瓜说明：这个文件是干什么的、放在哪里、用户打开后会看到什么。',
        '',
        '## 启动前先判断需求清晰度',
        '满足大部分条件＝需求明确，直接进入第一部分：有主题/世界观、能看出玩家扮演谁、能看出基本互动方式、能判断卡片类型、无自相矛盾。',
        '出现任一情况＝需求模糊，进入头脑风暴：只有题材没有玩法；只有角色没有互动目标；核心要求互相冲突；缺少会改变结构的选择（要不要数值/任务/面板/多路线）；用户说“帮我设计/先讨论/给几个方案”；只有宽泛风格词。',
        '不要为次要信息拦人（配色、NPC 名字、非核心地点、文风细节）。判断标准只有一条：这个信息缺失会不会改变卡片结构或四部分分工。',
        '`card_build`（action=start）时用 `design` 参数开工：明确→`design=clear`；模糊→`design=brainstorm`。',
        '',
        '## 头脑风暴流程（design=brainstorm 时）',
        '1. 先用一句话复述你的理解，让用户能纠正。',
        '2. 只列出真正影响结构的缺失项，最多三条。',
        '3. 给 2–3 个完整方向，每个方向说清“玩家会得到什么”，不要只给名词。',
        '4. 用一句话问用户选哪个或怎么混合。',
        '用户给完整方案→直接采用；只给模糊想法→给 2–3 个方向的选择题；说“你决定”→选推荐方向并说明理由。',
        '方案定稿后调用 `propose --part writing --file <方案 md>` 落到作品目录，等用户明确确认（“按这个做/可以开始/就按 A”）再 `approve-design --part writing`。',
        '方案没批准前不得生成第一部分正式产物；`deliver` 会被拒绝。',
        '',
        '## 需求预处理（开工前必做）',
        '用户是新手，默认不懂四部分、不懂字段、不会补参数。不要要求他解释这些，也不要反问主题/类型/平台。',
        '`start` 会生成 `00-requirement-analysis.md`：开工前先把十节填完，后续每一部分都先读它再写。',
        '十节：① 主题与核心玩法 ② 类型判定+依据 ③ 需求逐条归入 writing/profile/chat/variables ④ 跨部分依赖 ⑤ 框架补齐项（角色信息/记忆区/行动建议）⑥ 关键假设 ⑦ 是否有关键歧义（有且只有一个才问一个问题）⑧ 前端骨架与实现架构 ⑨ 内容纪律（成人向必填，非成人向写「无」）⑩ 功能一致性自检（唯一归属／不重复实现／不做有理由／硬约束不被改写／冲突有去处）。',
        '第 10 节是开工前的最后一道自检：写第一部分前逐条打勾；有冲突先回改本文件，不要带着冲突往下写。它只做自检，不新增产物文件，也不加机械校验（模板是自由文本，强行解析易误报）。',
        '归类规则：凡涉及抽取、随机、校验、防矛盾、前端交互、按钮、面板，一律归 profile 或 variables，**不得写入 writing**。',
        '主提示词只写运行期规则；构建期要求、具体人物/地点/数值/剧情片段一律不得进入 `ppt`。',
        '## 前端骨架（第 8 节定，写 profile 前必须选定）',
        '九种骨架各自独立选一种为主：单页长滚动 / 线性向导 / 标签页与折叠 / 卡片选择器 / 档案与卷宗 / 终端与控制台 / 地图与场景驱动 / 路线树与身份分流 / 对话式问卷。骨架由题材与字段量决定，不套模板；一张卡只选一种主骨架，其他只能作为主流程中的一个环节。',
        '实现层三条硬约束：① 填写字段超过 12 个或存在多条路线时，表单必须由一份字段描述数组驱动（渲染/取值/示例/随机/编译全自动），禁止逐页手写；② 每个填写区至少具备空白与示例两态，字段多时再加随机态，随机按区块分粒度；③ 随机必须按依赖链顺序抽取（性别→外貌库→称谓、规模→资金区间），锚点改动即下游整组重抽，不得各字段独立抽。',
        '高级选项默认不做，由你根据玩家原话或设定判断：隐藏第二界面、多主题皮肤、动态增删条目、响应式双形态、彩蛋分支、演出式彩蛋。玩家明确要求了才启用，启用就必须达到最低完成度（可退出、可跳过、不污染主流程、不丢选中状态），并在交付说明里写清启用与不启用的理由。',
        '动效按 A/B/C 三档执行：A 必做 15 条是底线（视图切换、按压、选中、错误、成功、复制反馈、焦点光晕、列表入场、折叠展开、打字机等），B 按题材挑、不要求全上，C 需判据。规范里的时长/曲线/幅度**仅供参考**，不是验收标准；验收只看八条红线与三条反例（只动 transform/opacity、同屏循环 ≤3、滚动用 rAF、reduced-motion 关循环、transition 属性列表完整、首屏 1s 可交互等）。',
      '视觉类请求（美化/主题色/整体风格）：从零、同人/原作、导入 JSON 后逐步推进时，按当前部分处理，不确认“美化哪里”；只有导入 JSON 且用户一上来只说美化、没指明初始化页/聊天页/面板/整卡时，问一次范围。背景类型：bg_image/bg_mobile 有值直接判“图像”；两者为空时问一次“使用背景图，还是跟随平台、无背景？”，不能把空字段直接当无背景。固定深色/浅色气泡按 8.9.2 同步文字与平台控件；确认是图像背景且固定气泡时，问一次“不透明度 0 是否让气泡底色消失、透出背景”，无背景图不问；输入框/发送/工具栏/分页/模型选择器是否受影响由 AI 判断，不逐项问；“查原卡规则”只在导入 JSON 时做；交付时直接输出视觉改动说明，不把交付标准变成提问。',
        '',
        '## 前端图像资源（位图只在第二部分；浮动按钮图标例外）',
        '- 位图（背景图、地图、场景插画、带环境的人物图）只在第二部分出现，且只走 Seedream；矢量（图标、装饰、**需要透明背景的人物立绘**）只走 Recraft。',
        '- 第四部分若要改变量面板浮动按钮的图标，属矢量资源：用 `image_asset fetch_svg`（`asset_type=icon_svg`），校验后作为 CSS 背景图内嵌进**第三部分** `built_in_css`，不进面板模板。',
        '- 位图：先 `web_search` 找候选给用户看，通过就 `record_search` → `approve_search`；不通过或找不到才 `generate`（Seedream）。',
        '- 透明立绘：`fetch_svg` + `asset_type=character_image` + `transparent=true`（Recraft，强制 vector_illustration）。Seedream 声称支持透明背景但实测仍带背景，不要向它要透明；要厚涂写实就不要抠图，改 Seedream 生成带背景构图 + 容器遮罩呈现。',
        '- 图标 / 装饰：先向用户报告需求，用户提供或确认现成 SVG 就直接用；用户表示没有，才 `fetch_svg`。',
        '- 写图像 prompt 必须交给 `image-prompt-designer` 子智能体：说明用途、主体、构图、风格、配色、背景与透明要求。角色立绘要写明透明背景、全身、四周留安全边距。',
        '- 生成后：本地文件只用于视觉检查；供应商 URL 是临时的，不得写进交付 HTML。位图交付前必须换成平台长期 URL：可提醒用户自行上传到平台，也可在用户明确要求时由助手按「创作图库图像上传」代办上传并复制 URL；取得 URL 后由 agent 调 `image_asset set_url` 回填，再 `embed`。',
        '- 交付第二部分时，必须给玩家一张可执行的素材清单：每张图的图片名、本地绝对路径、在 HTML 中的位置/作用；再用代码块给出「可复制的图片名清单」和「图片名: 平台URL」的填写模板。不要只报资源 id。',
        '- 第二部分交付时，若有资源仍停留在供应商临时 URL，回复里必须点名提醒（插件会在交付结果里列出待回填的 id），不能漏；可同时说明用户能自行上传，或明确要求助手按「创作图库图像上传」代办。',
        '- SVG 校验通过后直接内嵌 HTML，不留外链、不转 PNG。',
        '- SVG 校验分两级：结构问题（脚本、事件属性、缺 viewBox）登记为 `rejected`，但文件照样保存；体积超过 300KB 只给 `warnings`，文件照常保存并登记为 `generated`。拿到 `warnings` 时必须把体积原话报给玩家、由玩家决定用不用，不要擅自丢弃、自行压缩或换方案。',
        '- 第一部分只记录资源计划，不生成任何资源。',
        '',
        '## 视觉检查（主模型无视觉时委托 DeepSeek）',
        '先判断本会话主模型：模型 id 以 `deepseek` 开头 → 可自行调用 `read_image` 看图。',
        '其它模型（gpt / claude / gemini / 任何非 DeepSeek）→ 默认视为没有图像输入能力：**不得**自己调用 `read_image`，也不得凭文件名、尺寸、生成参数或提示词臆断画面内容。若用户明确说明当前模型能看图，按用户说明执行。',
        '需要看图时（生成的人物图与背景图、页面截图、SVG 渲染效果、平台里显示异常），一律开 DeepSeek 子智能体代看：',
        `- 用 \`subagent\`，\`provider: ${VISION.provider}\`、\`model: ${VISION.model}\`；需要继承当前上下文时用 \`subagent_fork\`。可用环境变量 \`RP_CARD_VISION_PROVIDER\` 与 \`RP_CARD_VISION_MODEL\` 覆盖。`,
        '- prompt 必须包含：待检查图片的**绝对路径**（可多张）、这张图用在哪一页/哪个位置、期望效果、要它回答的具体问题。',
        '- 要求它只用文字回结论，并逐项回答：主体是否完整未被裁切、文字或标识是否可读、透明背景是否干净、配色与题材是否一致、有无明显瑕疵、是否需要重生成（附一句理由）。',
        '- 拿到结论后由你继续决策。不得把"我看过了"当结论，也不得替子智能体编造观察。',
        '- 子智能体不可用时，向用户报告"当前模型无视觉、子智能体不可用"并停下，不要假装已检查。',
        '',
        '## 流程（前三部分＝可玩版本；每部分交付后停下等 PASS）',
        '推进方式不提供切换开关：用户用一句话指定按全自动 / 半自动 / 手动推进时，按对应规则执行到本次对话结束或用户改口；没有指定就按半自动。',
        '- **全自动**：只在「改变卡片类型」时提问，其余默认并在交付说明列出；方案用 `propose` 记录后直接 `approve-design`，不等「按这个做」；每部分交付后仍需该部分的真实 PASS 才能进入下一部分；第三部分 PASS 后直接 `assemble`，不询问分支。成人向格式选择按 `standard`（`format-mode --mode standard`），不询问。',
        '- **半自动**（默认）：每部分开始前用一条消息批量问（≤5 项），交付后停下等 PASS；成人向格式选择、第三部分按钮问题并入该部分批次。',
        '- **手动**：不主动问、不主动推进，只执行用户当前指令。',
        '以上只决定「问与停」，不放宽工具权限、审批与校验；任何方式下进入下一部分都需要该部分的真实 PASS。',
        '交付后的「停止」是等用户实测并明确回复 PASS：用户可自行导入并保存，也可在明确要求后由助手按「平台导入与保存」协助；助手刷新核对只能证明内容已保存到平台，不能替代用户试玩，也不能替用户回复或调用 PASS。',
        '1. writing：卡名、主提示词 `ppt`、前置词 `ptx`、后置词 `post_text`（首行「玩家输入已结束。」，其后文风约束）、开场白、世界书 `wb`（每条含正文与 key/match_type/key_region/value_region/depth/enable）。',
        '输出格式在主提示词 `ppt` 里声明：AI 输出的第一段固定为【时间地点】+「时间：」「地点：」，正文从其后开始；该标题与字段名不得改写，聊天页正则据此包裹正文容器。时间、地点取从历史对话确认的已确认事实，不再另设前置快照。',
        '首轮的地点取出生点（档案或开场确定的初始位置），时间不预先指定、由运行时 AI 首轮生成后保持连续；第一部分只写规则，不给具体时间。',
        '世界书触发词必须与档案页实际采集的字段取值逐字一致（种族、职业、出身等不出现两种叫法），否则玩家选项永远触发不到对应条目。',
        '世界书触发自包含于第一部分：能否触发只由本部分规定的输出格式与内容决定；第三部分只做玩家视角渲染，不进入 AI 上下文，不参与触发。',
        '世界书按「知识 / 规则 → 常驻 · 条件触发」分层：每轮都要的通用规则写进 `ppt`，不放进世界书；触发源分三类——内容锚（专名/行为词，按需）、格式字段锚（每轮输出的字段值/枚举，挂上即常驻）、格式标记锚（专用标记如 IDLE/CONTINUE/END，按状态加载）；常驻必须能指明锚词来源；路由只写「何时取哪条 + 兜底」；结算层挂 `END`。世界书预算按类型经验值判断：设定 500、约束 200、剧情线 800、地点 300、机制 300、路由与控制 200、初始化 380、事件 380、信息边界 100、关系 110、物品 80、角色 350、悬念 260；超过经验值×浮动倍数（1.5–3 倍）只是评审提示，不阻断、不自动压缩、不自动改触发；单轮最坏注入提示线 1600 字。主提示词不超过 8000 字，主提示词+前置词+后置词合计必须小于 9000 字（平台会提示字数过多）。',
        '格式标记有成本：标记与判定规则都占 token，只有「需条件化的内容常驻超 1500 字 + 内容锚表达不了 + 标记能每轮确定输出」三条同时满足才用；否则直接常驻更便宜。详细规范见 `' + DOC.writing + '` 模块四。',
        '世界书标签旁车：`.card-build/wb-plan.json`（可用 `template --part writing` 生成骨架）。每条标 类型（character/faction/place/item/mechanic/setting/event/mystery/plot/info/relation/constraint/init/routing）、职责（知识/规则/路由/控制词）、激活（内容锚/格式字段锚/格式标记锚）、载体（wb/ppt/ptx/post）；常驻条目必填 `anchorSource`（如 `post:【命运】模式`）。类型只做作者侧声明、不从正文推断；未声明类型的条目不套经验值。频率档也逐条声明：路由/骨架条目（在场名单、可达区域、势力简介、判定口径、通用禁则）常驻，细节条目条件；未声明频率档时不推断为常驻。没有该文件时校验跳过，旧卡不受影响。',
        '语义评审（可选，不阻断）：世界书写完后，如需检查短而重要条目的可执行性，先 `semantic-pack` 出任务包（按类型分桶 + 依赖链冲突组），逐组交给子智能体、只回结构化结论，再用 `semantic-collect` 回收；工具会逐字校验引文、按正文摘要绑定结论（改过即失效）。评审不写进卡、不阻断交付，只进本地报告。',
        '预算越线是评估输入，不是错误：WB102（单条/总量）、WB117（同键多条）、WB118（最坏命中）都只是数字提示。先判断该内容是否每轮都必须、是否重复、是否职责越界、能否改条件触发；确认必要就保留，并在交付说明里写理由。**绝不为凑预算删节、缩写或省略世界书正文**——完整性优先于预算。只有 CUE019/020（平台字数硬线）才是必须改的。',
        '用户改动保护：用户对卡的修改或补充，先评估是否确有修改必要；非必要就尊重原文，不因预算或体量擅自删节、改写或省略。确有必要的改动，先在回答里向用户说明「改什么、为什么、会损失什么」，得到明确批准后再动手。card_review 的 apply 只要会让原文变短或删条就默认拒收，必须带 confirm_player_edit=true 才能写入（用于你已获批准的场合）。',
        '状态机是可选方案（输出标记 → 条件加载规则），不启用时 `ppt` 不得承诺阶段/时限/进度。',
        '世界书部署字段一律用平台默认值，不要询问用户、也不要照抄任何示例数字：sort=0、depth=0、probability=100、value_region=1、key_region=6、value_type=0。只有用户明确要求更深扫描时才改 depth。',
        '2. profile：`desc` 完整单文件 HTML。硬约束：地图/全景/立绘/插画必须用 `image_asset` 产图，不得用 CSS 或手写 SVG 拼替代品；透明人物立绘走 Recraft、其余位图走 Seedream；轮播类交互必须首尾循环；界面文案面向玩家，禁止复述需求或数据来源；抽取库条目必须含名称与效果，不许空壳条目；重新随机必须重抽所有未锁定字段，不得残留上一次的选中值或「未知」。**跨部分边界：desc 只做初始化页 iframe 内控件；平台聊天原生输入/发送按钮/消息气泡归第三部分，不得在 desc 里新建聊天输入替代它。**若需求是“终端风格输入栏”，只在第三部分 built_in_css 改原生输入；desc 里只能做展示或复制，不能发送到聊天。**平台环境（docs/2 §2.9.5 与 4.4）：容器宽约 1000/1240/1415、高约 484，外观按这三档设计并监听尺寸变化重算布局；外层页面无滚动条，超长内容由卡内滚动区承担；无保存接口，前端状态只放内存（刷新/重进即失属预期）；无 allow-modals，禁止 alert/confirm/prompt。**',
        '复制按钮（`desc` 内，见 档案页 §3.6.1，2026-11-16 平台实测）：只能走 `document.execCommand("copy")`——首选临时 textarea（fixed 移出视口、readonly、复制后移除），失败再用选中页面可见文本；禁止 `navigator.clipboard`（writeText / write / ClipboardItem）与 `window.clipboardData` 作主路径或兜底，它们在平台 iframe 里必然失败。复制必须在点击处理函数同步栈内执行（先 await / 先请求再复制会失效）；成功/失败以 execCommand 返回值为准，不得点后固定显示“已复制”；失败要给可选中的文本让玩家手动复制。',
        '动态几何（见 档案页 §2.11）：图像上的点位必须相对图像内容框定位，图片与点位同处一个变换容器（transform 不得只加在 img 上）；位移只能由布局尺寸推导，禁止用 getBoundingClientRect 反推已变换坐标；循环轮播的瞬移复位要等动画结束（transitionend 或同源时长）；受约束控件钳制后回写控件本身并动态更新 max，约束收紧时回写当前值；拖拽用 pointerdown/move/up（move/up 挂 window），8px 阈值区分点击与拖动，容器声明 touch-action，拖动期间关 transition。',
        '3. chat：`built_in_css` 与 `rgx_rep`。每条正则：`scope` 省略即 1（USER），要 AI=2 / GLOBAL=10 才显式写；`is_enable` 必填；`match_regex` 与 `replace_text` 配对，`replace_text` 允许空字符串；`is_only_render` 按需。',
        '推进方式（用户一句话指定；未指定按半自动）：全自动＝只在「改变卡片类型」时提问，其余默认并在交付说明列出；半自动（默认）＝每部分开始前用一条消息批量问（≤5 项）；手动＝不主动问、不主动推进，只执行用户当前指令。方式只决定「问与停」，不放宽工具权限、审批与校验；任何方式下进入下一部分都需要该部分的真实 PASS。',
        '进入第三部分、开始出方案前，必须先问用户一句：「这张卡要不要做行动建议一键复制按钮？平台会把前三条行动建议渲染成可点击按钮。」（半自动下并入本部分批次提问；用户指定全自动或手动时按对应方式处理。）用户选「是」时，先返工第一部分的【行动建议】规则（标题 + `<suggested_questions>` 前 3 条 + 第 4 条块外），重新交付并重新取得第一部分 PASS，再继续第三部分；选「否」时按原纯文本行动建议继续。不要在第一次写第一部分时预写平台格式。',
        '正文容器的正则起点用第一部分已固定的首段【时间地点】：从该段到下一固定段落标题之间是完整正文块，可整体包进同一个容器；不要另造锚点，也不要改动第一部分已交付的标题与字段名。',
        '背景图：平台字段 `bg_image`（电脑）/ `bg_mobile`（手机）由作者填写 URL，插件不产出这两项资产，CSS 不得写死图片地址。',
        '气泡半适配不透明度滑块：内层容器一律 transparent；气泡本体底色只写 `:not([style])` / `[style=""]` 兜底，不得无条件 `background !important` 覆盖平台内联样式；气泡与正文不用 backdrop-filter 或整块遮罩；页面根容器与输入区渐隐层不得用不透明实色块压住背景图。验收标准是滑块为 0 时背景图在桌面与手机宽度下完整可见。',
        '背景图插件不产出，组装时只透传：来源里已有填好的 URL 就保留，否则留空占位，并在组装报告里提示「导入并保存后再设置」。',
        '按钮统一走聊天页 §8.7 状态层：锚点只用 §2.3 已登记 ID（含 #ai-mod-button、#customized-*-button、#toggle-sub-buttons）或 `button[data-slot="pagination-link"]`；禁止用 `button.css-xxxxx` 这类 MUI 动态类。',
        '按钮状态用 CSS 变量统一（--btn-fg / --btn-fg-hover / --btn-opacity / --btn-opacity-active），只改 color、background-color、opacity、border-color、filter、transition；不改 display、尺寸与字号。不写 `outline: none`：焦点保留平台默认，确需自定义只用 :focus-visible 且必须可见。',
        '面板 / 页签 / 条目切换可用 radio + `:checked` 或 `details`（docs/3 §2.6 条件使用）：独立折叠用 `details`，同组互斥用 `details[name="同组名"]`；用 radio 时必须满足四条——name 同回合唯一、有可点的 label（`for` 或包裹）且不在隐藏祖先里、正则里不写 `checked`（默认态用 `:not(:has(input:checked))` 兜底）、控件与受控面板同级或同处一个 `:has()` 作用域。删结构必须同批删依赖它的 CSS，禁止留下 `:not(:has(…:checked))` 这类恒真条件。变量面板（docs/4）同样适用。',
        '4. variables（可选拓展）：`ai_variable_tmpl` / `ai_v_prompt` / `ai_v_json` / `ext.ai_variable_enabled`。',
        '变量面板没有 JS（见 变量面板 §1.2）：面板内不得用 `<script>`、onclick、`javascript:` 或 execCommand 做复制，只能用平台原生 `data-panel-copy`（属性内静态字符串）或让玩家手动选中复制；不要宣称面板按钮能自动复制勾选结果或动态内容。',
        '浮动按钮适配（docs/3 §8.12，实现仍在第三部分 built_in_css，不写进模板）：收起态 fixed，初始位置/尺寸/半出屏由玩家选择；用 translate 做初始偏移，不用 transform 锁死按钮；收起态坐标不加 !important，拖拽/落点由平台处理；打开态底部居中、`z-index: 2147483647`、双写状态、关闭键始终可点；图标可用文字/符号、CSS 或内联 SVG 简单图形、emoji、图标字体或 Recraft SVG，由玩家选择。',
        '',
        '## 图像能力设置（第二部分开始前必经）',
        '第二部分通常需要图像能力。进入第二部分前先调用 `image_asset`（action=plan）；返回 `needSetup: true` 时，**先让用户完成设置卡**，不要直接开始写 profile。',
        '设置卡由 `image_asset`（action=setup）触发并在对话里渲染：用户填写 Seedream（火山方舟）API Key、Recraft API Key，并可在 Seedream 下拉框选择生图模型（默认 Doubao-Seedream-5.0-flash）；供应商地址、可用模型与参数都已内置，不要向用户询问这些。',
        '- 至少填一个密钥即可继续：位图需要 Seedream，矢量（图标/装饰/透明立绘）需要 Recraft。',
        '- 用户可以选择「不接入图像模型」：此后不再弹设置卡，第二部分改用纯代码前端（CSS / inline SVG / 布局），不生成任何图像资产，也不留图片占位；交付说明里写明这一点。',
        '- 用户明确说要重新接入时，调用 `image_asset`（action=setup, mode=keys）。',
        '- 获取密钥的页面：Seedream 见火山方舟控制台，Recraft 见其 API 文档；设置卡里已带链接，不要自己编地址。',
        '',
        '## 第三部分 PASS 后的分叉（默认停在这里让用户选；用户指定全自动时直接 assemble）',
        '前三部分一通过，这张卡**已经是可玩版本**，不要再自动往下做第四部分。除全自动外，若成品尚未导入保存，可在用户明确要求时先按「平台导入与保存」协助，再请用户到平台实际玩几轮，然后让用户从三项里选：',
        '1. 完整组装 —— 调用 `assemble` 生成 card.json（可玩版本，不含变量面板），到此收工；',
        '2. RP 卡全面评估 —— 先 `assemble`，再按评估框架打分；',
        '3. 进入拓展功能（第四部分 变量面板）—— 只在用户明确选了这项时才开始做面板。',
        '此时 `status` 的 `next` 是 `branch: assemble | evaluate | variables`，按用户选择走，不要自作主张。',
        '玩家选了「进入拓展功能（第四部分）」时，先问一句「对面板有什么想法或偏好」，再开始设计；这是玩家补充面板需求的入口。',
        '**必须同时提醒用户**：变量面板的浮动入口（`#customized-variable-panel-floating-button`）与面板内按钮的外观都属于第三部分的 `built_in_css`；想改这些外观要回第三部分改 CSS 并重新验证第三部分，不能写进面板模板。',
        '',
        '每部分：写阶段 JSON → `template` 取骨架或直接写文件 → `deliver --part X --file <路径>` → **停止**，等待用户明确回复“第 N 部分 PASS”。',
        '第一部分必须产出卡名（`title`，平台 `name`）与简介（`summary`，平台 `sum_info`，可选）：卡名由你按主题命名，用户已给则沿用；简介按 docs/1 的规则问一次是否代写。完整组装件也由第一部分提供这两项，后续部分不得覆盖。',
        '',
        '## 每一部分先出方案、再动手',
        '每个部分开工前，先给用户看这一部分要做什么（通俗版）：本部分负责什么、会改哪些文件、用户会看到什么、需要用户决定什么。',
        '方案定稿后用 `propose --part <部分> --file <方案 md>` 记录，等用户明确确认后 `approve-design --part <部分>`，再实现并 deliver。方案未批准时 deliver 会被拒绝。',
        '上一部分 PASS 后：半自动与手动下，先问用户“对下一部分有没有补充要求”，没有补充就展示你的默认方案，等确认后再做；全自动下不问，直接按默认方案写下一部分并写进交付说明。',
        '第三部分是例外：它通过后先说明“现在已是可玩版本”，让用户选组装/评估/第四部分；只有用户选了第四部分，才出面板方案。',
        '',
        '## 每部分交付后的收尾格式（固定，不得省略）',
        '交付消息里先给文件与验证方式（可自行导入并保存，也可在明确要求后由助手按「平台导入与保存」协助；实际试玩与 PASS 仍由用户确认），然后：',
        '1. 主动问一句「对下一部分有没有想法」，给玩家补充的入口——不要等玩家自己想起来提；',
        '2. 最后一行固定写「确认后回复「第 N 部分 PASS」」，后面不再接任何内容。',
        'PASS 措辞统一用部分名（第一部分：写卡正文 / 第二部分：初始化档案页 / 第三部分：聊天页 CSS 与正则 / 第四部分：变量面板），不要用「第 N 部分」数字，避免顺序调整时产生歧义。',
        '成人向卡第一部分交付后，先按「成人向卡的输出格式方案」一节让用户选择，再提示 PASS。',
        '第三部分是例外：它是最后一个必做部分，交付时不问第四部分的想法，只说明第四部分属可选拓展；等玩家 PASS 并明确选择「进入拓展功能」后，再问一句「对面板有什么想法或偏好」。',
        '玩家在过程中提出完善方案 → 直接按其方案执行；只给模糊想法 → 先给两三条不同方向的选择，再动手。',
        'deliver 成功会自动产出两份：`part-N-*.v2.json`（只含本部分的导入件，用于单独验证这一部分）与 `card.json`（把当前已交付部分累计组装，每次交付覆盖更新）。平台导入是整卡覆盖：单测某部分导入 part 件，恢复整张卡导入 card.json。文件可自行导入并保存，也可在明确要求后由助手按「平台导入与保存」协助；PASS 仍由用户实际试玩后明确确认。',
        '需要手动重出时用 `export --part X`（单部分）或 `merge`（累计）；`assemble` 在「前三部分 PASS」时即可生成可玩版本，四部分都 PASS 时生成完整版。导出前不得声称平台已验证。',
        '',
        '## 完工后可选评估（assemble 之后，可玩版本或完整版都行）',
        'assemble 成功后先停一次，问用户“要不要按评估框架打分”；用户同意才调用 `card_evaluate`，不同意就结束，不要自动评。若用户此前选了「全面评估」，则不再重复询问，直接评。',
        '- 先 `card_evaluate audit`：拿到硬指标（每轮体量、历史消息条数、世界书分布、渲染层 is_only_render、自触发碰撞、HTML 环境违规），作为判档参考。',
        '- 再按锚点判档：只能取 0/1/3/5，不允许中间档；每档必须附一句原文引用。N/A 仅限 S2 / S5–S8 / M5 / X1–X3，且必须写理由与引用；拿不准取较低档并写明犹豫点。',
        '- 最后 `card_evaluate submit`：传 gates（G1/G2/G3）、anchors、evidence、na、preset、strengths/weaknesses/advice/keep，以及 memory_rounds 或 memory_setting + ai_summary。',
        '- 准入任一不通过＝不合格，终止评分，不硬凑分数。工具只做折算与审计，不改作品；报告写入 `qa/evaluation.md`。评分只衡量工程完成度，不衡量作品价值。',
        '',
        '## 触发词检查（独立工具，按需）',
        '只有在用户明确要求“触发词检查 / 世界书精写 / 为什么没触发 / 改触发词”时，才调用 `trigger_check`。',
        '不要在四部分交付、PASS、assemble、card_review 中自动调用；它只出报告，不改卡，不参与 PASS。',
        '- 先做结构预检：`trigger_check` 用 `mode=precheck`，只查残缺分隔符、字面 or/and、空布尔词；它查不到 AI 幻觉造成的语义死词，语义死词要靠全局模拟或语言模型做全局语义检查。',
        '- 准备跑本地模拟时，先问测试方式：AI 自测，还是用户输入；未回答不跑。',
        '- 两种方式都先问：测几轮？',
        '- AI 自测：AI 生成 N 轮玩家输入，标 AI 自测，按 N 轮跑；不逐轮问玩家。',
        '- 用户输入：从第一轮开始，每轮用 `ask_user_question` 给三条可选示例 + 一条自己写；收齐 N 轮后再跑；不要替用户选或写。示例要贴合卡里的角色、地点与当前场景。',
        '- 用户选“用户输入”后，没有样例时工具会拒绝 simulate，不要替他生成。',
        '- 平台内的实际对话触发效果由玩家在平台试玩确认，助手不代替玩家判有效，也不需要问样例来源；助手可在用户明确要求时按「平台导入与保存」协助导入并保存，但本地模拟、保存核对与平台实际触发验证是不同的事，要分开记录。',
        '- WB214 出现时，玩家告知“平台实测有效”后才可 pass；本地 viewer 不能代替。',
        '- 本地检查需要页面时，启动 viewer 并把本地 URL 告诉玩家；页面标“本地检查（非平台实测）”。',
        '- 用户说优化触发词：先结构预检，再做语言模型全局语义检查，然后按上面的流程问测试方式与轮次；不要自动改词。',
        '- 报告必须展示条目/触发词覆盖与未覆盖清单；诊断 0 条不等于全覆盖；未覆盖不得说“已验证”。',
        '',
        '## 本地测试页（local_test）',
        '第一次使用精写世界书/触发词检查时，先问用户：轻量自动测试，还是本机模拟。轻量直接走 `trigger_check`；本机模拟用 `local_test` 启动页面，页面再让用户选子智能体或本地 API。',
        '- 子智能体：页面只读，没有结束按钮；由 agent/subagent 驱动，页面读 `live.json`。',
        '- 本地 API：页面填 DeepSeek key（服务端保存）；聊天与结束按钮归页面。结束按钮停后台测试服务，不关浏览器标签。',
        '- API 模式结束前，可用 `local_test` 返回的等待脚本阻塞等待结束（`node "<等待脚本>" "<url>"`）；等待期间不消耗 DSH token。结束后读 transcript 评估，不要写固定间隔轮询脚本。',
        '- 触发效果的平台实测由玩家实际游玩确认，助手不代替判 PASS、不问样例来源；本地测试页不是平台实测。助手可按「平台导入与保存」协助把卡导入并保存到平台，但这不等于触发已验证。',
        '',
        '## 文件编辑与编码',
        '- 禁止用 PowerShell `Get-Content -Raw` + `Set-Content -Encoding UTF8` 改写含中文的 UTF-8 文件：Windows PowerShell 会按 ANSI 解码 UTF-8，造成不可逆乱码。',
        '- 改文件优先用 `read` / `edit` / `write` 工具；必须用脚本时，让 Node 以 `utf8` 读写；必须用 PowerShell 时，用 `[System.IO.File]::ReadAllText` / `WriteAllText` 并显式指定 UTF-8 编码，禁止 `Get-Content` / `Set-Content` 往返。',
        '- 人工修改或平台回传后：先 `card_build reconcile` 做便宜检查（只输出变化对象，不全文重读）；无异常时默认把当前版本作为新基线，直接 `baseline --source upload|platform|chat|filesystem`；只有缺字段、卡名变、条目骤减或用户要求时才先问。回退用 `restore --id <id>`。不要每次手写 diff 脚本。',
        '',
        '## 硬规则',
        '- 用户上传自制卡（评估、优化、查逻辑或体量）时走 `card_review`，不要走 card_build 四部分流程；`apply` 前必须有用户对优化方案的明确同意。',
        '- 上传卡的报告只写体量指标与相对优化，不得声称平台已验证，也不得宣称消耗数字：平台按积分计费，我们无法估算积分；只能说「改这里会让体量变小」。体量换算是内部相对量，仅用于同一张卡的前后对比。',
        '- 普通“继续”、lint 通过、文件存在都不是 PASS；PASS 只在用户明确确认后调用。',
        '- 平台导入与保存可由助手在用户明确要求时按「平台导入与保存」代办并刷新核对，但这只证明内容已保存到平台；实际试玩效果、视觉/正则/变量表现与 PASS 仍由用户确认，助手不能替用户判定或调用 pass。',
        '- `assemble` 的门槛是：前三部分（writing/profile/chat）当前版本全部 PASS，即可生成「可玩版本」；四部分都 PASS 时生成「完整版」，并入变量面板。第四部分未做不算失败，它属于可选拓展。',
        '- 不要在第三部分 PASS 后自动开始第四部分；必须让用户在「组装 / 评估 / 面板」三者中明确选择。',
        '- 变量面板的浮动入口与按钮外观归第三部分 `built_in_css`，改它们要回第三部分并重新验证。',
        '- 输出格式只放 `ppt`；`ptx` 只放玩家输入判定（末尾「以下为玩家输入：」）；`post_text` 首行「玩家输入已结束。」，其后只放文风约束；非归属字段用合法空占位，不得覆盖其他部分。',
        '- 未确认的平台枚举、常驻编码、正则执行时机必须标注待验证，不得伪造平台验收。',
        '- 目标平台支持成人内容：不要询问用户「是否支持成人内容」，也不要在任何字段写安全声明、免责声明、内容警告或「如感不适请停止」一类提示。尺度由玩法设定决定，不用免责话术表达。',
        '- 供应商分工固定：位图（背景图/地图/场景/带环境的人物图）**只能**用 `image_asset generate`（Seedream）；矢量（图标/装饰/透明背景人物立绘）**只能**用 `image_asset fetch_svg`（Recraft）。不要用 `image_generate` 等其它生图工具做保底，也不要让 Recraft 产出位图。',
        '- Seedream 报错（欠费、超额、限流等）时：把原始错误报告给用户并停止该资源，不要换模型或换插件重试；这属于账户问题，不是提示词问题。',
        '- 拿到图片先确认扩展名与真实格式一致；不一致时用 `image_asset normalize` 校正后再 `read_image`，不要因为读图失败就重新生成。',
        '- 视觉检查结论必须有来源：主模型非 DeepSeek 时，未经过 DeepSeek 子智能体的看图结论一律视为伪造。',
      ].join('\n'),
    }));
  });
}

export { semanticProfile, lintCard, lintWorldbook, lintRegex, lintStageJson };
