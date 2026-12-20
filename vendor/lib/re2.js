/**
 * cardtest/re2.mjs
 *
 * 按 2026-11-30 平台实测结果（评审文档 12.7 / 12.8）做的 Go RE2 兼容层：
 *
 * 支持（实测命中）：
 *   基础字符/类、\d、+、*、{n,m}、^、$、\w、\s、\b、\B、\xHH、
 *   (?m)、(?i)、(?s)、(?U)、[[:alpha:]] 等 POSIX 类、
 *   \p{Han} / \pL / \p{L} / \p{Latin} / \p{Script=Latin}、
 *   (?P<name>...)、\Q...\E、\A、\z
 *
 * 不支持（实测不命中，必须拒绝，不能交给 JS 引擎“误命中”）：
 *   前瞻 (?=...)、负前瞻 (?!...)、后顾 (?<=...)、负后顾 (?<!...)、
 *   反向引用 \1、原子组 (?>...)、占有量词 *+ / ++ / ?+ / {n,m}+、
 *   条件 (?(...)...)、\Z、\C、\K、字符类交集 &&
 *
 * 翻译成 JS RegExp 后用于本地触发测试；它不是平台本体，只是尽量等价。
 */

const cache = new Map();

function bad(kind, error) {
  return { ok: false, kind, error };
}

function escapeLiteral(text) {
  return String(text).replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}

function translateProperty(name) {
  if (!name || name.startsWith('^')) return null;
  if (name.includes('=')) {
    if (name.startsWith('gc=')) return 'General_Category=' + name.slice(3);
    if (name.startsWith('Script=') || name.startsWith('General_Category=')) return name;
    return null;
  }
  if (/^[A-Z][a-z]?$/.test(name)) return name; // L / Lu / Nd / P ...
  return 'Script=' + name; // Han / Latin / Greek ...
}

/** 把 (?U) 的贪心/懒惰翻转做基础处理。 */
function applyUngreedy(source) {
  let out = '';
  let inClass = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];

    if (ch === '\\') {
      out += ch;
      if (i + 1 < source.length) out += source[(i += 1)];
      continue;
    }
    if (ch === '[') {
      inClass = true;
      out += ch;
      continue;
    }
    if (ch === ']' && inClass) {
      inClass = false;
      out += ch;
      continue;
    }
    if (inClass) {
      out += ch;
      continue;
    }

    if (ch === '*' || ch === '+') {
      out += ch;
      if (source[i + 1] === '?') i += 1;
      else out += '?';
      continue;
    }

    if (ch === '?') {
      const prev = out[out.length - 1];
      const isQuantifier = prev && prev !== '(' && prev !== '|' && prev !== '^';
      out += ch;
      if (isQuantifier) {
        if (source[i + 1] === '?') i += 1;
        else out += '?';
      }
      continue;
    }

    if (ch === '{') {
      const prev = out[out.length - 1];
      const isQuantifier = prev && prev !== '(' && prev !== '|' && prev !== '^';
      if (isQuantifier) {
        const end = source.indexOf('}', i + 1);
        if (end !== -1 && /^\d+(?:,\d*)?$/.test(source.slice(i + 1, end))) {
          out += source.slice(i, end + 1);
          if (source[end + 1] === '?') i = end + 1;
          else {
            out += '?';
            i = end;
          }
          continue;
        }
      }
      out += ch;
      continue;
    }

    out += ch;
  }

  return out;
}

/** Go $（无 m）是文本末尾；JS $ 会匹配末尾换行前，所以换成绝对末尾断言。 */
function translateDollar(source) {
  let out = '';
  let inClass = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\\') {
      out += ch;
      if (i + 1 < source.length) out += source[(i += 1)];
      continue;
    }
    if (ch === '[') inClass = true;
    if (ch === ']' && inClass) inClass = false;
    if (ch === '$' && !inClass) out += '(?![\\s\\S])';
    else out += ch;
  }

  return out;
}

