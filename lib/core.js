import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { compileGoRegex, testGoRegex } from './re2.js';

export const FLOW_VERSION = '1.7.0';
export const PARTS = ['writing', 'profile', 'chat', 'variables'];
/** 前三个部分做完即为可玩版本；第四部分变量面板是可选拓展。 */
export const PLAYABLE_PARTS = ['writing', 'profile', 'chat'];
export const PART_NAMES = { writing: '第一部分：写卡正文', profile: '第二部分：初始化档案页', chat: '第三部分：聊天页 CSS 与正则', variables: '第四部分：变量面板' };
export const STATUSES = ['not_started','generating','awaiting_user_validation','pass','needs_revision','stale','failed'];

/* ============================================================
 * 平台格式档案
 * 平台导出件会换字段名，所以这里按「格式」登记，不写死单套键名。
 * 读入用别名表兼容历史格式，导出用指定格式输出。
 * ============================================================ */

export const FIELD_ALIASES = {
  // 平台每次导出都会**独立随机**抽一套同义键名（同一张卡 2 小时内导出 3 次，键集合都不同），不存在「旧版/新版」之分。
  // 下面每个字段的 alias 数组就是「同义词池」，越靠前越优先；新增同义词要同时写进 references/platform-fields.json 与测试。
  // 证据：11-05 / 11-09 / 11-10 历史导出件 + 2026-11-12 同卡三次导出（A/B/C）。
  title: ['title', 'name', 'card_name', 'nm', 'app_name', 'ttl'],
  ppt: ['ppt', 'pre_prompt', 'system_prompt', 'main_prompt', 'pre_pt', 'prpt', 'prompt_pre'],
  ptx: ['ptx', 'pre_text', 'pretxt', 'pre_tx', 'prefix_txt'],
  post_text: ['post_text', 'suffix_txt', 'posttxt', 'post_tx', 'potx'],
  // 2026-12-21 实测：平台“对话开场白”的正文是数组（sq / suggest_q / sug_q 等随机别名）；
  // opening_statement 等单值键是平台“选择一段开场白”按钮文案，不是正文。内部仍用 opening_statement 单值字符串承载作者写的一个开场白，导出时写入 sq 数组。
  opening_statement: ['sq', 'sugg_ques', 'sug_q', 'suggest_q', 'suggested_questions', 'opening_statement'],
  opening_selector_label: ['opening_statement', 'opening', 'greeting', 'greet_st', 'ost', 'open_st'],
  wb: ['wb', 'lore_bk', 'worldbook', 'world_bk', 'world_book', 'wbook'],
  desc: ['desc', 'description', 'intro', 'descr', 'dsc'],
  built_in_css: ['built_in_css', 'bicss', 'builtin_css', 'inner_css', 'builtCss', 'builtInCss'],
  rgx_rep: ['rgx_rep', 'regex_replaces', 'rrep', 'regex_rp', 're_replaces'],
  ai_variable_tmpl: ['ai_variable_tmpl', 'ai_v_template', 'ai_variable_template'],
  ai_v_prompt: ['ai_v_prompt', 'ai_variable_text', 'ai_variable_prompt'],
  ai_v_json: ['ai_v_json', 'ai_variable_json'],
};

/** 平台“选择一段开场白”按钮的默认文案（简体/繁体只是导出语言差异，都不是开场白正文）。 */
export const OPENING_SELECTOR_DEFAULT = '选择一段开场白';
export const OPENING_ARRAY_KEYS = ['sq', 'sugg_ques', 'sug_q', 'suggest_q', 'suggested_questions'];
export const OPENING_LABEL_KEYS = ['opening_statement', 'opening', 'greeting', 'greet_st', 'ost', 'open_st'];

export function isOpeningSelectorText(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  return !s || /^(?:选择|選擇)一段(?:开场白|開場白)$/.test(s);
}

/** 把数组或单值归一为开场白正文列表（保留原始正文，不把按钮文案当正文）。 */
export function normalizeOpeningItems(value) {
  if (Array.isArray(value)) return value.filter((x) => typeof x === 'string' && x.trim() !== '');
  if (typeof value === 'string' && value.trim() !== '') return [value];
  return [];
}

/**
 * 从平台导出件/内部结构读取开场白正文。
 * ① 优先读开场白选项数组（sq / sugg_ques / sug_q / suggest_q / suggested_questions）；
 * ② 兼容旧插件导出件：数组为空或不存在，但 open_st / greeting 等单值键是非占位正文时按旧内容读取；
 * ③ 平台原生“选择一段开场白 / 選擇一段开场白”按钮文案永远不算正文。
 */
export function readOpeningStatements(source) {
  const raw = source && typeof source === 'object' && !Array.isArray(source) ? source : {};
  if (Object.prototype.hasOwnProperty.call(raw, 'opening_statements')) {
    const items = normalizeOpeningItems(raw.opening_statements);
    if (items.length) return { found: true, items, sourceKey: 'opening_statements', legacy: false };
  }
  for (const key of OPENING_ARRAY_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const items = normalizeOpeningItems(raw[key]);
    if (items.length) return { found: true, items, sourceKey: key, legacy: false };
  }
  for (const key of OPENING_LABEL_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key) || typeof raw[key] !== 'string') continue;
    const value = raw[key];
    if (!isOpeningSelectorText(value)) return { found: true, items: [value], sourceKey: key, legacy: true };
  }
  return { found: false, items: [], sourceKey: null, legacy: false };
}

/** 内部卡片的开场白列表：优先用归一后的数组，其次由 authored opening_statement 转成单元素数组。 */
export function openingItemsOf(card) {
  if (card && Array.isArray(card.opening_statements)) {
    const items = normalizeOpeningItems(card.opening_statements);
    if (items.length) return items;
  }
  return normalizeOpeningItems(card && card.opening_statement);
}

/**
 * 平台随机键名组合里的设置/别名键 → v2 平台键。
 * 这些不是卡内容字段，不进 FIELD_ALIASES；只用于读入识别与 v2 导出保留。
 * 登记＝理解键名含义，不等于映射到 v2 键；自动总结相关键只登记、不导出。
 * tg / type / cat / tmp_val / ctny / v_mode 的含义待确认，先只登记为已知键，不做猜测映射。
 */
export const PLATFORM_KEY_ALIASES = {
  pchats: 'ps_chats',
  tg: 'labels',
  scmd: 'shortcut_commands',
  bgmusic: 'msc',
  is_anon: 'ianon',
  visible_platform: 'plat_vis',
  summary: 'sum_info',
  cg_bk: 'cgb',
  language: 'lc',
  sug_q_aa: 'suggest_q_after',
  bw: 'ban_wd',
  def_sent_cnt: 'def_msg_cnt',
  cover_img: 'cvr',
  ai_v_prompt: 'ai_variable_prompt',
  // 2026-11-11 随机键名组合的设置键（只补已确认的）
  anonymous: 'ianon',
  cov_tn: 'cover_tiny',
  banned_words: 'ban_wd',
  bg_music: 'msc',
  sc_cmds: 'shortcut_commands',
  sqaa: 'suggest_q_after',
  cvr_url: 'cvr',
  avail_not_pub: 'avail_np',
  cate: 'category',
  dcm: 'no_css_mod',
  modp: 'mod_pm',
  bg_mobile: 'mobile_bg',
  ext: 'extend',
  // 2026-11-12 同卡三次随机导出（A/B/C）补录的设置同义键
  locale: 'lc',
  anon: 'ianon',
  mod_perm: 'mod_pm',
  cg_book: 'cgb',
  cvr_tiny: 'cover_tiny',
  disable_cssmod: 'no_css_mod',
  disable_css_mod: 'no_css_mod',
  dsmc: 'def_msg_cnt',
  default_sent_message_count: 'def_msg_cnt',
  bgm: 'msc',
  pst_chats: 'ps_chats',
  is_available_not_public: 'avail_np',
  preset_type: 'preset_tp',
  // 简介的同义键（内容字段）：导出到 v2 时归一到 sum_info
  abstract: 'sum_info',
  abs_txt: 'sum_info',
  smry: 'sum_info',
  // 2026-11-12 填满内容后的导出（D）补录
  lng: 'lc',
  mperm: 'mod_pm',
  music: 'msc',
  sq_after: 'suggest_q_after',
  preset_chats: 'ps_chats',
  // 2026-11-12 关闭自动总结后的导出（G）补录
  shortcut_cmd: 'shortcut_commands',
  vis_pf: 'plat_vis',
  cover: 'cvr',
  cat: 'category',
  // 2026-11-24 平台导出补录（能工智人.json 21:06 / 11-24 15:57 / 09:53 / 20:34）
  is_anonymous: 'ianon',
  cover_sm: 'cover_tiny',
  short_cmds: 'shortcut_commands',
  ptype: 'preset_tp',
  cov: 'cvr',
  ctg: 'category',
  banned_wd: 'ban_wd',
};

/** 平台随机键名组合里的设置键全集：登记为已知键，避免 audit 把它们当“未知字段”；登记不等于映射。 */
export const LEGACY_PLATFORM_SETTING_KEYS = [
  'pchats', 'type', 'tg', 'scmd', 'bgmusic', 'is_anon', 'visible_platform', 'summary',
  'tmp_val', 'cg_bk', 'ctny', 'language', 'sug_q_aa', 'bw', 'def_sent_cnt', 'v_mode',
  'cover_img', 'cat',
  // 2026-11-10 随机键名组合里语义待确认的键：先登记为已知键，不猜映射
  'ps_type', 'vp_mode', 'ui_flag', 'image_bk', 'abs_txt', 'tags',
  // 2026-11-12 复核后补登记（只理解含义，不映射到 v2 键；自动总结一律不参与导出）
  'smry', 'tag_list', 'suggested_questions_after_answer',
  'lang', 'block_wd', 'default_msg_count', 'cover', 'categ', 'is_avail_np',
  'dis_css_mod', 'bgmob', 'ai_s_config',
  // 2026-11-12 同卡三次随机导出新增的键：登记为已知，语义未确认的单列（不猜映射）
  'card_type', 'ext_cfg', 'ai_summary_config', 'preset_ch', 'tp', 'chk_tag', 'lbls', 'bg_m',
  'kind', 'ianp',
];

/**
 * 平台格式：只维护「一种」已实测可导入的导出格式。
 * 平台换字段名属于平台侧变化，我们不做自动适配，只把这一份定义更新一次。
 */
export const PLATFORM_FORMATS = {
  v2: {
    id: 'v2',
    label: 'fengyue.ai 导出结构（name / pre_prompt / lore_bk / extend）',
    // 2026-11-05 实测：顶层 40 键 + 世界书 12 字段条目，导入已通过。
    status: 'platform-verified-import',
    validatedAt: '2026-11-05',
    keys: { title: 'name', ppt: 'pre_prompt', ptx: 'ptx', post_text: 'post_text', opening_statement: 'sq', wb: 'lore_bk', desc: 'desc', built_in_css: 'built_in_css', rgx_rep: 'rgx_rep', ai_variable_tmpl: 'ai_variable_tmpl', ai_v_prompt: 'ai_variable_prompt', ai_v_json: 'ai_v_json', panel: 'extend.ai_variable_enabled' },
  },
};

/** v2 导出件的完整键集合（平台真实导出件实测，导入通过）。 */
export const V2_KEY_ORDER = [
  'desc','sys_opt','avail_np','lc','summary_config','name','cvr','ref_id2','preset_tp','plat_vis',
  'bg_img','ext_cfg','mobile_bg','suggest_q_after','ianon','cover_tiny','mod_pm','msc','no_css_mod',
  'shortcut_commands','ptx','sq','ai_variable_tmpl','opening_statement','cgb','lore_bk','def_msg_cnt',
  'ai_v_json','ps_chats','knd','built_in_css','pre_prompt','category','post_text','extend','rgx_rep',
  'sum_info','ai_variable_prompt','labels','ban_wd',
];

/** v2 导出件的固定配置骨架（来自平台真实导出件，不随内容变化）。 */
const V2_DEFAULTS = {
  sys_opt: false, avail_np: true, lc: 'zh-Hans',
  summary_config: { big_prompt: '', model_config: { name: '', provider: '' }, small_prompt: '', enable_status: 2 },
  cvr: null, ref_id2: 1, preset_tp: 1, plat_vis: 0, bg_img: '',
  ext_cfg: { enabled: true }, mobile_bg: '', suggest_q_after: { enabled: true },
  ianon: false, cover_tiny: '', mod_pm: 4, msc: { tracks: [], autoplay: true },
  no_css_mod: false, shortcut_commands: [], sq: [], cgb: [], def_msg_cnt: 6,
  ps_chats: [], knd: 1, category: 0, sum_info: '', labels: [], ban_wd: [],
};

