/**
 * 卡资料处理任务的工具守卫规则（纯逻辑，不依赖 DSH 运行时，便于单测）。
 *
 * 目标不是禁止 AI 写代码，而是：当任务已经有标准业务工具（card_review / card_build /
 * card_library）时，阻止它用内联代码或未登记的临时脚本另起一套实现。
 *
 * 规则只在「受保护任务」标记存在时生效（由 index.js 读标记文件后调用），
 * 未标记时 evaluateToolCall 不会被调用，其他任务不受影响。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 可执行脚本后缀：write 阶段据此识别「新建替代脚本」。 */
export const SCRIPT_SUFFIX = /\.(?:mjs|cjs|js|py|ps1)$/i;

const INLINE_RUNTIMES = new Set(['node', 'nodejs', 'python', 'python3', 'py', 'deno', 'bun', 'tsx', 'ts-node']);
const SHELL_RUNTIMES = new Set(['pwsh', 'powershell']);
const PACKAGE_RUNNERS = new Set(['npx', 'pnpx', 'yarn', 'npm', 'pnpm']);

export const STANDARD_TOOLS_HINT =
  '标准业务工具：card_review（读卡 / 审计 / 改写）、card_build（写卡四部分）、card_library（资料库）。';

/** 读取白名单文件；失败返回空表（宁可少放行，不放行未登记脚本）。 */
export function loadAllowlist(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(raw && raw.scripts) ? raw.scripts.map((s) => String(s)) : [];
  } catch {
    return [];
  }
}

function resolvePath(token, baseDir) {
  const cleaned = String(token).replace(/^["']|["']$/g, '');
  const abs = path.isAbsolute(cleaned) ? cleaned : path.resolve(baseDir, cleaned);
  try {
    return fs.realpathSync(abs);
  } catch {
    return path.resolve(abs);
  }
}

/** 把白名单里的相对路径解析成绝对/真实路径集合。 */
export function resolveAllowlist(scripts, baseDir) {
  const set = new Set();
  for (const s of Array.isArray(scripts) ? scripts : []) set.add(resolvePath(s, baseDir));
  return set;
}

function tokenize(segment) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(segment)) !== null) out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  return out;
}

function segments(command) {
  return String(command || '').split(/[;&|\n]+/);
}

const SKIP_LEADING = new Set(['&', 'call', 'sudo', 'env', 'start']);

/** 找出一段里真正被执行的命令词（跳过前置赋值、call、start 等）。 */
function commandWord(tokens) {
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (SKIP_LEADING.has(t.toLowerCase())) { i += 1; continue; }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) { i += 1; continue; }
    return i;
  }
  return -1;
}

function basenameOf(word) {
  const cleaned = String(word).replace(/^["']|["']$/g, '').replace(/\.(?:exe|cmd|bat)$/i, '');
  return path.basename(cleaned).toLowerCase();
}

function flagName(token) {
  return token.startsWith('-') ? token.replace(/^-+/, '').toLowerCase() : '';
}

function inlineDenial(runtime) {
  return `拒绝执行：卡资料处理任务不允许用内联代码（${runtime} -e / -c 等）替代标准工具。${STANDARD_TOOLS_HINT}请用 card_review ingest 读取导出件，不要自行解析 JSON。`;
}

function scriptDenial(token) {
  return `拒绝执行：脚本 ${token} 不是登记的脚本入口。卡资料处理任务只允许已登记脚本（见 lib/guard-allowlist.json）与标准业务工具；${STANDARD_TOOLS_HINT}`;
}

/**
 * 判断一条 shell 命令是否违反受保护任务规则。
 * @returns 拒绝理由字符串；undefined 表示放行。
 */
export function evaluateCommand(command, options = {}) {
  const allowlist = options.allowlist instanceof Set ? options.allowlist : resolveAllowlist(options.allowlist || [], options.baseDir || process.cwd());
  const baseDir = options.baseDir || process.cwd();

  for (const segment of segments(command)) {
    const tokens = tokenize(segment).filter((t) => t !== '');
    if (!tokens.length) continue;
    const idx = commandWord(tokens);
    if (idx < 0) continue;
    const runtime = basenameOf(tokens[idx]);
    const rest = tokens.slice(idx + 1);

    if (SHELL_RUNTIMES.has(runtime)) {
      const inline = rest.some((t) => flagName(t) === 'c' || flagName(t) === 'command');
      if (inline) return `拒绝执行：不允许用 ${runtime} -Command / -c 嵌套执行内联脚本。${STANDARD_TOOLS_HINT}`;
      continue;
    }

    if (PACKAGE_RUNNERS.has(runtime)) {
      const first = rest.findIndex((t) => !t.startsWith('-'));
      const sub = first >= 0 ? rest[first] : '';
      const next = first >= 0 ? rest[first + 1] : '';
      const isTestEntry = sub === 'test' || sub === 't' || (sub === 'run' && /^test/i.test(next || ''));
      if (isTestEntry) continue;
      return `拒绝执行：卡资料处理任务不允许通过 ${runtime} 临时拉取或执行代码。${STANDARD_TOOLS_HINT}`;
    }

    if (!INLINE_RUNTIMES.has(runtime)) continue;

    if (runtime === 'node' || runtime === 'nodejs') {
      if (rest.some((t) => ['e', 'eval', 'p', 'print'].includes(flagName(t)))) return inlineDenial(runtime);
    }
    if (runtime === 'python' || runtime === 'python3' || runtime === 'py') {
      if (rest.some((t) => flagName(t) === 'c' || t === '-')) return inlineDenial(runtime);
    }

    // 脚本参数：跳过以 - 开头的开关，其余按「脚本路径」判定是否已登记。
    for (const token of rest) {
      if (token.startsWith('-')) continue;
      const looksLikeScript = SCRIPT_SUFFIX.test(token) || fs.existsSync(resolvePath(token, baseDir));
      if (!looksLikeScript) continue;
      const resolved = resolvePath(token, baseDir);
      if (!allowlist.has(resolved)) return scriptDenial(token);
    }
  }
  return undefined;
}

/**
 * write 阶段：受保护任务中禁止创建新的可执行脚本文件。
 * 已存在的脚本允许编辑（执行仍受命令白名单约束）。
 */
export function evaluateWrite(filePath, options = {}) {
  const p = String(filePath || '');
  if (!p || !SCRIPT_SUFFIX.test(p)) return undefined;
  const resolved = resolvePath(p, options.baseDir || process.cwd());
  if (fs.existsSync(resolved)) return undefined;
  return `拒绝创建新的可执行脚本：${p}。卡资料处理任务不允许创建替代脚本；${STANDARD_TOOLS_HINT}`;
}

/** 统一入口：按工具名分派。返回 undefined 表示放行。 */
export function evaluateToolCall(exec, options = {}) {
  const name = exec && exec.name;
  const args = (exec && exec.arguments) || {};
  if (name === 'pwsh' || name === 'bash') return evaluateCommand(args.command, options);
  if (name === 'write') return evaluateWrite(args.file_path, options);
  return undefined;
}
