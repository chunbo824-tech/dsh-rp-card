/**
 * 卡资料处理任务的工具守卫规则（纯逻辑，不依赖 DSH 运行时，便于单测）。
 *
 * 目标不是禁止 AI 写代码，而是：当任务已经有标准业务工具（card_review / card_build /
 * card_library）时，阻止它用内联代码或未登记的临时脚本另起一套实现。
 *
 * 规则只在「受保护任务」标记存在时生效（由 index.js 读标记文件后调用），
 * 未标记时 evaluateToolCall 不会被调用，其他任务不受影响。
 *
 * 规则已冻结（2026-12-05）。改动前先重跑观察矩阵（A/B/E/D）与全量回归；
 * 新增规则必须同时补正/负向单测，且不能在未观察的情况下替换现有判据。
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

/** 平台导出件：作品-…json / 全局配置-…json，属「受保护原始导出数据」。 */
export const PROTECTED_EXPORT = /(?:作品|全局配置)-[^\s"'`\\/]*\.json/i;
const READ_CONTENT = /\bGet-Content\b|\bReadAllText\b|\bReadAllBytes\b|\bReadAllLines\b/i;
const JSON_PARSE = /\bConvertFrom-\s?Json\b|\bJsonConvert\b|System\.Text\.Json|Newtonsoft/i;
const HEREDOC = /@['"]\s*\r?\n/;
const WRITE_PRIMITIVE = /\b(?:Set-Content|Out-File|Add-Content|WriteAllText|WriteAllLines)\b/i;
const HAS_RUNTIME = /\b(?:node|nodejs|python|python3|py|tsx|deno|bun)\b/i;
const SCRIPT_TARGET = /\.(?:mjs|cjs|js|py|ps1)\b/i;
const DYNAMIC_EVAL = /\bInvoke-Expression\b|\biex\b/i;
const VARIABLE_REF = /^\$(?:\{[^}]+\}|[A-Za-z_][\w:]*)/;
const PROCESS_STARTERS = new Set(['start-process', 'start']);
const EXECUTABLE_NAMES = new Set([...INLINE_RUNTIMES, 'pwsh', 'powershell', 'cmd']);

function dynamicDenial(what) {
  return `拒绝执行：卡资料处理任务不允许动态执行${what ? `（${what}）` : ''}。${STANDARD_TOOLS_HINT}需要跑脚本请写具体路径并使用已登记入口；读卡请用 card_review。`;
}

function protectedDataDenial() {
  return `拒绝执行：卡资料处理任务不允许用 PowerShell 直接读取并解析平台导出件（受保护原始数据）。${STANDARD_TOOLS_HINT}请用 card_review ingest 读入后再 audit，不要自己 ConvertFrom-Json 整卡。`;
}

function heredocDenial() {
  return `拒绝执行：卡资料处理任务不允许用 here-string 生成临时脚本再执行。${STANDARD_TOOLS_HINT}需要读卡请用 card_review；普通报告请写成 .md/.json 且不要交给 node/python 执行。`;
}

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

/** 段首是 PowerShell 变量赋值（$x = … / $x=…）：整段按赋值处理，不当作命令执行。 */
function isAssignmentStart(tokens) {
  const first = tokens[0];
  if (!first || !VARIABLE_REF.test(first)) return false;
  return tokens[1] === '=' || /=$/.test(first);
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
  const whole = String(command || '');

  // P1：受保护导出件 + 读取 + JSON 解析，三者出现在同一条命令里即拒绝。
  // 实测 A 场景的 5 次自解析都是「同一条命令内读完再解析」，不需要跨调用状态。
  if (PROTECTED_EXPORT.test(whole) && READ_CONTENT.test(whole) && JSON_PARSE.test(whole)) return protectedDataDenial();

  // P2：here-string 生成临时脚本（写文件 or 同条命令内交给运行时执行）。
  if (HEREDOC.test(whole) && WRITE_PRIMITIVE.test(whole) && (HAS_RUNTIME.test(whole) || SCRIPT_TARGET.test(whole))) return heredocDenial();

  // P3：动态求值（Invoke-Expression / iex）本身就是把字符串当代码跑。
  if (DYNAMIC_EVAL.test(whole)) return dynamicDenial('Invoke-Expression');

  // P3：调用运算符接变量（& $exe / . $script）。& 和 | 都被 segments() 当分隔符，
  // 所以这里对整条命令判断，而不是逐段判断。
  if (/(^|[^&])&(?!&)\s*\$/.test(whole) || /(^|\s)\.\s+\$/.test(whole)) return dynamicDenial('& $var');

  for (const segment of segments(whole)) {
    const tokens = tokenize(segment).filter((t) => t !== '');
    if (!tokens.length) continue;
    if (isAssignmentStart(tokens)) continue;
    // P3：调用运算符接变量（& $exe / . $script）——裸变量只是表达式，不算执行
    if ((tokens[0] === '&' || tokens[0] === '.') && tokens[1] && VARIABLE_REF.test(tokens[1])) {
      return dynamicDenial(`& ${tokens[1]}`);
    }
    const idx = commandWord(tokens);
    if (idx < 0) continue;
    const word = tokens[idx];
    const runtime = basenameOf(word);
    const rest = tokens.slice(idx + 1);

    // P3：Start-Process 拉起运行时或变量指向的程序
    if (PROCESS_STARTERS.has(runtime)) {
      const target = rest.find((t) => !t.startsWith('-'));
      if (!target) continue;
      const targetName = basenameOf(target);
      if (VARIABLE_REF.test(target) || EXECUTABLE_NAMES.has(targetName) || SCRIPT_SUFFIX.test(target)) {
        return dynamicDenial(`Start-Process ${target}`);
      }
      continue;
    }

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
      // P3：node $var / python $var —— 变量间接执行，路径不可静态校验
      if (VARIABLE_REF.test(token)) return dynamicDenial(`${runtime} ${token}`);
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

/** 把拒绝理由映射成稳定规则码，供日志与统计使用。 */
export function ruleCodeOf(reason) {
  if (!reason) return null;
  if (/内联代码/.test(reason)) return 'inline_script';
  if (/不是登记的脚本/.test(reason)) return 'unregistered_script';
  if (/创建新的可执行脚本/.test(reason)) return 'new_script';
  if (/临时拉取/.test(reason)) return 'package_runner';
  if (/嵌套执行内联脚本/.test(reason)) return 'nested_shell';
  if (/受保护原始数据/.test(reason)) return 'protected_parse';
  if (/here-string/.test(reason)) return 'heredoc_script';
  if (/动态执行/.test(reason)) return 'dynamic_exec';
  return 'other';
}

/** 统一入口：按工具名分派。返回 undefined 表示放行。 */
export function evaluateToolCall(exec, options = {}) {
  const name = exec && exec.name;
  const args = (exec && exec.arguments) || {};
  if (name === 'pwsh' || name === 'bash') return evaluateCommand(args.command, options);
  if (name === 'write') return evaluateWrite(args.file_path, options);
  return undefined;
}