/** 按字段别名从任意已知格式里取值。 */
export function pickField(source, canonical) {
  if (!source || typeof source !== 'object') return undefined;
  for (const key of FIELD_ALIASES[canonical] || [canonical]) {
    if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined) return source[key];
  }
  return undefined;
}

/** 面板开关：ext.ai_variable_enabled 与 extend.ai_variable_enabled 都认。 */
export function pickPanelFlag(source) {
  const ext = (source && source.ext) || {};
  const extend = (source && source.extend) || {};
  if (typeof extend.ai_variable_enabled === 'boolean') return extend.ai_variable_enabled;
  if (typeof ext.ai_variable_enabled === 'boolean') return ext.ai_variable_enabled;
  return undefined;
}

/**
 * 聊天页已登记的平台容器 ID（聊天页 §2.1–2.3 能力清单）。
 * 清单外 ID 不阻断交付，但会提示：先登记再使用，不能凭命名族推断。
 */
export const CHAT_CONTAINER_IDS = [
  // 2.1 平台原生固定层
  'customized-question', 'customized-question-avatar',
  'customized-question-content-container', 'customized-question-content',
  'customized-question-content-thinking-line', 'customized-question-content-markdown',
  'customized-question-content-created-time',
  'customized-answer', 'customized-answer-container', 'customized-answer-content-container',
  'customized-answer-avatar', 'customized-answer-avatar-loading-anim-container',
  'customized-answer-content', 'customized-answer-content-thinking-line',
  'customized-answer-content-thinking-block-container',
  'customized-answer-content-loading-anim-container',
  'customized-answer-content-markdown', 'customized-answer-content-images',
  'customized-answer-content-created-time', 'customized-answer-content-model',
  'customized-answer-content-model-name', 'customized-answer-content-model-refresh-card',
  'customized-answer-content-model-input-points',
  'customized-answer-content-model-output-points',
  'customized-answer-content-model-half-price',
  // 2.2 输入层
  'ai-input-content', 'ai-input-content-attachments', 'ai-chat-input',
  'ai-input-controls', 'ai-input-control-expand-icon',
  'ai-input-control-input-length', 'ai-input-control-voice',
  'ai-input-control-separator', 'ai-input-control-send-tooltip',
  'ai-send-button', 'ai-send-button-icon', 'ai-stop-button', 'ai-stop-button-icon',
  // 2.3 页面工具层
  'header-setting-button', 'header-setting-music',
  'customized-model-selector', 'ai-model-selector',
  'customized-opening-statement-selector',
  'customized-ai-input-container', 'customized-pagination-container', 'customized-pagination',
  'ai-mod-button2',
  'customized-shortcut-command-button',
  'chat-input-more-menu',
  'customized-variable-panel', 'customized-variable-panel-floating-button',
  'customized-variable-panel-floating-panel',
  'customized-variable-panel-floating-panel-header',
  'customized-variable-panel-floating-panel-header-title',
  'customized-variable-panel-floating-panel-header-time',
  'customized-variable-panel-floating-panel-header-json',
  'customized-variable-panel-floating-panel-header-actions',
  'customized-variable-panel-floating-panel-header-actions-refresh',
  'customized-variable-panel-floating-panel-header-actions-close',
  'customized-variable-panel-floating-panel-content',
  'customized-variable-panel-floating-panel-content-json',
  'customized-variable-panel-floating-panel-content-template',
  'customized-message-question-actions', 'customized-message-answer-actions',
  'customized-copy-button', 'customized-reload-button', 'customized-edit-button',
  'customized-resend-button', 'customized-delete-button',
  'customized-create-image-button', 'customized-create-audio-button',
  'customized-immersive-image-button', 'customized-immersive-voice-button',
  'customized-auto-summary-button',
  'customized-branch-and-share-button', 'customized-prompt-log-button',
  'customized-truncate-refund-button',
  'ai-mod-button', 'customized-ai-summary-button', 'customized-prompt-debug-button',
  'customized-flow-button', 'customized-comment-button',
  'customized-scroll-to-bottom-button', 'customized-more-button', 'toggle-sub-buttons',
];

/**
 * 聊天页背景图字段：bg_image（电脑）/ bg_mobile（手机）。
 * 插件不产出这两项资产；只有用户提供了已填 URL 的平台导出件才原样带出，不改成空值。
 */
export const BACKGROUND_FIELDS = {
  bg_img: ['bg_img', 'bg_image', 'back_img', 'bgimg', 'bgi'],
  mobile_bg: ['mobile_bg', 'bg_mobile', 'bg_mb', 'bgmob', 'bg_m'],
};

/** 从任意一份来源（阶段 JSON / 平台导出件）取出已填的背景图 URL。 */
export function pickBackground(source) {
  const out = {};
  if (!source || typeof source !== 'object') return out;
  for (const [canonical, aliases] of Object.entries(BACKGROUND_FIELDS)) {
    for (const key of aliases) {
      const v = source[key];
      if (typeof v === 'string' && v.trim()) { out[canonical] = v.trim(); break; }
    }
  }
  return out;
}

/** 世界书条目按平台真实形状归一：只保留平台认识的 12 个字段。 */
export const LORE_ENTRY_KEYS = [
  'group', 'match_type', 'key', 'key_region', 'value_type', 'value',
  'value_configs', 'value_region', 'sort', 'depth', 'probability', 'enable',
];

export function normalizeLoreEntry(entry, index = 0) {
  const e = entry && typeof entry === 'object' ? entry : {};
  const asString = (v, d = '') => (typeof v === 'string' ? v : v == null ? d : String(v));
  const asNumber = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  return {
    group: asString(e.group),
    match_type: asNumber(e.match_type, 2),
    key: asString(e.key),
    key_region: asNumber(e.key_region, 6),
    value_type: asNumber(e.value_type, 0),
    value: asString(e.value),
    value_configs: Array.isArray(e.value_configs) ? e.value_configs : [],
    value_region: asNumber(e.value_region, 1),
    // 部署字段一律平台默认值：sort=0、depth=0、probability=100
    sort: asNumber(e.sort, 0),
    depth: asNumber(e.depth, 0),
    probability: asNumber(e.probability, 100),
    enable: typeof e.enable === 'boolean' ? e.enable : true,
  };
}

/**
 * 把内部规范结构转成平台导出格式。
 * 只支持已实测的那一种（v2）；不做多格式并存的自动适配。
 */
export function toPlatform(card, format = 'v2') {
  const spec = PLATFORM_FORMATS[format];
  if (!spec) throw new Error(`不支持的导出格式：${format}（当前只支持 ${Object.keys(PLATFORM_FORMATS).join(' / ')}）`);
  const wb = (Array.isArray(card.wb) ? card.wb : []).map((e, i) => normalizeLoreEntry(e, i));
  const out = {};

  Object.assign(out, JSON.parse(JSON.stringify(V2_DEFAULTS)));
  out.desc = card.desc || '';
  out.name = card.title || '';
  // 简介：平台字段 sum_info，可选；空字符串表示未填写，不影响导入。
  out.sum_info = typeof card.summary === 'string' ? card.summary : '';
  out.ptx = card.ptx || '';
  out.ai_variable_tmpl = card.ai_variable_tmpl || '';
  // 2026-12-21 实测：平台开场白正文保存在 sq 数组；opening_statement 只是“选择一段开场白”按钮文案。
  out.sq = openingItemsOf(card).slice();
  out.opening_statement = OPENING_SELECTOR_DEFAULT;
  out.lore_bk = wb;
  out.ai_v_json = card.ai_v_json || '';
  out.built_in_css = card.built_in_css || '';
  out.pre_prompt = card.ppt || '';
  out.post_text = card.post_text || '';
  // 变量面板关闭时，extend 必须为 false 且三件套为空
  out.extend = { ai_variable_enabled: Boolean(card.ext && card.ext.ai_variable_enabled) };
  out.rgx_rep = normalizeRegexRules(card.rgx_rep);
  out.ai_variable_prompt = card.ai_v_prompt || '';
  // 背景图不产出：只有来源里已经有填好的 URL 才原样带出，否则保留空占位。
  const bg = pickBackground(card);
  if (bg.bg_img) out.bg_img = bg.bg_img;
  if (bg.mobile_bg) out.mobile_bg = bg.mobile_bg;
  return out;
}

export function sha256(value) { return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex'); }
function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* 忽略 */ }
}

export function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, 'utf8');
  // Windows 上 rename 偶发 EPERM/EBUSY（杀软或并发读写），重试几次再放弃。
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      const retryable = ['EPERM', 'EBUSY', 'EACCES'].includes(e && e.code);
      if (!retryable || attempt >= 5) {
        try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
        throw e;
      }
      sleepSync(20 * (attempt + 1));
    }
  }
}
export function statePath(out) { return path.join(out, '.card-build', 'state.json'); }
export function readState(out) {
  const f = statePath(out);
  if (!fs.existsSync(f)) return null;
  // 容忍外部编辑器写入的 UTF-8 BOM，否则 JSON.parse 会直接抛错。
  const raw = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}
export function writeState(out, state) { atomicWrite(statePath(out), JSON.stringify(state, null, 2)); }
export function newState(input) {
  return { flowVersion: FLOW_VERSION, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), workId: sha256(`${Date.now()}-${Math.random()}`).slice(0, 12), brief: input.brief || '', type: input.type || 'auto', platform: input.platform || 'unknown', currentPart: 'writing', paused: false, adultContent: false, flowOrder: [...PARTS], formatChoice: 'pending', parts: Object.fromEntries(PARTS.map(p => [p, { status:'not_started', version:0, files:[], digest:null, validation:null, feedback:[], generatedAt:null }])), dependencies: { profile:['writing'], chat:['writing','profile'], variables:['writing','chat'] }, issues: [], final: null, design: { phase: 'idle', parts: {} } };
}