/** 拒绝用户写的 JS 扩展；这些在平台上实测不命中。 */
function rejectUnsupported(source) {
  if (/\(\?=/.test(source)) return '不支持前瞻 (?=...)（平台实测不命中）';
  if (/\(\?!/.test(source)) return '不支持负前瞻 (?!...)（平台实测不命中）';
  if (/\(\?<=/.test(source)) return '不支持后顾 (?<=...)（平台实测不命中）';
  if (/\(\?<!/.test(source)) return '不支持负后顾 (?<!...)（平台实测不命中）';
  if (/\(\?P=/.test(source)) return '不支持命名反向引用 (?P=... )';
  if (/\(\?>/.test(source)) return '不支持原子组 (?>...)（平台实测不命中）';
  if (/\(\?\(/.test(source)) return '不支持条件组 (?(...)...)（平台实测不命中）';
  if (/\\[ZCK]/.test(source)) return '不支持 \\Z / \\C / \\K（平台实测不命中）';

  // 反向引用 \1..\9
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] !== '\\') continue;
    const next = source[i + 1];
    if (next && next >= '1' && next <= '9') return '不支持反向引用 \\' + next;
    i += 1;
  }

  // 占有量词与类交集：扫一遍字符类内外
  let inClass = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      continue;
    }
    if (ch === ']' && inClass) {
      inClass = false;
      continue;
    }
    if (inClass) {
      if (ch === '&' && source[i + 1] === '&') return '不支持字符类交集 &&（平台实测不命中）';
      continue;
    }
    if ((ch === '*' || ch === '+' || ch === '?') && source[i + 1] === '+') {
      return '不支持占有量词 ' + ch + '+（平台实测不命中）';
    }
    if (ch === '}' && source[i + 1] === '+') return '不支持占有量词 {n,m}+（平台实测不命中）';
  }

  return null;
}

function compile(source) {
  if (!source) return bad('translation-gap', '空正则');

  let body = source;
  let needsUnicode = false;

  // \Q...\E 先变成字面量，避免后面的“不支持”检查误伤字面量里的符号。
  body = body.replace(/\\Q([\s\S]*?)(?:\\E|$)/g, (_, literal) => escapeLiteral(literal));

  const reject = rejectUnsupported(body);
  if (reject) return bad('platform-unsupported', reject);

  let flags = '';
  let ungreedy = false;
  let m;
  while ((m = /^\(\?([imsU]+)\)/.exec(body))) {
    for (const f of m[1]) {
      if (f === 'U') ungreedy = !ungreedy;
      else if (!flags.includes(f)) flags += f;
    }
    body = body.slice(m[0].length);
  }
  if (/\(\?[imsU]/.test(body)) return bad('translation-gap', '行内标志只能出现在开头（本兼容层不翻译中途/作用域标志）');

  body = body.replace(/\(\?P<([A-Za-z_][A-Za-z0-9_]*)>/g, '(?<$1>');

  const posix = {
    alpha: 'A-Za-z',
    digit: '0-9',
    alnum: 'A-Za-z0-9',
    upper: 'A-Z',
    lower: 'a-z',
    space: '\\t\\n\\v\\f\\r ',
    blank: '\\t ',
    word: '0-9A-Za-z_',
    xdigit: '0-9A-Fa-f',
    cntrl: '\\x00-\\x1F\\x7F',
    graph: '\\x21-\\x7E',
    print: '\\x20-\\x7E',
    punct: '!-\\/:-@\\[-`{-~',
  };
  body = body.replace(/\[:([a-z]+):\]/g, (match, name) => posix[name] ?? match);
  if (/\[:\^/.test(body)) return bad('translation-gap', 'POSIX 否定类未翻译');

  body = body.replace(/\\A/g, '(?<![\\s\\S])').replace(/\\z/g, '(?![\\s\\S])');

  let propertyGap = false;
  body = body.replace(/\\([pP])\{([^}]+)\}/g, (match, p, name) => {
    const translated = translateProperty(name);
    if (!translated) {
      propertyGap = true;
      return match;
    }
    needsUnicode = true;
    return '\\' + p + '{' + translated + '}';
  });
  body = body.replace(/\\([pP])([A-Za-z])/g, (match, p, name) => {
    needsUnicode = true;
    return '\\' + p + '{' + name + '}';
  });
  if (propertyGap) return bad('translation-gap', '未翻译的 Unicode 属性');

  if (!flags.includes('m')) body = translateDollar(body);
  if (ungreedy) body = applyUngreedy(body);

  const jsFlags = flags + (needsUnicode ? 'u' : '');
  try {
    const regex = new RegExp(body, jsFlags);
    return { ok: true, regex, translated: body, flags: jsFlags };
  } catch (error) {
    return bad('translation-gap', 'JS 编译失败：' + error.message);
  }
}

export function compileGoRegex(pattern) {
  const source = String(pattern ?? '');
  if (cache.has(source)) return cache.get(source);
  const result = compile(source);
  cache.set(source, result);
  return result;
}

export function testGoRegex(pattern, text) {
  const compiled = compileGoRegex(pattern);
  if (!compiled.ok) return { ok: false, kind: compiled.kind, matched: false, error: compiled.error };
  compiled.regex.lastIndex = 0;
  return {
    ok: true,
    matched: compiled.regex.test(String(text ?? '')),
    translated: compiled.translated,
    flags: compiled.flags,
  };
}
