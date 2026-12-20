import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SEEDREAM_MODELS, DEFAULT_SEEDREAM_MODEL_ID, SEEDREAM_MODEL_REF,
  buildSeedreamRequest, getSeedreamModel, seedreamModelOptions,
} from '../lib/seedream-models.js';
import { callSeedream } from '../lib/assets.js';
import { runAssetAction } from '../lib/asset-actions.js';
import { keyStatus, saveKeys, handleRpc, PROVIDER_KEYS } from '../lib/image-setup.js';

const OFFICIAL_IDS = [
  'doubao-seedream-5-5-261028',
  'doubao-seedream-5-0-pro-260628',
  'doubao-seedream-5-0-flash-260915',
  'doubao-seedream-4-0-20260415',
];
const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

test('Seedream 模型目录：控制台全部 4 个生图模型齐全，默认 5.0 flash', () => {
  assert.deepEqual(SEEDREAM_MODELS.map((m) => m.id), OFFICIAL_IDS);
  assert.equal(DEFAULT_SEEDREAM_MODEL_ID, 'doubao-seedream-5-0-flash-260915');
  assert.equal(getSeedreamModel('doubao-seedream-5-5-261028').version, '261028');
  const options = seedreamModelOptions();
  assert.equal(options.length, 4);
  assert.equal(options.filter((o) => o.isDefault).length, 1);
});

