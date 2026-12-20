import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { importCard, loadAliasTable } from './card-import.js';
import { buildTurn } from './trigger-engine.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.dirname(HERE);
const VIEWER_DIR = path.join(PLUGIN_DIR, 'viewer');
const KEY_NAME = 'RP_CARD_LOCAL_DEEPSEEK_KEY';
const MODEL = 'deepseek-chat';

function dshDir() {
  return process.env.RP_CARD_DSH_DIR || path.join(os.homedir(), '.dsh');
}

function configPath() {
  return path.join(dshDir(), 'rp-card-local-test.json');
}

function credentialsPath() {
  return path.join(dshDir(), '.credentials.yaml');
}

function siteDir() {
  return process.env.RP_CARD_SITE_DIR || 'D:\\rp-card\\site';
}

/** 首次允许保存后，把网站前端复制到稳定位置；已存在的文件不覆盖。 */
function ensureSavedSite() {
  const dir = siteDir();
  try {
    if (!process.env.RP_CARD_SITE_DIR && !fs.existsSync('D:\\')) {
      return { ok: false, dir, error: 'D 盘不存在' };
    }
    fs.mkdirSync(dir, { recursive: true });
    let copied = 0;
    for (const name of ['index.html', 'app.js', 'style.css']) {
      const src = path.join(VIEWER_DIR, name);
      const dst = path.join(dir, name);
      if (!fs.existsSync(dst)) {
        fs.copyFileSync(src, dst);
        copied += 1;
      }
    }
    return { ok: true, dir, copied };
  } catch (error) {
    return { ok: false, dir, error: error && error.message ? error.message : String(error) };
  }
}

/** 优先使用稳定保存的站点；没有才回退插件自带 viewer。 */
function siteFile(name) {
  const saved = path.join(siteDir(), name);
  return fs.existsSync(saved) ? saved : path.join(VIEWER_DIR, name);
}

export function readConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    return {
      version: 1,
      mode: data.mode || '',
      backend: data.backend || '',
      model: data.model || MODEL,
      consent: data.consent === 'granted' ? 'granted' : data.consent === 'session' ? 'session' : '',
      updatedAt: data.updatedAt || '',
    };
  } catch {
    return { version: 1, mode: '', backend: '', model: MODEL, consent: '', updatedAt: '' };
  }
}