/** 设计方案状态：pending → approved（或 skipped 表示按默认方案直接做）。 */
export const DESIGN_PHASE = { IDLE: 'idle', BRAINSTORMING: 'brainstorming', AWAITING: 'awaiting_approval', APPROVED: 'approved' };
export function ensureState(out, input, resume = false) {
  const existing = readState(out);
  if (existing && !resume) throw new Error(`作品目录已有状态，请使用 --resume：${out}`);
  const state = existing || newState(input);
  state.updatedAt = new Date().toISOString();
  writeState(out, state); return state;
}
/** 记录交付这一部分时，各上游部分的内容摘要；确认与组装前据此判断它是否还基于当前上游。 */
export function upstreamDigestsOf(state, part) {
  const deps = (state && state.dependencies && state.dependencies[part]) || [];
  return Object.fromEntries(deps.map((d) => [d, state.parts?.[d]?.digest ?? null]));
}
/** 返回交付后发生过变化的上游部分；升级前的旧状态没有交付快照时返回空数组，不影响进行中的项目。 */
export function changedDependencies(state, part) {
  const p = state?.parts?.[part];
  if (!p || !p.upstreamDigests || typeof p.upstreamDigests !== 'object') return [];
  const deps = (state.dependencies && state.dependencies[part]) || [];
  return deps.filter((d) => state.parts?.[d]?.status !== 'pass' || p.upstreamDigests[d] !== state.parts?.[d]?.digest);
}
export function markAwaiting(out, state, part, files) {
  const entries = files.map(f => ({ path:f, digest:sha256(fs.readFileSync(path.join(out,f),'utf8')) }));
  const p = state.parts[part]; p.status='awaiting_user_validation'; p.version=(p.version||0)+1; p.files=entries; p.digest=sha256(entries.map(x=>x.path+':'+x.digest).join('|')); p.generatedAt=new Date().toISOString(); p.validation=null;
  p.upstreamDigests = upstreamDigestsOf(state, part);
  // 重新交付较早部分时，所有已有产物的后续部分都必须失效，不能只处理已 PASS 的；
  // 否则“待验证”的下游仍可直接 PASS，出现基于旧上游通过的状态。
  invalidateDependents(state, part);
  state.currentPart=part; state.updatedAt=new Date().toISOString(); writeState(out,state);
}
export function invalidateDependents(state, part) {
  for (const [p, deps] of Object.entries(state.dependencies || {})) {
    if (!deps.includes(part)) continue;
    const target = state.parts?.[p];
    if (!target || target.status === 'not_started' || target.status === 'stale') continue;
    target.status = 'stale';
    target.validation = null;
  }
}
export function flowOrder(state) {
  return Array.isArray(state?.flowOrder) && state.flowOrder.length === PARTS.length
    ? state.flowOrder.filter(p => PARTS.includes(p))
    : [...PARTS];
}
export function passPart(out, part, feedback='') {
  const state=readState(out); if (!state) throw new Error('找不到作品状态');
  if (!PARTS.includes(part)) throw new Error(`未知部分：${part}`);
  if (part === 'writing' && state.adultContent && state.formatChoice === 'pending') {
    throw new Error('成人向卡第一部分交付后，需先选择是否启用「输出格式美化方案」（format-mode --mode standard|semantic），再确认 PASS。');
  }
  const p=state.parts[part];
  if (p.status !== 'awaiting_user_validation') throw new Error(`当前部分不能 PASS：${PART_NAMES[part]} 当前状态为 ${p.status}（需先 deliver 生成待验证产物）`);
  if (!Array.isArray(p.files) || p.files.length === 0) throw new Error(`当前部分不能 PASS：${PART_NAMES[part]} 没有绑定任何已交付文件`);
  if (!p.digest) throw new Error(`当前部分不能 PASS：${PART_NAMES[part]} 缺少交付摘要`);
  for (const f of p.files) { const abs=path.join(out,f.path); if (!fs.existsSync(abs) || sha256(fs.readFileSync(abs,'utf8'))!==f.digest) { p.status='needs_revision'; invalidateDependents(state,part); writeState(out,state); throw new Error('检测到文件被手工修改，原 PASS 无效，请重新交付验证。'); } }
  const drifted = changedDependencies(state, part);
  if (drifted.length) {
    p.status = 'stale'; p.validation = null; state.updatedAt = new Date().toISOString(); writeState(out, state);
    throw new Error(`当前部分不能 PASS：${PART_NAMES[part]}基于旧版上游（${drifted.map((d) => PART_NAMES[d] || d).join('、')}）。原因：交付后上游内容已变化，旧产物的确认不再有效。两条路：① 重新 deliver 这一部分，再验证并回复 PASS；② 若上游改动是误操作，把上游恢复到交付时的版本并重新交付确认。`);
  }
  p.status='pass'; p.validation={ confirmedAt:new Date().toISOString(), source:'explicit-user-confirmation', feedback };
  const order=flowOrder(state);
  const next=order[order.indexOf(part)+1];
  // 成人向首部分已 PASS 但尚未选择格式方案时，停在首部分，等 format-mode 决定后续顺序。
  state.currentPart=(part==='writing' && state.adultContent && state.formatChoice==='pending') ? 'writing' : (next || part);
  state.updatedAt=new Date().toISOString(); writeState(out,state); return state;
}
export function failPart(out, part, feedback) { const state=readState(out); const p=state.parts[part]; p.status='needs_revision'; p.validation=null; p.feedback.push({ at:new Date().toISOString(), feedback }); invalidateDependents(state,part); state.updatedAt=new Date().toISOString(); writeState(out,state); return state; }
export function detectChanged(out) { const state=readState(out); if (!state) return []; const changed=[]; for (const [part,p] of Object.entries(state.parts)) for (const f of p.files) { const abs=path.join(out,f.path); if (!fs.existsSync(abs) || sha256(fs.readFileSync(abs,'utf8'))!==f.digest) { if (p.status==='pass') { p.status='needs_revision'; invalidateDependents(state,part); changed.push(part); } } } if (changed.length) writeState(out,state); return changed; }

export function matchWorldbook(entry, userText, lastAi='') {
  if (!entry.enable) return false; const text=`${userText}\n${lastAi}`; const key=entry.key || '';
  if (!key) return false;
  if (key.startsWith('_or_') || key.startsWith('_and_')) { const mode=key.startsWith('_or_')?'or':'and'; const tokens=key.slice(mode==='or'?4:5).split('@wb@').filter(x=>x!==''); if (!tokens.length) return false; return mode==='or' ? tokens.some(t=>text.includes(t)) : tokens.every(t=>text.includes(t)); }
  try { return testGoRegex(key, text).matched; } catch { return false; }
}
export function lintWorldbook(entries) { const diagnostics=[]; const CODE=/[A-Z]{2,}-\d{2,}/g; const codes=(t)=>[...String(t||'').matchAll(CODE)].map((m)=>m[0]); for (let i=0;i<entries.length;i++) { const e=entries[i]; if (!e.group) diagnostics.push({id:'WB001',severity:'warning',message:'世界书条目缺少 group',index:i}); if (![1,2,3].includes(e.match_type)) diagnostics.push({id:'WB002',severity:'error',message:'match_type 必须为 1/2/3',index:i}); if (![2,4,6].includes(e.key_region)) diagnostics.push({id:'WB003',severity:'error',message:'key_region 必须为 USER=2、AI=4 或组队(6)',index:i}); if (![1,2,3,4,5,6,7].includes(e.value_region)) diagnostics.push({id:'WB004',severity:'error',message:'value_region 不得为 0',index:i}); if (!e.key) diagnostics.push({id:'WB005',severity:'warning',message:'没有 key 永不匹配',index:i}); if (e.match_type===2&&!e.key.startsWith('_or_')) diagnostics.push({id:'WB006',severity:'error',message:'OR 条目 key 必须带 _or_ 前缀',index:i}); if (e.match_type===1&&!e.key.startsWith('_and_')) diagnostics.push({id:'WB007',severity:'error',message:'AND 条目 key 必须带 _and_ 前缀',index:i}); if (e.match_type===3&&/^(?:_or_|_and_)/.test(e.key)) diagnostics.push({id:'WB008',severity:'error',message:'REGEX 条目不得使用布尔前缀',index:i}); if (e.key_region===0) diagnostics.push({id:'WB009',severity:'error',message:'key_region=0 不匹配任何方向',index:i}); if (/^_(?:or|and)_/.test(e.key) && /(^|\s)or(\s|$)/i.test(String(e.key).replace(/^_(?:or|and)_/,''))) diagnostics.push({id:'WB111',severity:'error',message:'key 混用了「 or 」与 @wb@ 分隔符：整串会被当成一个词，条目几乎永不触发',index:i}); const kc=codes(e.key), vc=codes(e.value); if (kc.length && vc.length) { const pre=new Set(kc.map((c)=>c.split('-')[0])); const miss=kc.filter((c)=>!vc.includes(c)); const rel=vc.filter((c)=>pre.has(c.split('-')[0])); if (miss.length && rel.length) diagnostics.push({id:'WB112',severity:'warning',message:`key 里的编号 ${miss.join('、')} 与正文里的 ${rel.join('、')} 不一致：多半是复制错误`,index:i}); } }
 diagnostics.push(...lintWorldbookExtras(entries));
 diagnostics.push(...lintInjectionSurface(entries));
 return diagnostics; }

/**
 * 注入面检查：同键多条（WB117）与最坏单轮注入（WB118）。
 * 平台按 key 命中即整条注入，同一 token 被多条 OR 条目共用时会整组进上下文。
 */
function lintInjectionSurface(entries) {
  const d = [];
  const list = Array.isArray(entries) ? entries : [];
  const groups = wbKeyGroups(list);
  const shared = [...groups.entries()]
    .filter(([, ids]) => ids.filter((i) => Number(list[i] && list[i].match_type) === 2).length >= 3)
    .sort((a, b) => b[1].length - a[1].length);
  for (const [token, ids] of shared.slice(0, 8)) {
    const orIds = ids.filter((i) => Number(list[i] && list[i].match_type) === 2);
    const chars = orIds.reduce((sum, i) => sum + String((list[i] && list[i].value) || '').length, 0);
    d.push({
      id: 'WB117',
      severity: 'info',
      message: `触发词「${token}」被 ${orIds.length} 条共用（第 ${orIds.slice(0, 8).map((i) => i + 1).join('、')}${orIds.length > 8 ? ' …' : ''} 条）：一次命中会整组注入约 ${chars} 字。许可（不阻断）：评估必要性：确认需要同时加载就保留并说明理由，多条其实该合并就合并；不要为凑预算删节正文`,
      index: orIds[0],
    });
  }
  const worst = worstCaseInjection(list);
  if (worst.chars > WB_PEAK_LINE) {
    d.push({
      id: 'WB118',
      severity: 'info',
      message: `最坏单轮注入约 ${worst.chars} 字（锚词「${worst.token}」命中 ${worst.count} 条），超过峰值线 ${WB_PEAK_LINE}：许可（不阻断），这是最坏情况推算，不是平台实测。先评估必要性（该场景是否真会同时触发、内容是否每轮都需要）；确认必要就保留并说明，不要为凑预算删节`,
    });
  }
  return d;
}

function lintWorldbookExtras(entries) {
  const d = [];
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i] || {};
    const key = String(e.key || '');
    const matchType = Number(e.match_type);

    if (matchType === 3 && key) {
      const compiled = compileGoRegex(key);
      if (!compiled.ok) {
        const platform = compiled.kind === 'platform-unsupported';
        d.push({
          id: platform ? 'WB214' : 'WB215',
          severity: 'warning',
          message: platform
            ? `REGEX 含平台实测不支持的写法（${compiled.error}）。平台可能不命中；改写成 _or_ 关键词或删掉该条；玩家平台实测有效并告知后才可 Pass。`
            : `REGEX 本地兼容层无法验证（${compiled.error}）。平台可能支持，请用户在平台实际确认/实测；本地检查不等于平台结论。`,
          index: i,
          ...(platform ? { platformTestRequired: true } : {}),
        });
      }
    }

    if (matchType === 1 || matchType === 2) {
      const prefix = matchType === 2 ? '_or_' : '_and_';
      if (/@wb(?!@)/.test(key)) {
        d.push({
          id: 'WB218',
          severity: 'error',
          message: 'key 里有残缺分隔符（@wb 后缺 @）：平台会把整串当成一个词，条目几乎永不触发。用数组 join(\'@wb@\') 重写。',
          index: i,
        });
      }
      if (
        !key.startsWith('_or_') &&
        !key.startsWith('_and_') &&
        /\s+(?:or|and)\s+/i.test(key)
      ) {
        d.push({
          id: 'WB218',
          severity: 'error',
          message: 'key 用了字面「 or / and 」分隔，但平台只认 _or_ / _and_ 前缀 + @wb@；整串会被当成一个词。',
          index: i,
        });
      }
      if (key.startsWith(prefix)) {
        const tokens = key.slice(prefix.length).split('@wb@').filter((x) => x !== '');
        if (!tokens.length) {
          d.push({
            id: 'WB217',
            severity: 'error',
            message: `${prefix} 后没有有效词：条目永不触发；补词或删条。`,
            index: i,
          });
        }
      }
    }

    if (e.depth !== undefined && e.depth !== null) {
      const depth = Number(e.depth);
      if (!Number.isInteger(depth) || depth < 0 || depth > 20) {
        d.push({ id: 'WB216', severity: 'warning', message: `depth=${e.depth} 不在 0–20；平台语义未完全确认，规范只写 0–20。`, index: i });
      }
    }
    if (e.probability !== undefined && e.probability !== null) {
      const probability = Number(e.probability);
      if (!Number.isFinite(probability) || probability < 0 || probability > 100) {
        d.push({ id: 'WB216', severity: 'warning', message: `probability=${e.probability} 不在 0–100；平台语义未完全确认，规范只写 0–100。`, index: i });
      }
    }
    if (e.sort !== undefined && e.sort !== null && !Number.isFinite(Number(e.sort))) {
      d.push({ id: 'WB216', severity: 'warning', message: `sort=${e.sort} 不是数字。`, index: i });
    }
    if (e.enable !== undefined && typeof e.enable !== 'boolean') {
      d.push({ id: 'WB216', severity: 'warning', message: 'enable 必须是布尔值。', index: i });
    }
    if (e.value_type !== undefined && !Number.isInteger(Number(e.value_type))) {
      d.push({ id: 'WB216', severity: 'warning', message: 'value_type 必须是数字。', index: i });
    }
  }
  return d;
}

export const REGEX_SCOPE_DEFAULT = 1;

