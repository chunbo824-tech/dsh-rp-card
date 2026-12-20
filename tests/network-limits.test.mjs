import test from 'node:test';
import assert from 'node:assert/strict';
import { readLimited, downloadImage, callSeedream, callRecraftSvg } from '../lib/assets.js';

const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

async function withFetch(handler, fn) {
  const oldFetch = globalThis.fetch;
  const oldSeedream = process.env.IMAGE_GEN_PROVIDER_API_KEY;
  const oldRecraft = process.env.RECRAFT_API_KEY;
  globalThis.fetch = handler;
  process.env.IMAGE_GEN_PROVIDER_API_KEY = 'test-seedream-key';
  process.env.RECRAFT_API_KEY = 'test-recraft-key';
  try {
    return await fn();
  } finally {
    globalThis.fetch = oldFetch;
    if (oldSeedream === undefined) delete process.env.IMAGE_GEN_PROVIDER_API_KEY;
    else process.env.IMAGE_GEN_PROVIDER_API_KEY = oldSeedream;
    if (oldRecraft === undefined) delete process.env.RECRAFT_API_KEY;
    else process.env.RECRAFT_API_KEY = oldRecraft;
  }
}

test('readLimited：按声明长度提前拒绝，也拦截无长度头的流式超限', async () => {
  const ok = new Response('abcdef');
  assert.equal((await readLimited(ok, 2048, '测试')).toString('utf8'), 'abcdef');

  const declared = new Response('abc', { headers: { 'content-length': '99999' } });
  await assert.rejects(() => readLimited(declared, 2048, '测试响应'), /测试响应超过 2KB 上限/);

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('a'.repeat(1500)));
      controller.enqueue(new TextEncoder().encode('b'.repeat(1000)));
      controller.close();
    },
  });
  await assert.rejects(() => readLimited(new Response(stream), 2048, '流式响应'), /流式响应超过 2KB 上限/);
});

test('供应商接口与图片下载：体积上限、https 校验、拒绝凭据与重定向限制', async () => {
  const apiOk = (url) => new Response(JSON.stringify({ data: [{ url }] }), { status: 200, headers: { 'content-type': 'application/json' } });

  await withFetch(async (url) => {
    assert.match(String(url), /\/images\/generations$/);
    return new Response('{}', { status: 200, headers: { 'content-length': String(2 * 1024 * 1024) } });
  }, async () => {
    await assert.rejects(() => callSeedream({ prompt: 'x' }), /Seedream 响应超过 1MB 上限/);
  });

  await withFetch(async (url) => {
    assert.match(String(url), /\/images\/generations$/);
    return apiOk('http://cdn.example/a.png');
  }, async () => {
    await assert.rejects(() => callSeedream({ prompt: 'x' }), /必须使用 https/);
  });

  await withFetch(async (url) => {
    assert.match(String(url), /\/images\/generations$/);
    return apiOk('https://user:pass@cdn.example/a.png');
  }, async () => {
    await assert.rejects(() => callSeedream({ prompt: 'x' }), /不得包含用户名或密码/);
  });

  await withFetch(async (url) => {
    if (String(url).includes('/images/generations')) return apiOk('https://cdn.example/start.png');
    assert.equal(String(url), 'https://cdn.example/start.png');
    return new Response(null, { status: 302, headers: { location: 'http://cdn.example/a.png' } });
  }, async () => {
    await assert.rejects(() => downloadImage('https://cdn.example/start.png'), /必须使用 https/);
  });

  let redirectCalls = 0;
  await withFetch(async (url) => {
    if (String(url).includes('/images/generations')) return apiOk('https://cdn.example/loop.png');
    redirectCalls++;
    return new Response(null, { status: 302, headers: { location: 'https://cdn.example/loop.png' } });
  }, async () => {
    await assert.rejects(() => downloadImage('https://cdn.example/loop.png'), /重定向次数过多/);
  });
  assert.equal(redirectCalls, 3, '初始请求 + 最多 2 次重定向');

  await withFetch(async (url) => {
    if (String(url).includes('/images/generations')) return apiOk('https://cdn.example/huge.png');
    return new Response('small', { status: 200, headers: { 'content-length': String(21 * 1024 * 1024), 'content-type': 'image/png' } });
  }, async () => {
    await assert.rejects(() => callSeedream({ prompt: 'x' }), /图片超过 20MB 上限/);
  });
});

test('Seedream 与 Recraft 正常路径：手动重定向后下载成功，返回内容与格式', async () => {
  const seedCalls = [];
  await withFetch(async (url, options) => {
    seedCalls.push({ url: String(url), options });
    if (String(url).includes('/images/generations')) return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/start.png' }] }), { status: 200 });
    if (String(url) === 'https://cdn.example/start.png') return new Response(null, { status: 302, headers: { location: '/final.png' } });
    assert.equal(String(url), 'https://cdn.example/final.png');
    return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
  }, async () => {
    const result = await callSeedream({ prompt: 'x' });
    assert.equal(result.mime, 'image/png');
    assert.equal(result.ext, '.png');
    assert.equal(result.bytes.length, pngBytes.length);
    assert.equal(result.url, 'https://cdn.example/start.png');
  });
  assert.equal(seedCalls.length, 3);
  assert.equal(seedCalls[0].options.redirect, 'error');
  assert.equal(seedCalls[1].options.redirect, 'manual');
  assert.equal(seedCalls[2].options.redirect, 'manual');

  await withFetch(async (url, options) => {
    if (String(url).includes('/images/generations')) {
      assert.equal(options.redirect, 'error');
      return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/a.svg' }] }), { status: 200 });
    }
    return new Response('<svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg>', { status: 200, headers: { 'content-type': 'application/octet-stream' } });
  }, async () => {
    const result = await callRecraftSvg({ prompt: 'x' });
    assert.match(result.svg, /<svg viewBox="0 0 1 1">/);
    assert.equal(result.model, 'recraftv4_1');
  });
});