test('每个模型的官方 REST 请求体：统一接口 + 各自默认参数', () => {
  for (const model of SEEDREAM_MODELS) {
    const req = buildSeedreamRequest(model.id, { prompt: '测试提示词' });
    assert.equal(req.url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations');
    assert.equal(req.body.model, model.id);
    assert.equal(req.body.prompt, '测试提示词');
    assert.equal(req.body.size, '2K');
    assert.equal(req.body.response_format, 'url');
    assert.equal(req.body.watermark, false);
    assert.equal(req.body.prompt, '测试提示词');
  }
  const v55 = buildSeedreamRequest('doubao-seedream-5-5-261028', { prompt: 'x' }).body;
  assert.equal(v55.output_format, 'png');
  assert.equal(v55.stream, false);
  assert.equal('sequential_image_generation' in v55, false, '5.5 不支持组图参数');
  const v50 = buildSeedreamRequest('doubao-seedream-5-0-pro-260628', { prompt: 'x', size: '1024x1024' }).body;
  assert.equal(v50.size, '1024x1024');
  assert.equal(v50.stream, false);
  assert.equal('sequential_image_generation' in v50, false);
  const v40 = buildSeedreamRequest('doubao-seedream-4-0-20260415', { prompt: 'x', watermark: true }).body;
  assert.equal(v40.sequential_image_generation, 'disabled');
  assert.equal(v40.stream, false);
  assert.equal(v40.watermark, true);
  assert.throws(() => buildSeedreamRequest('unknown-model', { prompt: 'x' }), /未知的 Seedream 模型/);
});

test('callSeedream 按已选模型发送对应请求体，并记录实际模型与尺寸', async () => {
  const oldFetch = globalThis.fetch;
  const oldKey = process.env[PROVIDER_KEYS.seedream];
  const oldModel = process.env[SEEDREAM_MODEL_REF];
  process.env[PROVIDER_KEYS.seedream] = 'test-seedream-key';
  try {
    for (const model of SEEDREAM_MODELS) {
      process.env[SEEDREAM_MODEL_REF] = model.id;
      let body;
      globalThis.fetch = async (url, options) => {
        if (String(url).endsWith('/images/generations')) {
          body = JSON.parse(options.body);
          return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/out.png' }] }), { status: 200 });
        }
        return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
      };
      const result = await callSeedream({ prompt: '一只猫' });
      assert.equal(body.model, model.id);
      assert.equal(body.size, model.defaultSize);
      assert.deepEqual(body, buildSeedreamRequest(model.id, { prompt: '一只猫' }).body);
      assert.equal(result.model, model.id);
      assert.equal(result.size, '2K');
      assert.equal(result.mime, 'image/png');
    }
    // 未知的已存值回退默认模型；显式传入 4.0 时覆盖已存值
    process.env[SEEDREAM_MODEL_REF] = 'broken-model-id';
    let fallbackBody;
    globalThis.fetch = async (url, options) => {
      if (String(url).endsWith('/images/generations')) {
        fallbackBody = JSON.parse(options.body);
        return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/out.png' }] }), { status: 200 });
      }
      return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
    };
    await callSeedream({ prompt: '回退' });
    assert.equal(fallbackBody.model, DEFAULT_SEEDREAM_MODEL_ID);
    await callSeedream({ prompt: '显式覆盖', model: 'doubao-seedream-4-0-20260415', size: '1K' });
    assert.equal(fallbackBody.model, 'doubao-seedream-4-0-20260415');
    assert.equal(fallbackBody.size, '1K');
    assert.equal(fallbackBody.sequential_image_generation, 'disabled');
  } finally {
    globalThis.fetch = oldFetch;
    if (oldKey === undefined) delete process.env[PROVIDER_KEYS.seedream];
    else process.env[PROVIDER_KEYS.seedream] = oldKey;
    if (oldModel === undefined) delete process.env[SEEDREAM_MODEL_REF];
    else process.env[SEEDREAM_MODEL_REF] = oldModel;
  }
});

test('设置存储与 RPC：保存模型选择、回显到 setupPayload，并拒绝未知模型', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-seedream-setup-'));
  const oldDsh = process.env.RP_CARD_DSH_DIR;
  const oldModel = process.env[SEEDREAM_MODEL_REF];
  const oldKey = process.env[PROVIDER_KEYS.seedream];
  process.env.RP_CARD_DSH_DIR = dir;
  delete process.env[SEEDREAM_MODEL_REF];
  delete process.env[PROVIDER_KEYS.seedream];
  try {
    assert.equal(keyStatus().seedreamModel, DEFAULT_SEEDREAM_MODEL_ID);
    const saved = saveKeys({ seedream: 'sk-test', seedream_model: 'doubao-seedream-5-5-261028' });
    assert.equal(saved.ok, true);
    assert.equal(saved.status.seedreamModel, 'doubao-seedream-5-5-261028');
    assert.equal(keyStatus().seedreamModelName, 'Doubao-Seedream-5.5');
    const state = await handleRpc('state', {});
    assert.equal(state.providers.seedream.model, 'doubao-seedream-5-5-261028');
    assert.equal(state.providers.seedream.models.length, 4);
    const bad = saveKeys({ seedream_model: 'not-a-model' });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /未知的 Seedream 模型/);
  } finally {
    if (oldDsh === undefined) delete process.env.RP_CARD_DSH_DIR;
    else process.env.RP_CARD_DSH_DIR = oldDsh;
    if (oldModel === undefined) delete process.env[SEEDREAM_MODEL_REF];
    else process.env[SEEDREAM_MODEL_REF] = oldModel;
    if (oldKey === undefined) delete process.env[PROVIDER_KEYS.seedream];
    else process.env[PROVIDER_KEYS.seedream] = oldKey;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('image_asset generate 全链路：按所选模型生成并把模型与尺寸写入资源清单', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-seedream-gen-'));
  const dshDir = path.join(dir, 'dsh');
  const out = path.join(dir, 'out');
  const oldFetch = globalThis.fetch;
  const oldDsh = process.env.RP_CARD_DSH_DIR;
  const oldModel = process.env[SEEDREAM_MODEL_REF];
  const oldKey = process.env[PROVIDER_KEYS.seedream];
  process.env.RP_CARD_DSH_DIR = dshDir;
  process.env[PROVIDER_KEYS.seedream] = 'test-seedream-key';
  process.env[SEEDREAM_MODEL_REF] = 'doubao-seedream-5-5-261028';
  let sentBody;
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith('/images/generations')) {
      sentBody = JSON.parse(options.body);
      return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/out.png' }] }), { status: 200 });
    }
    return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
  };
  try {
    const result = await runAssetAction({ action: 'generate', asset_type: 'background_image', prompt: '雪夜山神庙' }, out);
    assert.equal(result.action, 'generate');
    assert.ok(result.asset);
    assert.equal(sentBody.model, 'doubao-seedream-5-5-261028');
    assert.equal(sentBody.output_format, 'png');
    assert.equal(sentBody.size, '2K');
    assert.equal(sentBody.watermark, false);
    assert.equal(result.asset.model, 'doubao-seedream-5-5-261028');
    assert.equal(result.asset.size, '2K');
    assert.equal(result.asset.mime, 'image/png');
    const manifest = JSON.parse(fs.readFileSync(path.join(out, '.card-build', 'assets.json'), 'utf8'));
    assert.equal(manifest.assets[0].model, 'doubao-seedream-5-5-261028');
    assert.equal(manifest.assets[0].size, '2K');
  } finally {
    globalThis.fetch = oldFetch;
    if (oldDsh === undefined) delete process.env.RP_CARD_DSH_DIR;
    else process.env.RP_CARD_DSH_DIR = oldDsh;
    if (oldModel === undefined) delete process.env[SEEDREAM_MODEL_REF];
    else process.env[SEEDREAM_MODEL_REF] = oldModel;
    if (oldKey === undefined) delete process.env[PROVIDER_KEYS.seedream];
    else process.env[PROVIDER_KEYS.seedream] = oldKey;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('client.js 的下拉选项与后端模型目录逐项一致', () => {
  const client = fs.readFileSync(path.join(import.meta.dirname, '..', 'client.js'), 'utf8');
  assert.match(client, /seedreamModel:\s*'RP_CARD_SEEDREAM_MODEL'/);
  assert.match(client, /<select|createElement\('select'/);
  assert.match(client, /'aria-label':\s*'Seedream 生图模型'/);
  // 暗色主题修复：收起态和原生下拉选项都固定白底黑字，不继承主题的浅色文字。
  const selectStyle = client.match(/select:\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(selectStyle, '缺少 select 样式块');
  assert.match(selectStyle[1], /background:\s*'#ffffff'/);
  assert.match(selectStyle[1], /color:\s*'#111111'/);
  assert.match(selectStyle[1], /colorScheme:\s*'light'/);
  assert.match(client, /option:\s*\{\s*background:\s*'#ffffff',\s*color:\s*'#111111'\s*\}/);
  assert.match(client, /createElement\('option',\s*\{\s*key:\s*m\.id,\s*value:\s*m\.id,\s*style:\s*css\.option\s*\}/);
  for (const model of SEEDREAM_MODELS) {
    assert.ok(client.includes(`id: '${model.id}'`), `client.js 缺少模型 ${model.id}`);
    assert.ok(client.includes(`badge: '${model.badge}'`), `client.js 缺少徽标 ${model.badge}`);
    assert.ok(client.includes(model.description), `client.js 缺少说明 ${model.description}`);
    assert.ok(client.includes(model.label), `client.js 缺少名称 ${model.label}`);
  }
});