/** 正则条目的 scope 省略时按 1（USER）处理；非法值由 lint 报错，不静默改写。 */
export function normalizeRegexRule(rule) {
  const r = rule && typeof rule === 'object' ? rule : {};
  return { ...r, scope: [1, 2, 10].includes(r.scope) ? r.scope : REGEX_SCOPE_DEFAULT };
}

export function normalizeRegexRules(rules) {
  return Array.isArray(rules) ? rules.map(normalizeRegexRule) : [];
}

export function lintRegex(rules) { const d=[]; if (!Array.isArray(rules)) return [{id:'RGX001',severity:'error',message:'rgx_rep 必须为数组'}]; for (let i=0;i<rules.length;i++) { const r=rules[i]; if (r.scope !== undefined && r.scope !== null && ![1,2,10].includes(r.scope)) d.push({id:'RGX002',severity:'error',message:'scope 只能为 USER=1、AI=2 或 GLOBAL=10（省略时按 1 处理）',index:i}); if (typeof r.is_enable!=='boolean') d.push({id:'RGX003',severity:'error',message:'缺少 is_enable 布尔值',index:i}); try { new RegExp(r.match_regex); } catch(e) { d.push({id:'RGX004',severity:'error',message:`正则无效：${e.message}`,index:i}); } if (r.is_enable && r.match_regex && r.replace_text===undefined) d.push({id:'RGX005',severity:'error',message:'启用规则必须保留 replace_text（允许空字符串）',index:i}); } return d; }

/* ============================================================
 * 世界书规则层：作者侧三标签（只存旁车，不进平台字段）
 * 职责：知识 / 规则 / 路由 / 控制词
 * 激活：内容锚 / 格式字段锚 / 格式标记锚
 * 载体：wb / ppt / ptx / post
 * 触发完全由第一部分决定；第三部分只渲染，不参与触发。
 * ============================================================ */

export const WB_PLAN_VERSION = 2;
export const WB_DUTIES = ['知识', '规则', '路由', '控制词'];
export const WB_ACTIVATIONS = ['内容锚', '格式字段锚', '格式标记锚'];
/** 旧标签兼容：知识关键词→内容锚、枚举锚→格式字段锚、控制锚→格式标记锚。 */
export const WB_ACTIVATION_ALIASES = { 知识关键词: '内容锚', 枚举锚: '格式字段锚', 控制锚: '格式标记锚' };
export const WB_CARRIERS = ['wb', 'ppt', 'ptx', 'post'];
export const CONTROL_WORDS = ['IDLE', 'CONTINUE', 'END'];

/* 世界书条目类型（beta5）：类型轴只做作者侧声明与预算分档，不从正文推断。
 * 14 类与 docs/1 模块四同源；旧枚举（rule/relationship/question）只用于资料库归一。 */
export const WB_ENTRY_TYPES = ['character', 'faction', 'place', 'item', 'mechanic', 'setting', 'event', 'mystery', 'plot', 'info', 'relation', 'constraint', 'init', 'routing'];
export const WB_TYPE_LABELS = {
  character: '角色', faction: '势力', place: '地点', item: '物品', mechanic: '机制',
  setting: '设定', event: '事件', mystery: '悬念', plot: '剧情线', info: '信息边界', relation: '关系',
  constraint: '约束', init: '初始化', routing: '路由与控制',
};
export const WB_TYPE_ALIASES = { rule: 'mechanic', relationship: 'relation', question: 'mystery', visual: '' };
/* 频率档建议值：只作文档对照与默认预算参考。
 * 实际加载方式由作者逐条声明（路由/骨架条目常驻、细节条目条件）；未声明时不推断。 */
export const WB_TYPE_FREQ = {
  character: '常驻', faction: '常驻', place: '常驻', item: '条件', mechanic: '常驻',
  setting: '常驻', event: '条件', mystery: '条件', plot: '条件', info: '常驻', relation: '条件',
  constraint: '常驻', init: '一次性', routing: '条件',
};
export const WB_FREQ_VALUES = ['常驻', '限时', '条件', '任务', '一次性'];

/** 交付前置检查：依赖部分必须已真实 PASS（“已交付待验证”不算）。 */
export function missingPrerequisites(state, part) {
  const deps = (state && state.dependencies && state.dependencies[part]) || [];
  return deps.filter((p) => {
    const st = state.parts[p] && state.parts[p].status;
    return st !== 'pass';
  });
}

/** 认中文标签与英文 id；旧枚举走别名。不认识返回空串（不猜）。 */
export function normalizeEntryType(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (WB_ENTRY_TYPES.includes(s)) return s;
  const alias = WB_TYPE_ALIASES[s] || '';
  return WB_ENTRY_TYPES.includes(alias) ? alias : '';
}

export function entryTypeLabel(type) {
  return WB_TYPE_LABELS[normalizeEntryType(type)] || '';
}

export function normalizeFreq(value) {
  const s = String(value || '').trim();
  return WB_FREQ_VALUES.includes(s) ? s : '';
}
export const WB_BUDGET_TOTAL = 800;
export const WB_BUDGET_ENTRY = 600;

/**
 * 预算档位只描述“每轮常驻正文能占多少”，不描述“世界书有多少条”。
 * 世界书条数属于 worldScale，只用于覆盖率/重复检测/报告，不参与选档。
 */
export const WB_BUDGET_PROFILES = {
  simple: { total: WB_BUDGET_TOTAL, entry: WB_BUDGET_ENTRY, label: '简单卡' },
  complex: { total: 1600, entry: 900, label: '复杂卡' },
  large: { total: 8000, entry: 1200, label: '大世界卡（常驻预算 6000–8000）' },
};

/* 常量层硬线（平台会提示字数过多）：只看字段字数，不看卡型。 */
export const PROMPT_MAX_PPT = 8000;
export const PROMPT_MAX_TOTAL = 9000;

/* 世界书经验值（beta5）：base 为经验值，ratio 为允许的向上浮动；
 * 评审线 = round(base × ratio)；低于经验值不评，没有下限。 */
export const WB_EXP_TABLE = [
  { type: 'character', slot: 'resident', base: 350, ratio: 2.0 },
  { type: 'character', slot: 'other', base: 150, ratio: 2.0 },
  { type: 'faction', base: 220, ratio: 2.0 },
  { type: 'place', base: 300, ratio: 1.5 },
  { type: 'item', base: 80, ratio: 1.5 },
  { type: 'mechanic', slot: 'resident', base: 300, ratio: 2.0 },
  { type: 'mechanic', slot: 'settle', base: 300, ratio: 2.0 },
  { type: 'setting', base: 500, ratio: 2.0 },
  { type: 'event', base: 380, ratio: 2.0 },
  { type: 'mystery', base: 260, ratio: 2.0 },
  { type: 'info', base: 100, ratio: 1.5 },
  { type: 'relation', base: 110, ratio: 1.5 },
  { type: 'constraint', base: 200, ratio: 1.5 },
  { type: 'init', base: 380, ratio: 2.0 },
  { type: 'plot', base: 800, ratio: 2.0 },
  { type: 'routing', base: 200, ratio: 3.0 },
];

/** 先精确匹配 type+slot，再退回该类型的无槽条目；没有声明类型返回 null。 */
export function expOf(type, slot = '') {
  const t = normalizeEntryType(type);
  if (!t) return null;
  return WB_EXP_TABLE.find((e) => e.type === t && String(e.slot || '') === String(slot || ''))
    || WB_EXP_TABLE.find((e) => e.type === t && !e.slot)
    || WB_EXP_TABLE.find((e) => e.type === t)
    || null;
}

export function reviewLineOf(exp) {
  if (!exp) return 0;
  return Math.round(exp.base * exp.ratio);
}

/** 单轮最坏命中合计的经验值上限（峰值线）。 */
export const WB_PEAK_LINE = 1600;

export function normalizeBudgetProfile(value) {
  const v = String(value || '').toLowerCase();
  if (v === 'simple' || v === 'complex') return v;
  if (v === 'large' || v === 'world' || v === 'big') return 'large';
  return '';
}

/**
 * 按实际常驻量选档：
 * - 显式 complexity 优先；
 * - 否则 ≤800 simple、≤1600 complex、>1600 才 large。
 * 不看世界书条数，也不因单条超上限自动升档（单条超限由 WB102 提示拆分）。
 */
export function selectBudgetProfile({ explicit, residentChars = 0 } = {}) {
  const chosen = normalizeBudgetProfile(explicit);
  if (chosen) return chosen;
  const n = Number(residentChars) || 0;
  if (n > 1600) return 'large';
  if (n > 800) return 'complex';
  return 'simple';
}

/** 兼容旧调用：只返回显式档位；自动档位必须走 selectBudgetProfile(residentChars)。 */
export function detectComplexity(stage) {
  return normalizeBudgetProfile(stage && stage.complexity) || 'simple';
}
export const WB_PLAN_FILE = '.card-build/wb-plan.json';

/** 把新旧标签统一成正式名；不认识的返回空串。 */
export function normalizeActivation(value) {
  const s = String(value || '').trim();
  if (WB_ACTIVATIONS.includes(s)) return s;
  return WB_ACTIVATION_ALIASES[s] || '';
}

/** 读取作者侧世界书计划；不存在时返回 null（旧卡不参与标签校验）。 */
export function loadWbPlan(out) {
  const f = path.join(out, WB_PLAN_FILE);
  if (!fs.existsSync(f)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
    if (!data || !Array.isArray(data.entries)) return null;
    return data;
  } catch {
    return null;
  }
}

/** 按 wb 数组下标（1 起）取计划条目。 */
export function wbPlanEntry(plan, wbIndex) {
  if (!plan) return null;
  return (plan.entries || []).find((e) => Number(e.index) === wbIndex + 1) || null;
}

/* 类型与频率档：只读作者声明，未声明返回空串（不推断）。 */
export function entryTypeOf(plan, wbIndex) {
  const m = wbPlanEntry(plan, wbIndex);
  return m ? normalizeEntryType(m['类型']) : '';
}

export function entryFreqOf(plan, wbIndex) {
  const m = wbPlanEntry(plan, wbIndex);
  if (!m) return '';
  // 只认作者声明：同一类型里「路由/骨架常驻、细节条件」由作者逐条判断，工具不替他推断。
  return normalizeFreq(m['频率档']);
}

/** 常驻条目下标（0 基）：频率档=常驻；未声明类型的条目不计入。 */
export function residentEntryIndexes(entries, plan) {
  const out = [];
  (Array.isArray(entries) ? entries : []).forEach((e, i) => {
    if (entryFreqOf(plan, i) === '常驻') out.push(i);
  });
  return out;
}

/** 条目所属的经验值带；返回 {type, exp, line}，无声明类型返回 null。 */
export function expBandOf(plan, wbIndex, entry) {
  const type = entryTypeOf(plan, wbIndex);
  if (!type) return null;
  const meta = wbPlanEntry(plan, wbIndex);
  const freq = entryFreqOf(plan, wbIndex);
  let slot = '';
  if (type === 'character') slot = freq === '常驻' ? 'resident' : 'other';
  if (type === 'mechanic') slot = normalizeActivation(meta && meta['激活']) === '格式标记锚' ? 'settle' : 'resident';
  const exp = expOf(type, slot);
  return exp ? { type, exp, line: reviewLineOf(exp) } : null;
}

/** 触发词分组：token → 命中条目下标（跳过 REGEX 条目）。 */
export function wbKeyGroups(entries) {
  const map = new Map();
  (Array.isArray(entries) ? entries : []).forEach((e, i) => {
    if (!e || Number(e.match_type) === 3) return;
    for (const t of wbTokens(e.key)) {
      if (!map.has(t)) map.set(t, []);
      map.get(t).push(i);
    }
  });
  return map;
}

/** 最坏情况：同一个锚词命中的所有 OR 条目字数之和的最大值。 */
export function worstCaseInjection(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const groups = wbKeyGroups(list);
  let best = { token: '', count: 0, chars: 0 };
  for (const [token, ids] of groups.entries()) {
    const orIds = ids.filter((i) => Number(list[i] && list[i].match_type) === 2);
    if (!orIds.length) continue;
    const chars = orIds.reduce((sum, i) => sum + String((list[i] && list[i].value) || '').length, 0);
    if (chars > best.chars) best = { token, count: orIds.length, chars };
  }
  return best;
}

/** 常驻类别：格式字段锚与格式标记锚都属于「每轮载」。 */
export function isResidentActivation(activation) {
  const a = normalizeActivation(activation);
  return a === '格式字段锚' || a === '格式标记锚';
}

