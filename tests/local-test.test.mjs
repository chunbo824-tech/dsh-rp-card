import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startLocalTest } from '../lib/local-test.js';

const card = {
  title: '本地测试卡',
  ppt: 'PPT',
  ptx: 'PTX',
  post_text: 'POST',
  wb: [{ id: 1, group: 'g', match_type: 2, key: '_or_A', key_region: 6, value_region: 1, value: 'VA', enable: true }],
};

function mockDeepSeek() {
  return new Promise((resolve) => {
    let lastRequest = null;
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        try {
          lastRequest = JSON.parse(body);
        } catch {
          lastRequest = null;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'AI 回复：A 已收到。' } }] }));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}/chat/completions`,
        last: () => lastRequest,
        close: () => server.close(),
      });
    });
  });
}

test('本地 API 模式：保存 key、聊天、live、等待结束、结束停服务', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-test-'));
  const oldDsh = process.env.RP_CARD_DSH_DIR;
  const oldSite = process.env.RP_CARD_SITE_DIR;
  process.env.RP_CARD_DSH_DIR = path.join(dir, 'dsh');
  process.env.RP_CARD_SITE_DIR = path.join(dir, 'site');
  const mock = await mockDeepSeek();
  let viewer;
  try {
    const cardPath = path.join(dir, 'card.json');
    fs.writeFileSync(cardPath, JSON.stringify(card), 'utf8');
    viewer = await startLocalTest({
      out: dir,
      file: cardPath,
      mode: 'local',
      backend: 'api',
      apiEndpoint: mock.url,
    });

    const setup = await fetch(viewer.url + '/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'local', backend: 'api' }),
    }).then((r) => r.json());
    assert.equal(setup.ok, true);
    assert.equal(setup.consent, '');

    const keyBeforeConsent = await fetch(viewer.url + '/api/key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'sk-test-local' }),
    }).then((r) => r.json());
    assert.equal(keyBeforeConsent.ok, true);
    assert.equal(keyBeforeConsent.persisted, false);
    assert.equal(fs.existsSync(path.join(dir, 'dsh', '.credentials.yaml')), false);

    const consent = await fetch(viewer.url + '/api/consent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ persist: true }),
    }).then((r) => r.json());
    assert.equal(consent.ok, true);
    assert.equal(consent.persisted, true);
    assert.ok(fs.existsSync(path.join(dir, 'dsh', '.credentials.yaml')));
    assert.ok(fs.existsSync(path.join(dir, 'dsh', 'rp-card-local-test.json')));
    assert.ok(fs.existsSync(path.join(dir, 'site', 'index.html')));
    assert.ok(fs.existsSync(path.join(dir, 'site', 'app.js')));
    assert.ok(fs.existsSync(path.join(dir, 'site', 'style.css')));
    fs.appendFileSync(path.join(dir, 'site', 'index.html'), '<!--SAVED-SITE-->', 'utf8');
    const savedPage = await fetch(viewer.url).then((r) => r.text());
    assert.match(savedPage, /SAVED-SITE/);

    const config = await fetch(viewer.url + '/api/config').then((r) => r.json());
    assert.equal(config.mode, 'local');
    assert.equal(config.backend, 'api');
    assert.equal(config.hasKey, true);

    const chat = await fetch(viewer.url + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: 'A' }),
    }).then((r) => r.json());
    assert.equal(chat.ok, true);
    assert.match(chat.turn.ai, /AI 回复/);
    assert.ok(chat.turn.hits.some((h) => h.id === 1));

    const sent = mock.last();
    assert.ok(sent, '应真的请求 DeepSeek');
    assert.equal(sent.messages[0].role, 'system');
    assert.match(sent.messages[0].content, /PPT/);
    assert.match(sent.messages[0].content, /VA/);
    const lastUser = sent.messages[sent.messages.length - 1];
    assert.equal(lastUser.role, 'user');
    assert.match(lastUser.content, /PTX/);
    assert.match(lastUser.content, /POST/);
    assert.match(lastUser.content, /A/);

    const live = await fetch(viewer.url + '/live.json').then((r) => r.json());
    assert.equal(live.kind, 'local-test');
    assert.equal(live.turns.length, 1);
    assert.match(live.turns[0].system, /VA/);

    const waiting = fetch(viewer.url + '/api/wait?since=0&until=end').then((r) => r.json());
    const ended = await fetch(viewer.url + '/api/end', { method: 'POST' }).then((r) => r.json());
    assert.equal(ended.ok, true);
    const waited = await waiting;
    assert.equal(waited.type, 'end');
  } finally {
    if (viewer) viewer.close();
    mock.close();
    if (oldDsh === undefined) delete process.env.RP_CARD_DSH_DIR;
    else process.env.RP_CARD_DSH_DIR = oldDsh;
    if (oldSite === undefined) delete process.env.RP_CARD_SITE_DIR;
    else process.env.RP_CARD_SITE_DIR = oldSite;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('子智能体模式：只读，没有聊天/结束接口，页面有选择', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-test-'));
  const oldDsh = process.env.RP_CARD_DSH_DIR;
  const oldSite = process.env.RP_CARD_SITE_DIR;
  process.env.RP_CARD_DSH_DIR = path.join(dir, 'dsh');
  process.env.RP_CARD_SITE_DIR = path.join(dir, 'site');
  let viewer;
  try {
    viewer = await startLocalTest({ out: dir, mode: 'local', backend: 'subagent' });
    const html = await fetch(viewer.url).then((r) => r.text());
    assert.match(html, /子智能体（只读）/);
    assert.match(html, /本地 API（可交互）/);

    const chat = await fetch(viewer.url + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: 'A' }),
    });
    assert.equal(chat.status, 403);

    const end = await fetch(viewer.url + '/api/end', { method: 'POST' });
    assert.equal(end.status, 403);
  } finally {
    if (viewer) viewer.close();
    if (oldDsh === undefined) delete process.env.RP_CARD_DSH_DIR;
    else process.env.RP_CARD_DSH_DIR = oldDsh;
    if (oldSite === undefined) delete process.env.RP_CARD_SITE_DIR;
    else process.env.RP_CARD_SITE_DIR = oldSite;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('本地服务只接受回环 Host 与同源 Origin', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-test-'));
  const oldDsh = process.env.RP_CARD_DSH_DIR;
  const oldSite = process.env.RP_CARD_SITE_DIR;
  process.env.RP_CARD_DSH_DIR = path.join(dir, 'dsh');
  process.env.RP_CARD_SITE_DIR = path.join(dir, 'site');
  let viewer;
  try {
    viewer = await startLocalTest({ out: dir, mode: 'local', backend: 'subagent' });
    const origin = new URL(viewer.url).origin;
    const body = JSON.stringify({ mode: 'local', backend: 'subagent' });

    const rawStatus = (headers) => new Promise((resolve, reject) => {
      const target = new URL(viewer.url + '/api/setup');
      const req = http.request({
        hostname: target.hostname,
        port: target.port,
        path: target.pathname,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers },
      }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end(body);
    });

    assert.equal(await rawStatus({ Host: 'evil.example' }), 403, '非回环 Host 必须拒绝（防 DNS rebinding）');
    assert.equal(await rawStatus({ Host: `localhost:${new URL(viewer.url).port}` }), 200, 'localhost Host 应允许');
    assert.equal(await rawStatus({ Origin: 'https://evil.example' }), 403, '跨源 Origin 必须拒绝');
    assert.equal(await rawStatus({ Origin: 'http://127.0.0.1:1' }), 403, '不同端口的回环 Origin 也必须拒绝');
    assert.equal(await rawStatus({ Origin: 'null' }), 403, 'Origin: null 必须拒绝');
    assert.equal(await rawStatus({ Origin: origin }), 200, '同源 Origin 应允许');
  } finally {
    if (viewer) viewer.close();
    if (oldDsh === undefined) delete process.env.RP_CARD_DSH_DIR;
    else process.env.RP_CARD_DSH_DIR = oldDsh;
    if (oldSite === undefined) delete process.env.RP_CARD_SITE_DIR;
    else process.env.RP_CARD_SITE_DIR = oldSite;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
