/**
 * test-harness/three-way.mjs
 *
 * 三路注入的最小实现（纯函数，无 IO）。
 *
 * 目标：模拟目标平台的世界书注入与扫描语义：
 *   - value_region 1 → 系统提示词（主提示词之后）
 *   - value_region 2 → 前置词（用户消息最前）
 *   - value_region 4 → 后置词（用户消息最后）
 *   - 前置词 + 玩家输入 + 后置词 都算“用户输入”，参与 key_region=2 的扫描
 *   - key_region 4 只扫上一条 AI 输出
 *   - key_region 6 两侧任一命中
 *   - 注入值不参与同轮二次扫描（无递归）
 *
 * 不模拟：depth / probability / sort 的真实平台行为（见 unsimulated）。
 */

import { testGoRegex } from './re2.js';

export const KEY_REGION = Object.freeze({ USER: 2, AI: 4 });
export const VALUE_REGION = Object.freeze({ PROMPT: 1, PRE: 2, POST: 4 });

/** 归一化一条世界书条目（同时接受 snake_case 与平台导出的 camelCase）。 */
export function normalizeEntry(entry = {}) {
  return {
    ...entry,
    enable: entry.enable !== false && entry.enabled !== false,
    key: String(entry.key ?? ''),
    key_region: Number(entry.key_region ?? entry.keyRegion ?? 6),
    value_region: Number(entry.value_region ?? entry.valueRegion ?? 1),
    match_type: Number(entry.match_type ?? entry.matchType ?? 3),
    sort: Number(entry.sort ?? 0),
    value: String(entry.value ?? ''),
  };
}

/** 按 @wb@ 切词；去掉 _or_/_and_ 前缀。 */
function tokens(key) {
  return String(key)
    .replace(/^_(?:or|and)_/, '')
    .split('@wb@')
    .filter((s) => s.length > 0);
}

/**
 * 单个条目对一段文本的匹配。
 * 优先看 key 前缀；没有前缀时按 match_type 解释：
 *   3=正则，2=OR，1=AND。
 */
export function matchText(entry, text) {
  const key = String(entry.key ?? '');
  const t = String(text ?? '');
  if (!key) return false;

  if (key.startsWith('_or_')) {
    const ks = tokens(key);
    return ks.length > 0 && ks.some((k) => t.includes(k));
  }
  if (key.startsWith('_and_')) {
    const ks = tokens(key);
    return ks.length > 0 && ks.every((k) => t.includes(k));
  }
  if (entry.match_type === 3) {
    return testGoRegex(key, t).matched;
  }
  if (entry.match_type === 2) {
    const ks = tokens(key);
    return ks.length > 0 ? ks.some((k) => t.includes(k)) : t.includes(key);
  }
  if (entry.match_type === 1) {
    const ks = tokens(key);
    return ks.length > 0 ? ks.every((k) => t.includes(k)) : t.includes(key);
  }
  return t.includes(key);
}

/**
 * 组装一轮：
 *   system = ppt + value_region(1) 命中条目
 *   user   = 前置块 + 玩家输入 + 后置块
 *   前置块 = 世界书 pre 条目（value_region 2）在前，ptx 在后
 *   后置块 = post_text 在前，世界书 post 条目（value_region 4）在后
 *
 * 扫描文本：
 *   user = ptx + 玩家输入 + post_text（卡字段本身，不含本轮注入值 → 无递归）
 *   ai   = lastAiOutput
 */