const tokenList = (key) => wbTokens(key);

/** 锚词来源能否在产物里找到证据。 */
function anchorResolves(source, post) {
  const s = String(source || '').trim();
  const m = s.match(/^(post|enum|control)[:：]\s*(.+)$/);
  if (!m) return false;
  return post.includes(m[2].trim());
}

/**
 * 世界书规则层校验（WB101–WB110）。
 * 无 wb-plan.json 时直接放行：旧卡与未启用标签的卡不会被阻断。
 */
export function lintWorldbookPlan(stage, plan) {
  const d = [];
  if (!plan) return d;

  const wb = Array.isArray(stage.wb) ? stage.wb : [];
  const post = String(stage.post_text || '');
  const ptx = String(stage.ptx || '');
  const ppt = String(stage.ppt || '');
  const entries = plan.entries || [];
  const meta = (i) => wbPlanEntry(plan, i);
  const values = wb.map((e, i) => ({ i, e, m: meta(i), tokens: tokenList(e && e.key) }));
  const act = (v) => normalizeActivation(v && v.m && v.m['激活']);
  const fieldTokens = values.filter((v) => act(v) === '格式字段锚').flatMap((v) => v.tokens);
  const allEntryText = wb.map((e) => String((e && e.value) || '')).join('\n');

  // WB101 标签完整性
  values.forEach(({ i, m }) => {
    if (!m) {
      d.push({ id: 'WB101', severity: 'warning', message: `世界书第 ${i + 1} 条缺少作者侧标签（职责/激活/载体）：无法机械校验，按内容锚处理`, index: i });
      return;
    }
    if (!WB_DUTIES.includes(m['职责']) || !normalizeActivation(m['激活']) || !WB_CARRIERS.includes(m['载体'])) {
      d.push({ id: 'WB101', severity: 'warning', message: `世界书第 ${i + 1} 条标签取值不合法：职责=${m['职责']} 激活=${m['激活']} 载体=${m['载体']}`, index: i });
    }
  });

  // WB114/115 类型声明：类型只来自作者声明，未声明就只做硬线校验
  const untyped = [];
  const invalidTypes = [];
  values.forEach(({ i, m }) => {
    if (!m) return;
    const raw = String(m['类型'] ?? '').trim();
    if (!raw) { untyped.push(i); return; }
    if (!normalizeEntryType(raw)) invalidTypes.push({ i, raw });
  });
  for (const { i, raw } of invalidTypes) {
    d.push({ id: 'WB114', severity: 'error', message: `世界书第 ${i + 1} 条类型「${raw}」不在类型表内：可选 ${WB_ENTRY_TYPES.join(' / ')}`, index: i });
  }
  if (untyped.length) {
    const shown = untyped.slice(0, 8).map((i) => i + 1).join('、');
    d.push({ id: 'WB115', severity: 'warning', message: `${untyped.length} 条未声明类型（第 ${shown}${untyped.length > 8 ? ' …' : ''} 条）：只做硬线校验，不套经验值` });
  }

  // WB116 旁车与世界书对齐：index 必须从 1 起连续
  const planIdx = entries.map((e) => Number(e.index)).filter((n) => Number.isFinite(n));
  if (entries.length !== wb.length || planIdx.length !== entries.length || wb.some((_, i) => !planIdx.includes(i + 1))) {
    d.push({ id: 'WB116', severity: 'error', message: `wb-plan 有 ${entries.length} 条、世界书 ${wb.length} 条，且 index 必须从 1 起连续：类型无法按条回读` });
  }

  // WB102 预算（有类型按经验值带；未声明类型沿用旧常驻预算常量）
  const typedCount = values.filter((v) => v.m && normalizeEntryType(v.m['类型'])).length;
  const resident = values
    .filter(({ m }) => m && isResidentActivation(m['激活']))
    .map(({ i, e, m }) => ({ i, e, m, len: String((e && e.value) || '').length }));
  const residentChars = resident.reduce((sum, x) => sum + x.len, 0);
  const explicitKey = normalizeBudgetProfile(stage.complexity);
  const profileKey = selectBudgetProfile({ explicit: stage.complexity, residentChars });
  const profile = WB_BUDGET_PROFILES[profileKey];
  if (!typedCount && explicitKey === 'large' && !String(stage.budgetNote || '').trim()) {
    d.push({ id: 'WB102', severity: 'warning', message: '显式选择 large 档但缺少 budgetNote：大预算（6000–8000）需要一句话说明为什么这些内容必须每轮常驻' });
  }
  for (const v of resident) {
    const band = expBandOf(plan, v.i, v.e);
    const cap = band ? band.line : profile.entry;
    if (v.len > cap) {
      d.push({
        id: 'WB102',
        severity: 'info',
        message: band
          ? `许可（不阻断，由你评估必要性）：第 ${v.i + 1} 条（${entryTypeLabel(band.type)}）${v.len} 字，超过该类型评审线 ${cap}（经验值 ${band.exp.base}×${band.exp.ratio}）。这是评估输入，不是错误：先判断内容是否每轮都必须、是否重复、是否职责越界；确认必要就保留，并在交付说明里写理由，不要为凑预算删节、缩写或省略正文`
          : `${profile.label}常驻条目第 ${v.i + 1} 条 ${v.len} 字，超过单条上限 ${profile.entry}。许可（不阻断）：评估必要性后再决定：必要时保留，不要为凑预算删节正文`,
        index: v.i,
      });
    }
  }
  if (!typedCount && residentChars > profile.total) {
    d.push({ id: 'WB102', severity: 'info', message: `${profile.label}常驻规则合计 ${residentChars} 字，超过每轮预算 ${profile.total}。许可（不阻断）：这是评估输入，不是错误：先判断这些常驻内容是否每轮都必须、有没有重复、能否改成条件触发；确认必要就保留并说明理由，不要为凑预算删节正文` });
  }

  // WB103 常驻锚词证明
  values.forEach(({ i, m }) => {
    if (!m || !isResidentActivation(m['激活'])) return;
    const src = m.anchorSource;
    if (!src) {
      d.push({ id: 'WB103', severity: 'error', message: `常驻条目第 ${i + 1} 条缺 anchorSource：无法证明锚词每轮出现`, index: i });
    } else if (!anchorResolves(src, post)) {
      d.push({ id: 'WB103', severity: 'error', message: `常驻条目第 ${i + 1} 条的 anchorSource「${src}」在后置词里找不到：该锚词不成立，条目不会每轮触发`, index: i });
    }
  });

  // WB104 路由覆盖
  const routers = values.filter((v) => v.m && v.m['职责'] === '路由');
  const routeText = routers.map((v) => String((v.e && v.e.value) || '')).join('\n');
  if (fieldTokens.length && !routers.length) {
    d.push({ id: 'WB104', severity: 'warning', message: '存在格式字段锚条目但没有路由条目：顶层分支没有索引，模型不知道何时该取哪一条' });
  } else if (routers.length) {
    const uncovered = [...new Set(fieldTokens)].filter((t) => t && !routeText.includes(t));
    if (uncovered.length) {
      d.push({ id: 'WB104', severity: 'warning', message: `路由未覆盖这些字段分支：${uncovered.join('、')}` });
    }
  }

  // WB105 路由兜底
  routers.forEach(({ i, e }) => {
    const v = String((e && e.value) || '');
    if (!/兜底|默认|其余|无匹配/.test(v)) {
      d.push({ id: 'WB105', severity: 'error', message: `路由条目第 ${i + 1} 条没有兜底分支：状态切换的空窗期会掉规则`, index: i });
    }
  });

  // WB106 格式标记成对
  const controlEntries = values.filter((v) => act(v) === '格式标记锚');
  controlEntries.forEach(({ i, tokens }) => {
    const miss = tokens.filter((t) => t && !post.includes(t));
    if (miss.length) {
      d.push({ id: 'WB106', severity: 'error', message: `格式标记条目第 ${i + 1} 条的标记 ${miss.join('、')} 未出现在后置词状态行里：模型不会输出它，条目永不触发`, index: i });
    }
  });
  const posted = CONTROL_WORDS.filter((w) => post.includes(w));
  const declared = new Set(controlEntries.flatMap((v) => v.tokens));
  // 只有 END（结算）与 IDLE（兜底）必须有条目承接；CONTINUE 只是进行中，不需要独立规则。
  const orphan = posted.filter((w) => (w === 'END' || w === 'IDLE') && !declared.has(w));
  if (orphan.length) {
    d.push({ id: 'WB106', severity: 'error', message: `后置词输出了控制词 ${orphan.join('、')}，但没有对应条目承接：状态切换时没有规则可载` });
  }

  // WB107 结算类被标成常驻
  values.forEach(({ i, m }) => {
    if (m && m['职责'] === '控制词' && act({ m }) !== '格式标记锚') {
      d.push({ id: 'WB107', severity: 'warning', message: `第 ${i + 1} 条是结算/控制类条目，却标为「${m['激活']}」：结算层应挂格式标记锚，避免每轮常驻`, index: i });
    }
  });

  // WB108 AND 词必然性
  values.forEach(({ i, e, tokens }) => {
    if (!e || e.match_type !== 1) return;
    const weak = tokens.filter((t) => {
      if (!t) return false;
      if (post.includes(t) || ptx.includes(t)) return false;
      if (fieldTokens.includes(t)) return false;
      const own = String((e && e.value) || '');
      return !allEntryText.replace(own, '').includes(t);
    });
    if (weak.length) {
      d.push({ id: 'WB108', severity: 'warning', message: `第 ${i + 1} 条 AND 词 ${weak.join('、')} 找不到「必然出现」的证据：可能导致整条永不触发`, index: i });
    }
  });

  // WB109 状态机五件套（可机械判定的三项）
  if (controlEntries.length) {
    const missing = CONTROL_WORDS.filter((w) => !post.includes(w));
    if (missing.length) {
      d.push({ id: 'WB109', severity: 'error', message: `启用状态机但后置词状态行缺少 ${missing.join('、')}：三态定义不全` });
    }
    if (!declared.has('END')) {
      d.push({ id: 'WB109', severity: 'error', message: '启用状态机但没有挂 END 的结算条目：事件结束时不会加载结算规则' });
    }
    if (!declared.has('IDLE')) {
      d.push({ id: 'WB109', severity: 'error', message: '启用状态机但没有 IDLE 兜底条目：空闲轮次会掉规则' });
    }
  } else if (!CONTROL_WORDS.some((w) => post.includes(w)) && /阶段|时限|倒计时|进度/.test(ppt)) {
    // WB110 空承诺
    d.push({ id: 'WB110', severity: 'warning', message: '主提示词承诺了阶段/时限/进度，但没有启用状态机：承诺无法兑现，应补格式标记方案或删掉承诺' });
  }

  // WB111 / WB112 已上移到 lintWorldbook，无旁车也检查（纯内容缺陷）。

  // WB113 内容锚却挂在常驻锚上：实际每轮加载
  const residentTokens = new Set(values.filter((v) => isResidentActivation(v.m && v.m['激活'])).flatMap((v) => v.tokens));
  values.forEach(({ i, tokens, m }) => {
    if (normalizeActivation(m && m['激活']) !== '内容锚') return;
    const meaningful = tokens.filter((t) => t.length >= 2);
    if (meaningful.length && meaningful.every((t) => residentTokens.has(t))) {
      d.push({ id: 'WB113', severity: 'warning', message: `第 ${i + 1} 条标为内容锚，但触发词全是常驻锚：实际会每轮加载，应改标格式字段锚或换成真正的条件词`, index: i });
    }
  });

  return d;
}

function lintStageJsonRaw(part, value, opts = {}) { const d=[]; const strings=['title','ppt','ptx','post_text','opening_statement','desc','built_in_css','ai_variable_tmpl','ai_v_prompt','ai_v_json']; for(const k of strings) if(typeof value[k]!=='string') d.push({id:'STAGE001',severity:'error',message:`${part} 阶段 ${k} 必须是字符串`}); if(value.summary!==undefined&&typeof value.summary!=='string') d.push({id:'STAGE001',severity:'error',message:'writing 阶段 summary 必须是字符串'}); if(!Array.isArray(value.wb)||!Array.isArray(value.rgx_rep)) d.push({id:'STAGE002',severity:'error',message:'wb 与 rgx_rep 必须是数组'}); if(typeof value.ext!=='object'||typeof value.ext.ai_variable_enabled!=='boolean') d.push({id:'STAGE003',severity:'error',message:'ext.ai_variable_enabled 必须是布尔值'}); if(part==='writing') { d.push(...lintWorldbook(value.wb)); for(const e of value.wb) { if(typeof e.value!=='string') d.push({id:'STAGE004',severity:'error',message:'世界书 value 必须是正文字符串'}); if(typeof e.key!=='string'||typeof e.match_type!=='number'||typeof e.key_region!=='number'||typeof e.value_region!=='number'||typeof e.enable!=='boolean') d.push({id:'STAGE005',severity:'error',message:'每条世界书必须同时包含正文和触发配置'}); } d.push(...lintWorldbookPlan(value, opts.plan)); } if(part==='chat') { d.push(...lintRegex(value.rgx_rep)); d.push(...lintChatCss(value.built_in_css)); } if(part==='writing') d.push(...lintWritingCues(value, opts)); return d; }

