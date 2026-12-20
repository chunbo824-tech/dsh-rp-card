import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { callSeedream, callRecraftSvg, validateSvg, planAsset } from './vendor/lib/assets.js';
import { cleanSvg } from './secure-svg.js';

const root = path.resolve(process.env.RP_CARD_ASSET_DIR || path.join(process.cwd(), 'image-assets'));
function recordFile(id) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) throw new Error('无效资源 ID');
  return path.join(root, id + '.json');
}
function loadRecord(id) { return JSON.parse(fs.readFileSync(recordFile(id), 'utf8')); }
function saveRecord(record) {
  const target = recordFile(record.id), temp = target + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(record, null, 2), { flag: 'wx' });
  fs.renameSync(temp, target);
}
const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function reply(data, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], ...(isError ? { isError: true } : {}) };
}
export function registerImages(server) {
  server.registerTool('image_status', {
    description: '检查本地图像供应商环境变量是否配置。不会返回密钥。',
    inputSchema: {}, annotations: { readOnlyHint: true }
  }, async () => reply({
    seedream: Boolean(process.env.IMAGE_GEN_PROVIDER_API_KEY),
    recraft: Boolean(process.env.RECRAFT_API_KEY),
    outputDirectory: root
  }));
  server.registerTool('image_plan', {
    description: '规划角色卡图片类型与供应商，不调用外部服务。',
    inputSchema: {
      type: z.enum(['character_image','background_image','icon_svg','decoration_svg']),
      purpose: z.string().optional(), transparent: z.boolean().optional()
    }, annotations: { readOnlyHint: true }
  }, async ({type, purpose, transparent}) => reply(planAsset({ assetType: type, purpose, transparent })));
  server.registerTool('image_generate', {
    description: '生成并保存图片。会向供应商发送提示词并可能产生费用，仅在用户明确同意后设置 approved=true。',
    inputSchema: {
      type: z.enum(['character_image','background_image','icon_svg','decoration_svg']),
      prompt: z.string().min(1).max(8000),
      transparent: z.boolean().optional(),
      approved: z.boolean().default(false)
    }
  }, async ({type, prompt, transparent, approved}) => {
    if (!approved) return reply({ error: '需要用户明确同意调用外部付费图像服务。' }, true);
    if (process.env.RP_CARD_ENABLE_PAID_IMAGES !== '1') return reply({ error: '付费图像服务尚未启用。' }, true);
    if (transparent && type === 'background_image') return reply({ error: '背景图不支持透明模式。' }, true);
    const vector = type === 'icon_svg' || type === 'decoration_svg' || (type === 'character_image' && transparent);
    const key = vector ? 'RECRAFT_API_KEY' : 'IMAGE_GEN_PROVIDER_API_KEY';
    if (!process.env[key]) return reply({ error: '请在 MCP 服务环境中配置 ' + key }, true);
    if (!process.env.RP_CARD_IMAGE_HOSTS?.split(',').some(s => s.trim())) return reply({ error: '请配置 RP_CARD_IMAGE_HOSTS 为可信供应商图片下载域名列表。' }, true);
    try {
      let bytes, ext, mime, model;
      if (vector) {
        const generated = await callRecraftSvg({ prompt });
        const svg = cleanSvg(generated.svg);
        const check = validateSvg(svg);
        if (check.errors.length) throw new Error('SVG 校验失败：' + check.errors.join('；'));
        bytes = Buffer.from(svg); ext = '.svg'; mime = 'image/svg+xml'; model = generated.model;
      } else {
        const generated = await callSeedream({ prompt });
        if (!['image/png','image/jpeg','image/webp'].includes(generated.mime)) throw new Error('不支持的图片格式');
        ({ bytes, ext, mime, model } = generated);
      }
      fs.mkdirSync(root, { recursive: true });
      const id = randomUUID();
      const file = path.join(root, id + ext);
      fs.writeFileSync(file, bytes, { flag: 'wx' });
      const record = { id, file, mime, model, provider: vector ? 'recraft' : 'seedream', type,
        state: 'generated', createdAt: new Date().toISOString() };
      saveRecord(record);
      return reply(record);
    } catch (e) {
      // Provider responses may contain sensitive data. Avoid returning raw bodies.
      return reply({ error: '图像生成失败，请检查供应商配置、额度和网络。' }, true);
    }
  });
  server.registerTool('image_list', {
    description: '列出本地图像资源及已回填的平台地址。', inputSchema: {}, annotations: { readOnlyHint: true }
  }, async () => {
    try {
      if (!fs.existsSync(root)) return reply({ assets: [] });
      const assets = fs.readdirSync(root).filter(n => /^[0-9a-f-]{36}\.json$/.test(n))
        .map(n => loadRecord(n.slice(0, -5)));
      return reply({ assets });
    } catch { return reply({ error: '资源清单读取失败' }, true); }
  });
  server.registerTool('image_set_url', {
    description: '记录用户提供或从平台复制的图片 URL。仅记录地址，不验证远程内容。',
    inputSchema: { id: z.string().uuid(), url: z.string().url() }
  }, async ({id, url}) => {
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' || u.username || u.password) throw new Error();
      const record = loadRecord(id);
      record.remoteUrl = url; record.state = 'url_recorded';
      saveRecord(record); return reply(record);
    } catch { return reply({ error: '资源不存在或 URL 无效' }, true); }
  });
  server.registerTool('image_embed', {
    description: '为资源生成 HTML 片段。位图需先回填 HTTPS 地址。',
    inputSchema: { id: z.string().uuid(), alt: z.string().max(500).optional() },
    annotations: { readOnlyHint: true }
  }, async ({id, alt}) => {
    try {
      const record = loadRecord(id);
      if (record.mime === 'image/svg+xml') {
        const svg = cleanSvg(fs.readFileSync(path.join(root, id + '.svg'), 'utf8'));
        return reply({ html: svg });
      }
      if (!record.remoteUrl || new URL(record.remoteUrl).protocol !== 'https:') throw new Error();
      return reply({ html: '<img src="' + escapeHtml(record.remoteUrl) + '" alt="' + escapeHtml(alt || '') + '" loading="lazy">' });
    } catch { return reply({ error: '资源不可用或尚未回填地址' }, true); }
  });
  server.registerTool('image_validate_svg', {
    description: '检查 SVG 结构并返回清理后的内容及校验结果。用于预览前检查。',
    inputSchema: { svg: z.string().max(1000000) }, annotations: { readOnlyHint: true }
  }, async ({svg}) => {
    try {
      const cleaned = cleanSvg(svg);
      return reply({ svg: cleaned, ...validateSvg(cleaned) });
    } catch { return reply({ error: 'SVG 包含不支持或不安全的结构。' }, true); }
  });
}