export function writeConfig(patch = {}) {
  const next = { ...readConfig(), ...patch, updatedAt: new Date().toISOString() };
  fs.mkdirSync(dshDir(), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  return next;
}

function readCredential(name) {
  const fromEnv = process.env[name] || process.env.DEEPSEEK_API_KEY;
  if (fromEnv) return String(fromEnv).trim();
  try {
    const text = fs.readFileSync(credentialsPath(), 'utf8');
    const at = text.indexOf('\nrefs:');
    const section = at >= 0 ? text.slice(at) : text;
    const m = section.match(new RegExp(`^\\s*${name}:\\s*(\\S+)\\s*$`, 'm'));
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

function saveCredential(name, value) {
  const file = credentialsPath();
  fs.mkdirSync(dshDir(), { recursive: true });
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.${stamp}.bak`);
  } catch {
    // 备份失败不阻断保存
  }
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    text = '';
  }
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (!lines.some((l) => /^refs:\s*$/.test(l))) {
    if (lines.length && lines[lines.length - 1] !== '') lines.push('');
    lines.push('refs:');
  }
  const start = lines.findIndex((l) => /^refs:\s*$/.test(l)) + 1;
  let end = start;
  while (end < lines.length && (/^\s{2,}\S/.test(lines[end]) || lines[end] === '')) end += 1;
  let replaced = false;
  for (let i = start; i < end; i += 1) {
    if (new RegExp(`^\\s*${name}:`).test(lines[i])) {
      lines[i] = `  ${name}: ${value}`;
      replaced = true;
      break;
    }
  }
  if (!replaced) lines.splice(end, 0, `  ${name}: ${value}`);
  fs.writeFileSync(file, lines.join('\n').replace(/\n{3,}/g, '\n\n'), { encoding: 'utf8', mode: 0o600 });
}

export function keyStatus() {
  return { hasKey: Boolean(readCredential(KEY_NAME)) };
}

function loadCard(out, file) {
  const filePath = file ? path.resolve(out, String(file)) : path.join(out, 'card.json');
  if (!fs.existsSync(filePath)) {
    throw new Error(`找不到卡文件：${filePath}。本地测试需要 card.json 或 file 参数。`);
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const imported = importCard(raw, filePath, loadAliasTable());
  if (!imported.ok) {
    throw new Error(`卡字段不完整：缺少 ${imported.missing.join('、')}；本地测试需要 ppt / wb。`);
  }
  return imported.card;
}

function writeLive(livePath, state) {
  fs.mkdirSync(path.dirname(livePath), { recursive: true });
  fs.writeFileSync(
    livePath,
    JSON.stringify(
      {
        card: state.cardTitle,
        kind: 'local-test',
        mode: state.mode,
        backend: state.backend,
        updatedAt: new Date().toISOString(),
        ended: state.ended,
        turns: state.turns,
      },
      null,
      2,
    ),
    'utf8',
  );
}

function json(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 2_000_000) reject(new Error('请求体过大'));
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('JSON 解析失败'));
      }
    });
    req.on('error', reject);
  });
}

async function callDeepSeek({ apiEndpoint, key, model, messages }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  try {
    const response = await fetch(apiEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages, stream: false }),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`DeepSeek 返回 ${response.status}：${text.slice(0, 300)}`);
    }
    const data = JSON.parse(text);
    const content = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : '';
    if (!content) throw new Error('DeepSeek 返回为空');
    return content;
  } finally {
    clearTimeout(timer);
  }
}

export async function startLocalTest({
  out = process.cwd(),
  file = '',
  mode = '',
  backend = '',
  port = 0,
  apiEndpoint = '',
} = {}) {
  const initial = readConfig();
  const nextMode = mode || initial.mode || '';
  const nextBackend = backend || initial.backend || '';
  const state = {
    out,
    mode: nextMode,
    backend: nextBackend,
    card: null,
    cardTitle: '',
    turns: [],
    apiMessages: [],
    ended: false,
    consent: initial.consent || '',
    livePath: path.join(out, 'card-build', 'trigger-check', 'live.json'),
    waiters: new Set(),
    key: '',
    sitePath: siteDir(),
    siteSaved: false,
  };
  if (state.consent === 'granted') {
    const saved = ensureSavedSite();
    state.siteSaved = saved.ok;
  }
  if (nextMode || nextBackend) {
    // 未授权前只改内存，不写 ~/.dsh；授权由页面在建站后询问一次。
    state.mode = nextMode;
    state.backend = nextBackend;
    if (state.consent === 'granted') writeConfig({ mode: nextMode, backend: nextBackend });
  }

  if (nextBackend === 'api') {
    state.card = loadCard(out, file);
    state.cardTitle = state.card.title || '';
    state.key = readCredential(KEY_NAME);
    writeLive(state.livePath, state);
  }

  const server = http.createServer(async (req, res) => {
    // 只服务回环地址：拒绝非回环 Host（防 DNS rebinding），带 Origin 时必须与 Host 同源。
    const host = String(req.headers.host || '').toLowerCase();
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) {
      return json(res, 403, { ok: false, error: '只接受本机回环地址访问' });
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      let sameOrigin = false;
      try {
        const parsed = new URL(origin);
        sameOrigin = parsed.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(parsed.hostname) && parsed.host.toLowerCase() === host;
      } catch {
        sameOrigin = false;
      }
      if (!sameOrigin) return json(res, 403, { ok: false, error: '只接受同源请求' });
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;

    try {
      if (p === '/api/config') {
        return json(res, 200, {
          ok: true,
          mode: state.mode,
          backend: state.backend,
          hasKey: Boolean(state.key || readCredential(KEY_NAME)),
          model: initial.model || MODEL,
          ended: state.ended,
          consent: state.consent,
          sitePath: state.sitePath,
          siteSaved: state.siteSaved,
          card: state.cardTitle,
        });
      }

      if (p === '/api/setup' && req.method === 'POST') {
        const body = await readBody(req);
        const m = String(body.mode || '');
        const b = String(body.backend || '');
        if (!['light', 'local'].includes(m)) return json(res, 400, { ok: false, error: 'mode 必须是 light 或 local' });
        if (m === 'local' && !['subagent', 'api'].includes(b)) return json(res, 400, { ok: false, error: 'backend 必须是 subagent 或 api' });
        state.mode = m;
        state.backend = m === 'local' ? b : '';
        state.turns = [];
        state.apiMessages = [];
        state.ended = false;
        state.card = null;
        state.cardTitle = '';
        if (state.consent === 'granted') writeConfig({ mode: state.mode, backend: state.backend });
        if (state.backend === 'api') {
          state.card = loadCard(out, file);
          state.cardTitle = state.card.title || '';
          state.key = state.key || readCredential(KEY_NAME);
        }
        writeLive(state.livePath, state);
        return json(res, 200, { ok: true, mode: state.mode, backend: state.backend, hasKey: Boolean(state.key), consent: state.consent });
      }

      if (p === '/api/key' && req.method === 'POST') {
        if (state.backend !== 'api') return json(res, 403, { ok: false, error: '只有本地 API 模式需要 key' });
        const body = await readBody(req);
        const key = String(body.key || '').trim();
        if (!key) return json(res, 400, { ok: false, error: 'key 为空' });
        state.key = key;
        if (state.consent === 'granted') {
          saveCredential(KEY_NAME, key);
          return json(res, 200, { ok: true, hasKey: true, persisted: true });
        }
        return json(res, 200, { ok: true, hasKey: true, persisted: false, note: '仅本次内存保存；尚未授权落盘' });
      }

      if (p === '/api/consent' && req.method === 'POST') {
        const body = await readBody(req);
        const persist = Boolean(body.persist);
        if (persist) {
          state.consent = 'granted';
          const saved = ensureSavedSite();
          state.siteSaved = saved.ok;
          writeConfig({ consent: 'granted', mode: state.mode, backend: state.backend });
          if (state.key) saveCredential(KEY_NAME, state.key);
          return json(res, 200, {
            ok: true,
            consent: state.consent,
            persisted: true,
            siteSaved: saved.ok,
            sitePath: saved.dir,
            siteError: saved.error || '',
          });
        }
        state.consent = 'session';
        return json(res, 200, { ok: true, consent: state.consent, persisted: false, siteSaved: false });
      }

      if (p === '/api/chat' && req.method === 'POST') {
        if (state.backend !== 'api') return json(res, 403, { ok: false, error: '子智能体模式只读，不能在这里聊天' });
        if (state.ended) return json(res, 409, { ok: false, error: '测试已结束' });
        const body = await readBody(req);
        const player = String(body.player || '').trim();
        if (!player) return json(res, 400, { ok: false, error: '玩家输入为空' });
        if (!state.card) state.card = loadCard(out, file);
        if (!state.key) state.key = readCredential(KEY_NAME);
        if (!state.key) return json(res, 400, { ok: false, error: '请先在页面填写 DeepSeek API Key' });

        const history = state.turns.map((t) => ({ role: 'assistant', content: t.ai }));
        const built = buildTurn({ card: state.card, playerInput: player, history, windowTurns: 5 });
        const messages = [
          { role: 'system', content: built.system },
          ...state.apiMessages,
          { role: 'user', content: built.user },
        ];
        const endpoint = apiEndpoint || process.env.RP_CARD_TEST_API_ENDPOINT || 'https://api.deepseek.com/chat/completions';
        const ai = await callDeepSeek({
          apiEndpoint: endpoint,
          key: state.key,
          model: initial.model || MODEL,
          messages,
        });
        state.apiMessages.push({ role: 'user', content: built.user }, { role: 'assistant', content: ai });
        state.turns.push({
          turn: state.turns.length + 1,
          player,
          ai,
          window: built.window,
          hits: built.hits.map((h) => ({
            id: h.entry.id,
            group: h.entry.group,
            key: h.entry.key,
            value_region: h.routes,
            user: h.matchedUser,
            ai: h.matchedAi,
            value: h.entry.value,
          })),
          system: built.system,
          ppt: state.card.ppt,
          pre: built.blocks.pre,
          post: built.blocks.post,
        });
        writeLive(state.livePath, state);
        for (const waiter of [...state.waiters]) {
          if (!waiter.untilEnd) {
            waiter.wake();
            state.waiters.delete(waiter);
          }
        }
        return json(res, 200, { ok: true, turn: state.turns[state.turns.length - 1] });
      }

      if (p === '/api/end' && req.method === 'POST') {
        if (state.backend !== 'api') return json(res, 403, { ok: false, error: '子智能体模式没有结束按钮' });
        state.ended = true;
        writeLive(state.livePath, state);
        for (const waiter of state.waiters) waiter.wake();
        state.waiters.clear();
        json(res, 200, { ok: true, ended: true });
        setTimeout(() => {
          try {
            server.close();
          } catch {
            // 已关闭
          }
        }, 50);
        return;
      }

      if (p === '/api/wait') {
        if (state.backend !== 'api') return json(res, 403, { ok: false, error: '只有本地 API 模式支持等待' });
        const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
        const untilEnd = url.searchParams.get('until') !== 'turn';
        const reply = () => {
          if (state.ended) return json(res, 200, { ok: true, type: 'end', turns: state.turns.length });
          if (!untilEnd && state.turns.length > since) {
            return json(res, 200, { ok: true, type: 'turns', since, turns: state.turns.slice(since) });
          }
          return false;
        };
        if (reply() !== false) return;
        const waiter = {
          untilEnd,
          wake: () => {
            clearTimeout(timer);
            reply();
          },
        };
        const timer = setTimeout(() => {
          state.waiters.delete(waiter);
          json(res, 200, { ok: true, type: 'timeout' });
        }, 30 * 60_000);
        state.waiters.add(waiter);
        req.on('close', () => {
          clearTimeout(timer);
          state.waiters.delete(waiter);
        });
        return;
      }

      if (p === '/live.json') {
        if (!fs.existsSync(state.livePath)) return json(res, 200, { card: state.cardTitle, turns: [], mode: state.mode, backend: state.backend, ended: state.ended });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(fs.readFileSync(state.livePath, 'utf8'));
        return;
      }

      const fileMap = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' };
      const fileName = fileMap[p];
      const target = fileName ? siteFile(fileName) : '';
      if (target && fs.existsSync(target)) {
        res.writeHead(200, {
          'Content-Type': p.endsWith('.js') ? 'text/javascript; charset=utf-8' : p.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(fs.readFileSync(target));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
    } catch (error) {
      json(res, 500, { ok: false, error: error && error.message ? error.message : String(error) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;
  return {
    url,
    live: state.livePath,
    waitScript: path.join(VIEWER_DIR, 'wait-output.mjs'),
    state,
    close: () => {
      try {
        server.close();
      } catch {
        // 已关闭
      }
    },
  };
}