export function buildTurn({
  card = {},
  playerInput = '',
  lastAiOutput = '',
  history = [],
  windowTurns = 5,
} = {}) {
  const wb = (Array.isArray(card.wb) ? card.wb : []).map(normalizeEntry).filter((e) => e.enable);
  const ppt = String(card.ppt ?? '');
  const ptx = String(card.ptx ?? '');
  const post = String(card.post_text ?? '');

  const userScan = [ptx, playerInput, post].filter(Boolean).join('\n\n');

  // 多轮窗口：最近 windowTurns 条 AI 输出。history 可传 [{role:'assistant',content}] 或字符串数组。
  const aiMessages = (Array.isArray(history) ? history : [])
    .filter((m) => typeof m === 'string' || (m && m.role === 'assistant'))
    .map((m) => (typeof m === 'string' ? m : String(m.content ?? '')));
  const last = aiMessages[aiMessages.length - 1];
  if (lastAiOutput && lastAiOutput !== last) aiMessages.push(String(lastAiOutput));
  const limit = Math.max(1, Number(windowTurns) || 1);
  const aiWindowMessages = aiMessages.slice(-limit);
  const aiScan = aiWindowMessages.join('\n');

  const regexWarnings = [];
  for (const entry of wb) {
    if (entry.match_type !== 3) continue;
    const probe = testGoRegex(entry.key, '');
    if (!probe.ok) regexWarnings.push({ id: entry.id, key: entry.key, error: probe.error });
  }

  const hits = [];
  for (const entry of wb) {
    const matchedUser = Boolean(entry.key_region & KEY_REGION.USER) && matchText(entry, userScan);
    const matchedAi = Boolean(entry.key_region & KEY_REGION.AI) && aiScan.length > 0 && matchText(entry, aiScan);
    if (!matchedUser && !matchedAi) continue;
    hits.push({ entry, matchedUser, matchedAi, routes: entry.value_region });
  }

  const pick = (bit) => hits.filter((h) => h.routes & bit).map((h) => h.entry.value).filter(Boolean);
  const promptEntries = pick(VALUE_REGION.PROMPT);
  const preEntries = pick(VALUE_REGION.PRE);
  const postEntries = pick(VALUE_REGION.POST);

  const system = [ppt, ...promptEntries].filter(Boolean).join('\n\n');
  const preBlock = [...preEntries, ptx].filter(Boolean).join('\n\n');
  const postBlock = [post, ...postEntries].filter(Boolean).join('\n\n');
  const user = [preBlock, playerInput, postBlock].filter(Boolean).join('\n\n');

  return {
    system,
    user,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    blocks: { pre: preBlock, post: postBlock, promptEntries, preEntries, postEntries },
    hits,
    regexWarnings,
    scans: { user: userScan, ai: aiScan, aiMessages: aiWindowMessages },
    window: { turns: limit, messages: aiWindowMessages.length },
    unsimulated: ['depth', 'probability', 'sort-order'],
    notes: [
      'user 扫描 = ptx + 玩家输入 + post_text；注入的世界书 pre/post 值不再参与同轮扫描（无递归）。',
      'value_region 按位注入：1=系统提示词，2=前置词，4=后置词；组合位分别注入。',
      'pre 块：世界书 pre 条目在前、ptx 在后；post 块：post_text 在前、世界书 post 条目在后（按 docs/1 的 sort 提示）。',
      'AI 侧扫描 = 最近 windowTurns 条 AI 输出；depth / probability / sort 的真实平台行为未模拟。',
      '匹配优先看 key 前缀（_or_/_and_）；无前缀时按 match_type：3=正则，2=OR，1=AND。',
    ],
  };
}

/** 首次调用子智能体时用的种子文本（后续轮用 formatTurn 发送新的 system+user）。 */
export function formatSubagentSeed(built) {
  return [
    '你是在模拟目标平台的 AI。只输出 AI 回复，不解释。',
    '每轮我会给你 [系统] 和 [平台用户消息]；[系统] 是本轮最新系统提示，可能随世界书变化。',
    '[测试指令] 是测试操作，不是玩家输入。',
    '',
    formatTurn(built),
  ].join('\n');
}

/**
 * 每一轮发给子智能体的完整材料：本轮 system + 本轮 user。
 *
 * 为什么要带 system：value_region=1 的世界书命中会改变系统提示，
 * 只发玩家输入会让子智能体停留在旧 system。
 */
export function formatTurn(built) {
  return [
    '[系统]',
    String(built?.system ?? ''),
    '',
    '[平台用户消息]',
    String(built?.user ?? ''),
  ].join('\n');
}

/** 兼容旧名：每一轮都发完整 system+user，而不是只发玩家输入。 */
export const formatPlayerTurn = formatTurn;