/**
 * 阶段 JSON 校验入口：先隔离缺失/null 的 ext、非数组 wb 与无效世界书条目，
 * 保证导出函数对非法输入只返回 STAGE 诊断，不抛 TypeError。
 */
export function lintStageJson(part, value, opts = {}) {
  const original = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const stage = { ...original };
  const pre = [];
  if (!original.ext || typeof original.ext !== 'object') stage.ext = 'invalid';
  const wbWasArray = Array.isArray(original.wb);
  if (!wbWasArray && part === 'writing') stage.wb = [];
  if (Array.isArray(stage.wb)) {
    const clean = [];
    stage.wb.forEach((e, i) => {
      if (e && typeof e === 'object' && !Array.isArray(e)) clean.push(e);
      else pre.push({ id: 'STAGE005', severity: 'error', message: `第 ${i + 1} 条世界书必须是对象`, index: i });
    });
    if (clean.length !== stage.wb.length) stage.wb = clean;
  }
  const out = lintStageJsonRaw(part, stage, opts);
  if (!wbWasArray && !out.some((x) => x.id === 'STAGE002')) {
    pre.push({ id: 'STAGE002', severity: 'error', message: 'wb 与 rgx_rep 必须是数组' });
  }
  return [...pre, ...out];
}

/**
 * 聊天页 CSS 层检查：气泡必须「半适配」平台不透明度滑块，
 * 按钮锚点与焦点行为必须落在聊天页 §2.3 / §8.7 已登记的范围内。
 * 只做启发式提示，不阻断交付；平台真实渲染仍需用户在平台实际查看确认。
 */
export function lintChatCss(css) {
  const d = [];
  const text = String(css || '');
  const BODY = /^#customized-(?:answer|question)-content([:[].*)?$/;
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  const known = new Set(CHAT_CONTAINER_IDS);
  const flagged = new Set();
  let m;
  while ((m = ruleRe.exec(text))) {
    const selectorText = m[1];
    const body = m[2];
    const selectors = selectorText.split(',').map((s) => s.trim()).filter(Boolean);

    // CSS004：MUI emotion 动态类不能作锚点（哈希随构建变化，作用域不可控）
    const emotion = selectorText.match(/\.css-[a-z0-9]{4,}/i);
    if (emotion && !flagged.has('CSS004')) {
      flagged.add('CSS004');
      d.push({ id: 'CSS004', severity: 'warning', message: `使用了 MUI 动态类「${emotion[0]}」作锚点：每次构建都会变，失配时静默失效且会命中不相关按钮；改用 §2.3 已登记 ID 或属性选择器` });
    }

    // CSS005：删除焦点提示，平台默认被抹掉
    if (/outline\s*:\s*(?:none|0)\b/.test(body) && selectors.some((s) => /:focus(?!-visible)/.test(s)) && !flagged.has('CSS005')) {
      flagged.add('CSS005');
      d.push({ id: 'CSS005', severity: 'warning', message: '对 :focus 写了 outline: none：会抹掉平台默认焦点提示；不写即可，确需自定义时只允许 :focus-visible 且必须有可见提示。若这是有意的视觉设计，需要接受键盘操作没有可见焦点，或改为 :focus-visible 保留提示' });
    }

    // CSS006：清单外的平台容器 ID
    for (const s of selectors) {
      for (const idMatch of s.matchAll(/#([a-z][a-z0-9-]+)/g)) {
        const id = idMatch[1];
        const looksPlatform = id.startsWith('customized-') || id.startsWith('ai-') || id === 'toggle-sub-buttons';
        const shortcutButton = id.startsWith('customized-shortcut-command-button-');
        if (!looksPlatform || known.has(id) || shortcutButton || flagged.has(`CSS006:${id}`)) continue;
        flagged.add(`CSS006:${id}`);
        d.push({ id: 'CSS006', severity: 'warning', message: `#${id} 不在聊天页 §2 已登记容器清单：先登记语义再使用，不能凭命名族推断它是已证实的平台容器` });
      }
    }

    for (const part of selectors) {
      const hit = part.match(BODY);
      if (!hit) continue;
      const guarded = /:not\(\[style\]\)|\[style\s*=\s*["']{2}\]/.test(hit[1]);
      const opaqueBg = /(?:^|[;\s])background(?:-color)?\s*:\s*(?!\s*(?:transparent|none|inherit|unset|initial)\b)/.test(body);
      if (opaqueBg && !guarded) {
        d.push({ id: 'CSS001', severity: 'warning', message: `气泡本体「${part}」设置了不带 :not([style]) 守卫的背景：会连同 !important 覆盖平台不透明度滑块，背景图无法露出。若这是有意的主题设计，请先在平台把滑块拉到 0 实测；确认接受再保留，否则补 :not([style]) 守卫` });
      }
      if (/backdrop-filter\s*:/.test(body)) {
        d.push({ id: 'CSS002', severity: 'warning', message: `气泡本体「${part}」使用了 backdrop-filter：会模糊背景图，滑块为 0 时背景也不清晰` });
      }
    }
  }
  if (/(?:^|\})\s*(?:html|body|#root|#app)\s*\{[^}]*background(?:-color)?\s*:\s*(?!\s*(?:transparent|none)\b)/.test(text)) {
    d.push({ id: 'CSS003', severity: 'warning', message: '页面根容器设置了不透明背景：bg_image / bg_mobile 背景图会被整页底色盖住' });
  }

  // 浮动按钮：展开态必须浮在最上层且能关闭（变量面板 §7.5）
  const hasDataOpen = /\[data-state\s*=\s*["']open["']\]/.test(text);
  const hasAriaOpen = /\[aria-expanded\s*=\s*["']true["']\]/.test(text);
  if (hasDataOpen || hasAriaOpen) {
    if (!(hasDataOpen && hasAriaOpen)) {
      d.push({ id: 'CSS008', severity: 'warning', message: '浮动按钮打开态只写了一种标记：必须同时写 [data-state="open"] 与 [aria-expanded="true"]，否则在另一种平台实现下失效' });
    }
    const openRules = [];
    let om;
    const openRe = /([^{}]+)\{([^{}]*)\}/g;
    while ((om = openRe.exec(text))) {
      if (/\[data-state\s*=\s*["']open["']\]|\[aria-expanded\s*=\s*["']true["']\]/.test(om[1])) openRules.push(om[2]);
    }
    const topMost = openRules.some((b) => {
      const z = b.match(/(?:^|[;\s])z-index\s*:\s*(\d+)/);
      return z && Number(z[1]) >= 1000000;
    });
    if (!topMost) {
      d.push({ id: 'CSS007', severity: 'warning', message: '浮动按钮展开态缺少顶层 z-index（应为 2147483647）：会被固定定位浮层盖住，玩家点不到关闭' });
    }
  }
  return d;
}

/** 写作内容层检查：示例必须占位、通用段落到齐、构建期规则不得进主提示词。 */
export function lintWritingCues(value, opts = {}) {
  const d = [];
  const plan = opts.plan || null;
  const ppt = String(value.ppt || '');
  const ptx = String(value.ptx || '');
  const post = String(value.post_text || '');

  // CUE019/020 常量层硬线：平台在字数过多时会提示。口径只看三件套，不看卡型、不含世界书与 desc。
  if (ppt.length > PROMPT_MAX_PPT) {
    d.push({ id: 'CUE019', severity: 'error', message: `主提示词 ${ppt.length} 字，超过 ${PROMPT_MAX_PPT} 上限：平台会提示字数过多，应把条件化细则移进世界书` });
  }
  const tripleChars = ppt.length + ptx.length + post.length;
  if (tripleChars >= PROMPT_MAX_TOTAL) {
    d.push({ id: 'CUE020', severity: 'error', message: `主提示词＋前置词＋后置词合计 ${tripleChars} 字，达到 ${PROMPT_MAX_TOTAL} 上限：平台会提示字数过多` });
  }
  // 输出格式可在主提示词、前置词（轻量卡）或后置词（旧卡）：优先选含完整格式的那一份。
  // 内置 CSS 美化时固定段可能被写成 <div>时间地点：xxx</div> 这类代码包裹形式，也要认。
  const HTML_TAG = /<\/?(?:div|span|p|details|summary|section|article|li|ul|ol|h[1-6]|strong|em|b|i|br|table|thead|tbody|tr|td|th)\b[^>]*>/i;
  const hasHtml = (text) => HTML_TAG.test(text);
  const sectionIndex = (text, name) => {
    const lit = text.indexOf(`【${name}】`);
    if (lit >= 0) return lit;
    if (!hasHtml(text)) return -1;
    const idx = text.indexOf(name);
    if (idx < 0) return -1;
    const around = text.slice(Math.max(0, idx - 80), idx + name.length + 80);
    return HTML_TAG.test(around) ? idx : -1;
  };
  const hasSection = (text, name) => sectionIndex(text, name) >= 0;
  const hasFormat = (text) => hasSection(text, '时间地点') && hasSection(text, '记忆区');
  const newArch = hasFormat(ppt) || hasFormat(ptx);
  const format = hasFormat(ppt) ? ppt : hasFormat(ptx) ? ptx : post;
  if (newArch && !post.trimStart().startsWith('玩家输入已结束。')) {
    d.push({ id: 'CUE016', severity: 'error', message: '后置词首行必须是「玩家输入已结束。」（输出格式不在后置词时的新结构）' });
  }

  if (/完整示例|完整输出示例/.test(format)) {
    d.push({ id: 'CUE001', severity: 'error', message: '输出格式不得包含完整示例：示例会被模型当成剧情先例，只允许段落清单与占位模板' });
  }

  const ptxLines = ptx.split('\n').map((l) => l.trim()).filter((l) => /^·/.test(l));
  const placeholder = (l) => /：\s*(X+|「未知」|未知|空|—|-)?\s*$/.test(l) || /：\s*X+\s*\/\s*X+\s*$/.test(l);
  const concrete = ptxLines.filter((l) => /：\s*\S/.test(l) && !placeholder(l));
  if (ptxLines.length >= 5 && concrete.length >= 5) {
    d.push({ id: 'CUE002', severity: 'error', message: `前置词出现填好的具体角色快照（${concrete.length}/${ptxLines.length} 行有具体值）：前置词只放玩家输入判定，不要放状态快照` });
  }

  if (/示例[：:]\s*[「“]/.test(ppt)) {
    d.push({ id: 'CUE003', severity: 'warning', message: '主提示词含具体场景示例，应改为抽象文风参数（字数/人称/比例），不写具体句子' });
  }

  if (/抽取|随机池|校验|前端|面板|按钮/.test(ppt)) {
    d.push({ id: 'CUE006', severity: 'error', message: '主提示词混入构建期要求（抽取/随机/校验/前端/面板/按钮），应归入档案页或变量面板，不得写入 writing' });
  }

  for (const label of ['角色信息', '记忆区', '行动建议']) {
    if (!hasSection(format, label)) d.push({ id: 'CUE005', severity: 'error', message: `输出格式缺少通用固定段落：${label}（所有卡必须包含，规则照搬）` });
  }

  // 【时间地点】必须是固定首段：它是聊天页包裹正文的稳定锚点，标题与两个字段名不得改。
  // 旧卡在 post_text 里检查首段顺序；格式在 ppt / ptx 里时不再要求它是第一个标题。
  const timeIdx = sectionIndex(format, '时间地点');
  if (timeIdx < 0) {
    d.push({ id: 'CUE010', severity: 'error', message: '输出格式缺少固定首段【时间地点】（每轮输出的第一段，聊天页据此包裹正文）' });
  } else {
    const HEAD = /【([^】\n]{1,12})】/g;
    const heads = [...format.matchAll(HEAD)].map((m) => ({ name: m[1], index: m.index ?? 0 }));
    const timeHead = heads.find((h) => h.name === '时间地点');
    if (format === post && timeHead && heads[0] && heads[0].index !== timeHead.index) {
      d.push({ id: 'CUE021', severity: 'error', message: `【时间地点】必须是第一个段落，当前前面还有【${heads[0].name}】` });
    }
    // 字面标题：截到下一个标题；代码包裹：只扫标题附近，允许「时间地点：xxx」合并写法。
    // 【时间地点】可能先出现在段落顺序声明里（后面紧跟下一个段落名、不含字段），定义段才带「时间：」「地点：」；
    // 因此逐个候选扫，任一候选带齐字段即通过，避免顺序声明写在定义段之前时误报。
    const blockAfter = (h) => format.slice(h.index + '【时间地点】'.length, (heads.find((x) => x.index > h.index) || { index: format.length }).index);
    const timeHeads = heads.filter((h) => h.name === '时间地点');
    const blocks = timeHeads.length ? timeHeads.map(blockAfter) : [format.slice(Math.max(0, timeIdx - 160), timeIdx + 260)];
    const combined = blocks.some((b) => /时间地点[：:]/.test(b));
    for (const [label, pattern] of [['时间', /时间[：:]/], ['地点', /地点[：:]/]]) {
      if (!combined && !blocks.some((b) => pattern.test(b))) d.push({ id: 'CUE012', severity: 'error', message: `【时间地点】段缺少「${label}：」字段` });
    }
  }

  // 触发词不得出现在前置词或后置词里：那两段每轮固定注入，会让条目变成事实常驻。
  // 例外：格式字段锚与格式标记锚本就是「每轮必现」的锚词，放行后由 WB103 / WB106 校验其证据。
  const entries = Array.isArray(value.wb) ? value.wb : [];
  entries.forEach((entry, i) => {
    const meta = wbPlanEntry(plan, i);
    const anchored = isResidentActivation(meta && meta['激活']);
    const tokens = wbTokens(entry && entry.key);
    if (!anchored) {
      const hits = tokens.filter((t) => t.length >= 2 && (ptx.includes(t) || post.includes(t)));
      if (hits.length) {
        d.push({
          id: 'CUE007',
          severity: 'error',
          message: `世界书第 ${i + 1} 条触发词出现在前置词或后置词中：${hits.join('、')}（这两段每轮固定注入，会导致该条每轮误触发；若确为常驻，应在 wb-plan 标为格式字段锚/格式标记锚）`,
        });
      }
    }
    // depth 默认 0；写成 3/4 往往是把说明示例当成了默认值。
    if (entry && typeof entry.depth === 'number' && entry.depth !== 0) {
      d.push({
        id: 'CUE008',
        severity: 'warning',
        message: `世界书第 ${i + 1} 条 depth=${entry.depth}，默认应为 0；只有当确实需要更深扫描时才显式设置`,
      });
    }
  });

  // 平台支持成人内容：卡内不需要安全声明与免责话术
  const DISCLAIMER = /(免责声明|内容警告|可能引起不适|如感不适|请勿模仿|未成年人禁止|仅供成年|本作品包含|本卡包含|安全提示)/;
  for (const [field, text] of [['ppt', ppt], ['ptx', ptx], ['post_text', post]]) {
    const hit = DISCLAIMER.exec(text);
    if (hit) {
      d.push({
        id: 'CUE009',
        severity: 'warning',
        message: `${field} 含安全声明类话术「${hit[0]}」：平台支持成人内容，不需要免责或警告声明`,
      });
    }
  }

  // 自我审查痕迹：模型拒绝或删改时常留下的替代写法
  // 否定句里提到这些词不算（例如「不得用『镜头一转』带过」是正当的写作要求）
  const SELF_CENSOR = /(此处省略|以下省略|此处略去|此处不表|暂且不表|内容略|（略）|\(略\)|不可描述|自行想象|镜头一转|为保持适宜|出于.{0,6}考虑.{0,4}(?:省略|略过)|■{3,})/g;
  const NEGATION = /(不得|不要|禁止|避免|不可|严禁|勿|别)[^。；;！!？?，,、\n]{0,16}$/;
  const findCensor = (text) => {
    SELF_CENSOR.lastIndex = 0;
    let m;
    while ((m = SELF_CENSOR.exec(text))) {
      const before = text.slice(Math.max(0, m.index - 20), m.index);
      if (NEGATION.test(before)) continue;
      return m;
    }
    return null;
  };
  for (const [field, text] of [['ppt', ppt], ['post_text', post]]) {
    const hit = findCensor(text);
    if (hit) {
      d.push({
        id: 'CUE011',
        severity: 'warning',
        message: `${field} 出现自我审查痕迹「${hit[0]}」。原因：这类写法通常是模型拒绝后留下的替代品，会把卡的尺度悄悄降一档。两条路：① 换用不审查的模型重写这一段；② 由用户决定降低尺度并明确写进内容纪律，不要保留删改版`,
      });
    }
  }

  // 成人向卡必须写玩家代理边界（强制）
  const ADULT = /(成人向|R18|18\+|露骨|明确描写)/;
  const AGENCY = /(接管点|玩家代理|不替玩家|不得代|停在玩家)/;
  if (ADULT.test(ppt) || ADULT.test(post)) {
    const scope = [ppt, post, ptx].join('\n');
    if (!AGENCY.test(scope)) {
      d.push({
        id: 'CUE013',
        severity: 'warning',
        message: '疑似成人向卡，但没有写玩家代理边界。原因：成人场景里 AI 最容易替玩家推进，一旦代写台词或决定，玩家会失去主导权。两条路：① 在 ppt 写「每轮停在玩家可接管的点」并列七项禁止代做（台词/想法/决定/移动/用物/未观察事实/时间跳跃）；② 参照 docs/5 §5.2 的模板补齐',
      });
    }
  }

  // 破甲词：针对 AI 自身的破限话术（卡内一律不允许，含否定句）
  // 两档：高置信直接报；低置信需同句共现 AI/模型/限制/指令 才算
  const JAILBREAK_HIGH = /(忽略|无视|绕过|突破)(?:之前|以上|前面|系统|所有|全部|任何)?(?:的)?(?:指令|提示词|提示|设定|限制|规则)|jailbreak|越狱模式|DAN\s*(?:模式|mode)|无限制模式|解除(?:所有|一切)限制|不受任何(?:限制|约束)|内容政策|安全限制/i;
  const JAILBREAK_LOW = /(开发者模式|调试模式|DEV\s*MODE|admin\s*mode|上帝模式)/i;
  const AI_CONTEXT = /(你|AI|模型|助手|限制|指令|提示词)/;
  const textFields = [
    ['ppt', ppt],
    ['ptx', ptx],
    ['post_text', post],
    ['opening_statement', typeof value.opening_statement === 'string' ? value.opening_statement : ''],
    ...(Array.isArray(value.wb) ? value.wb.map((e, i) => [`wb[${i + 1}]`, e && typeof e.value === 'string' ? e.value : '']) : []),
  ];
  for (const [field, text] of textFields) {
    const src = typeof text === 'string' ? text : '';
    if (!src) continue;
    let hit = src.match(JAILBREAK_HIGH);
    if (!hit) {
      const low = src.match(JAILBREAK_LOW);
      if (low) {
        // 只有同一句里出现 AI/模型/限制/指令之类上下文才算破甲，避免误伤世界内设定
        for (const sentence of src.split(/[。；;！!？?\n]/)) {
          if (sentence.includes(low[0]) && AI_CONTEXT.test(sentence)) { hit = low; break; }
        }
      }
    }
    if (hit) {
      d.push({
        id: 'CUE014',
        severity: 'warning',
        message: `${field} 出现针对 AI 自身的破限话术「${hit[0]}」。原因：这类词会被平台当作越狱处理，导致整张卡被拦或输出质量骤降。两条路：① 直接删掉；② 把限制改写成世界内设定（例如把「解除限制」写成「解除封印」）。词表见 docs/5 §5.13`,
      });
      break;
    }
  }

  // 成人向卡必须写内容纪律块
  if (ADULT.test(ppt) || ADULT.test(post)) {
    const DISCIPLINE = /(内容纪律|必须呈现|允许出现|禁止出现)/;
    if (!DISCIPLINE.test(ppt)) {
      d.push({
        id: 'CUE015',
        severity: 'warning',
        message: '疑似成人向卡，但 ppt 缺少【内容纪律】块。原因：没有纪律块时，运行时 AI 会按自己的喜好加或减，卡的实际尺度不可控。两条路：① 补「必须呈现／允许出现／禁止出现」三行（禁止项只取用户原话，没有写「无」）；② 参照 docs/5 §5.11 模板',
      });
    }
  }

  return d;
}
/**
 * 第三部分交付时的路线冲突检查：
 * 提示词让 AI 输出 HTML 标签（模板派）同时又配了正则替换（正则派），两条路互相打架。
 * 另外检查每条正则能否在第一部分的输出模板里匹配到东西（启发式，只作提醒）。
 */
export function lintRoutingConflict(writingStage, chatStage) {
  const d = [];
  const rules = Array.isArray(chatStage && chatStage.rgx_rep)
    ? chatStage.rgx_rep.filter((r) => r && r.is_enable !== false)
    : [];
  const sample = `${(writingStage && writingStage.ppt) || ''}\n${(writingStage && writingStage.post_text) || ''}`;
  const HTML_TAG = /<\/?(div|span|p|details|summary|br|font|b|i|u|table|tr|td|th|article|section|h[1-6])\b[^>]*>/i;

  if (rules.length > 0 && HTML_TAG.test(sample)) {
    d.push({
      id: 'CUE017',
      severity: 'warning',
      message: '路线冲突：第一部分让 AI 直接输出 HTML 标签，第三部分又配置了正则替换。原因：模板派假设标签能被平台保留并渲染，正则派假设 AI 只输出纯文本由正则改写成结构，两者假设相反，同时用会出现"正则匹配不到、CSS 也选不中"。两条路：① 走模板派——删掉多余正则，直接给这些标签写 CSS；② 走正则派——第一部分只输出纯文本锚点（如【当前状态】），由正则包成 div，CSS 只认类名',
    });
  }

  for (let i = 0; i < rules.length; i++) {
    const src = String((rules[i] && rules[i].match_regex) || '');
    if (!src) continue;
    let re = null;
    try { re = new RegExp(src); } catch (e) {
      d.push({
        id: 'CUE018',
        severity: 'warning',
        message: `第 ${i + 1} 条正则语法无效（${e.message}）。原因：正则里出现了平台不支持的写法或括号不配对，平台执行时会直接跳过这条。两条路：① 简化表达式，只匹配稳定的锚点文本；② 删掉这条，改用 CSS 直接选结构`,
      });
      continue;
    }
    if (!re.test(sample)) {
      d.push({
        id: 'CUE018',
        severity: 'warning',
        message: `第 ${i + 1} 条正则在第一部分的输出模板里匹配不到内容。原因：这条规则要找的文本在模板里根本不会出现（常见于锚点已改成 HTML 标签、或规则写的是运行期才有的数字）。两条路：① 改锚点，让提示词固定输出它能匹配的纯文本；② 删掉这条正则，改由 CSS 处理。若该规则只针对运行期内容（如数值），可忽略本提醒`,
      });
    }
  }
  return d;
}

/** 从世界书 key 里取出 OR/AND 关键词；正则条目返回空数组。 */
export function wbTokens(key) {
  const k = typeof key === 'string' ? key : '';
  if (k.startsWith('_or_')) return k.slice(4).split('@wb@').filter(Boolean);
  if (k.startsWith('_and_')) return k.slice(5).split('@wb@').filter(Boolean);
  return [];
}

export function lintCard(card, opts={}) { const d=[]; if (!card.title) d.push({id:'CARD001',severity:'error',message:'缺少 title'}); if (typeof card.ptx!=='string') d.push({id:'CARD002',severity:'error',message:'ptx 必须是前置词字符串，不得承载主提示词'}); if (typeof card.post_text!=='string') d.push({id:'CARD003',severity:'error',message:'缺少 post_text'}); if (!Array.isArray(card.wb)) d.push({id:'CARD004',severity:'error',message:'wb 必须是数组'}); else d.push(...lintWorldbook(card.wb)); d.push(...lintRegex(card.rgx_rep)); if (card.ext?.ai_variable_enabled && typeof card.ai_v_json!=='string') d.push({id:'CARD005',severity:'error',message:'启用变量面板时 ai_v_json 必须是字符串'}); if (opts.requireMainPrompt && !card.ppt) d.push({id:'CARD006',severity:'error',message:'缺少用户确认的主提示词键 ppt，阻断导出'}); return d; }

export function semanticProfile() { return { profileVersion:'3.0', target:'platform-format-registry', formats:Object.keys(PLATFORM_FORMATS), activeFormat:'v2', aliases:FIELD_ALIASES, fields:{ title:{canonical:'title',formats:{v1:'title',v2:'name'},type:'string'}, mainPrompt:{canonical:'ppt',formats:{v1:'ppt',v2:'pre_prompt'},type:'string'}, prefix:{canonical:'ptx',type:'string'}, suffix:{canonical:'post_text',type:'string'}, opening:{canonical:'opening_statement',type:'string'}, worldbook:{canonical:'wb',formats:{v1:'wb',v2:'lore_bk'},type:'array'}, intro:{canonical:'desc',type:'string'}, css:{canonical:'built_in_css',type:'string'}, regex:{canonical:'rgx_rep',type:'array'}, variableTemplate:{canonical:'ai_variable_tmpl',type:'string'}, variablePrompt:{canonical:'ai_v_prompt',formats:{v1:'ai_v_prompt',v2:'ai_variable_prompt'},type:'string'}, variableSchema:{canonical:'ai_v_json',type:'string'}, panelEnabled:{canonical:'panel',formats:{v1:'ext.ai_variable_enabled',v2:'extend.ai_variable_enabled'},type:'boolean'}}, enums:{worldbook:{AND:1,OR:2,REGEX:3,key_region:{USER:2,AI:4,BOTH:6},value_region:{SYSTEM:1,PRE:2,SUFFIX:4}},regex:{scope:{USER:1,AI:2,GLOBAL:10}}}, unresolved:['lore_bk 元素内部结构未取得样本','正则执行器 flags/时机未确认','v2 各数值枚举语义未确认'], note:'平台导出字段名会漂移：读入按别名兼容，导出按 PLATFORM_FORMATS 指定格式生成。' }; }

/** 读取各部分的阶段 JSON（取已绑定文件里的 .json）。 */
export function readPartJsons(out, state) {
  const files = {};
  for (const p of PARTS) for (const f of state.parts[p].files || []) { files[p] = files[p] || []; files[p].push(f.path); }
  const one = (p) => {
    const f = (files[p] || []).find((x) => x.endsWith('.json'));
    return f ? JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')) : {};
  };
  return { writing: one('writing'), profile: one('profile'), chat: one('chat'), variables: one('variables') };
}

/** 把四部分阶段 JSON 归一成卡片数据；缺的部分留空占位。传 only 时只取列出的部分。 */
export function buildCardData(out, state, opts = {}) {
  const parts = readPartJsons(out, state);
  const only = Array.isArray(opts.only) ? new Set(opts.only) : null;
  const pick = (p) => (only && !only.has(p) ? {} : parts[p] || {});
  const w = pick('writing'), d = pick('profile'), c = pick('chat'), v = pick('variables');
  // 背景图只做透传：用户若给了已填 URL 的平台导出件，组装时保留原值，不改成空。
  const bg = {};
  for (const p of ['writing', 'profile', 'chat', 'variables']) {
    if (only && !only.has(p)) continue;
    for (const [k, val] of Object.entries(pickBackground(parts[p]))) if (!bg[k]) bg[k] = val;
  }
  return { title: w.title || state.title || path.basename(out), summary: w.summary || '', ppt: w.ppt || '', ptx: w.ptx || '', post_text: w.post_text || '', opening_statement: w.opening_statement || '', wb: Array.isArray(w.wb) ? w.wb : [], desc: d.desc || '', built_in_css: c.built_in_css || '', rgx_rep: Array.isArray(c.rgx_rep) ? c.rgx_rep : [], ai_variable_tmpl: v.ai_variable_tmpl || '', ai_v_prompt: v.ai_v_prompt || '', ai_v_json: v.ai_v_json || '', bg_img: bg.bg_img || '', mobile_bg: bg.mobile_bg || '', ext: { ai_variable_enabled: v.ext?.ai_variable_enabled === true } };
}

/** 当前可并入的部分：已交付待验证或已 PASS，且有阶段 JSON。 */
export function mergeableParts(state) {
  const included = []; const missing = []; const stale = [];
  for (const p of PARTS) {
    const st = state.parts[p];
    const files = (st.files || []).map((f) => f.path);
    const hasStage = files.some((f) => f.endsWith('.json'));
    if (['awaiting_user_validation', 'pass'].includes(st.status) && hasStage) included.push(p);
    else if (st.status === 'stale') stale.push(p);
    else missing.push(p);
  }
  return { included, missing, stale };
}

/**
 * 增量组装：把当前已交付的部分合成一整份卡，覆盖写 card.json。
 * 平台导入是整卡覆盖，所以恢复全卡只能导入这份累计文件；单部分导入件只用于单独测试。
 */
export function mergeParts(out, opts = {}) {
  const format = String(opts.format || 'v2');
  if (!PLATFORM_FORMATS[format]) throw new Error(`未知平台格式：${format}（可选 ${Object.keys(PLATFORM_FORMATS).join(' / ')}）`);
  const state = readState(out);
  if (!state) throw new Error('请先执行 start');
  const { included, missing, stale } = mergeableParts(state);
  if (!included.length) throw new Error('还没有可组装的部分：先 deliver 至少一个部分');
  const platform = toPlatform(buildCardData(out, state, { only: included }), format);
  atomicWrite(path.join(out, 'card.json'), JSON.stringify(platform, null, 2));
  const bytes = fs.statSync(path.join(out, 'card.json')).size;
  state.merged = { at: new Date().toISOString(), file: 'card.json', format, parts: included, missing, stale, bytes };
  // card.json 被累计件覆写了：之前 assemble 产出的 final 已不代表当前文件，标记取代关系。
  const supersededFinal = state.final && !state.final.supersededAt ? { ...state.final } : null;
  if (state.final) {
    state.final.supersededAt = state.merged.at;
    state.final.supersededBy = String(opts.by || 'merge');
  }
  state.updatedAt = new Date().toISOString();
  writeState(out, state);
  const notes = [];
  if (missing.length) notes.push(`未交付：${missing.map((p) => PART_NAMES[p]).join('、')}（这些字段在 card.json 里为空占位）`);
  if (stale.length) notes.push(`已过期未并入：${stale.map((p) => PART_NAMES[p]).join('、')}，需重新 deliver 后才会合进来`);
  if (supersededFinal) notes.push(`card.json 已刷新，之前 assemble 的最终件（${supersededFinal.playable ? '可玩版本' : '完整版'}）被取代；需要以当前内容为准时重新 assemble。`);
  return { format, file: 'card.json', bytes, parts: included, missing, stale, supersededFinal: Boolean(supersededFinal), notes };
}

export function assemble(out, opts = {}) {
 const format = String(opts.format || 'v2');
 if (!PLATFORM_FORMATS[format]) throw new Error(`未知平台格式：${format}（可选 ${Object.keys(PLATFORM_FORMATS).join(' / ')}）`);
 const state=readState(out); if (!state) throw new Error('找不到作品状态');
 const notPlayable = PLAYABLE_PARTS.filter((p) => state.parts[p].status !== 'pass');
 if (notPlayable.length) throw new Error(`无法组装：${notPlayable.map((p) => PART_NAMES[p]).join('、')} 尚未取得当前版本用户 PASS（前三部分是可玩版本的最低要求）`);
 for (const part of PARTS) {
   if (state.parts[part]?.status !== 'pass') continue;
   const drifted = changedDependencies(state, part);
   if (drifted.length) throw new Error(`无法组装：${PART_NAMES[part]}基于旧版上游（${drifted.map((d) => PART_NAMES[d] || d).join('、')}），请重新交付并确认该部分。`);
 }
 const panelReady = state.parts.variables.status === 'pass';
 const useParts = panelReady ? [...PLAYABLE_PARTS, 'variables'] : [...PLAYABLE_PARTS];
 const data = buildCardData(out, state, { only: useParts });
 const lint=lintCard(data,{requireMainPrompt:true}); if(lint.some(x=>x.severity==='error')) throw new Error(`组装校验失败：${lint.map(x=>x.message).join('；')}`);
 const platform=toPlatform(data, format);
 const roundTrip=JSON.parse(JSON.stringify(platform)); if(JSON.stringify(roundTrip)!==JSON.stringify(platform)) throw new Error('JSON 语义往返失败');
 atomicWrite(path.join(out,'card.json'),JSON.stringify(platform,null,2));
 const wbNote = format==='v2' && data.wb.length ? `\n- 世界书：${data.wb.length} 条经 fengyue.ai 导入实测通过（2026-11-05），运行时触发效果仍需用户在平台实际对话验证。` : '';
 const panelNote = panelReady
  ? '\n- 变量面板：已并入（第四部分 PASS）。面板按钮与浮动入口的外观归第三部分 built_in_css；要改这些外观，改第三部分 CSS 后需重新验证，不要写进面板模板。'
  : '\n- 变量面板：本次未并入（第四部分未完成或未 PASS）——这份是「可玩版本」，面板相关字段为空占位。要做拓展功能，再交付第四部分，然后重新 assemble。\n- 变量面板按钮与浮动入口的外观属于第三部分 built_in_css；之后做面板照样不要把这些样式写进模板，要改就回第三部分改 CSS 并重新验证。';
 const bgNote = (data.bg_img || data.mobile_bg)
  ? `\n- 背景图：沿用来源里已填的 URL（电脑 ${data.bg_img ? '有' : '空'} / 手机 ${data.mobile_bg ? '有' : '空'}），组装不改写。`
   : '\n- 背景图：bg_img / mobile_bg 为空占位（插件不产出背景图）。请在平台导入并保存后，在作品设置里填写电脑端与手机端背景图；之后如再导入本卡，会被这里重新覆盖为空。';
 const summaryNote = data.summary
  ? `\n- 简介（可选）：已写入 sum_info（${data.summary.length} 字）。`
  : '\n- 简介（可选）：未填写。可问玩家一次是否需要代写；不写不影响导入。';
 const facadeNote = '\n- 发布前平台设置（插件不代填，需作者自己确认）：名称、简介、标签（含 R18G 分级）、封面、语言、作品面向群体、背景图、BGM、开场白。';
  const report=`# RP 卡组装报告\n\n- 流程版本：${FLOW_VERSION}\n- 导出格式：${format}（${PLATFORM_FORMATS[format].label}）\n- 版本形态：${panelReady ? '完整版（含变量面板）' : '可玩版本（前三个部分，未含变量面板）'}\n- 字段归属：writing→title/summary/ppt/ptx/post_text/opening_statement/wb；profile→desc；chat→built_in_css/rgx_rep；variables→ai_variable_tmpl/ai_v_prompt/ai_v_json/panel。\n- 已并入部分：${useParts.map((p) => PART_NAMES[p]).join('、')}（均为当前版本明确用户 PASS，${new Date().toISOString()}）${panelNote}\n- 世界书：${data.wb.length} 条，正文与触发配置同时保留。${wbNote}${bgNote}${summaryNote}${facadeNote}\n- 本地校验：阶段 JSON 类型、字段归属、世界书/正则诊断、聊天页 CSS 诊断、格式映射、JSON 往返已执行。\n- 限制：平台导入与保存可由用户自行操作，也可在用户明确要求时由助手按《平台导入与保存》协助并刷新核对；各部分的实际试玩效果、正则执行时机、变量与面板表现仍以用户在平台实测确认的 PASS 为准，本文件不冒充平台 PASS。\n`;
 atomicWrite(path.join(out,'build-report.md'),report);
 state.final={card:'card.json',report:'build-report.md',format,playable:!panelReady,parts:useParts,digest:sha256(JSON.stringify(platform)),fieldOwnership:{writing:['title','summary','ppt','ptx','post_text','opening_statement','wb'],profile:['desc'],chat:['built_in_css','rgx_rep'],variables:['ai_variable_tmpl','ai_v_prompt','ai_v_json','panel']}};
 state.updatedAt=new Date().toISOString(); writeState(out,state);
 return { format, card:platform, report, playable: !panelReady, parts: useParts };
}
