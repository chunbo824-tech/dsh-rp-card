/**
 * 火山方舟 Seedream 生图模型目录与接口参数。
 *
 * 来源（2026-12-21 从火山方舟控制台取回）：
 * - 模型广场「全部模型 → 图片生成」：55 个模型中 4 个图片生成模型
 * - 各模型「快速接入 / API 调用代码」的官方 REST 示例
 *
 * 4 个模型共用同一个 REST 接口：
 *   POST https://ark.cn-beijing.volces.com/api/v3/images/generations
 *   Authorization: Bearer <ARK_API_KEY>
 * 差异只在模型 ID、默认尺寸和少量请求参数（见每个模型的 requestDefaults）。
 */

export const SEEDREAM_API_BASE = 'https://ark.cn-beijing.volces.com/api/v3';
export const SEEDREAM_API_PATH = '/images/generations';
export const SEEDREAM_MODEL_REF = 'RP_CARD_SEEDREAM_MODEL';
export const DEFAULT_SEEDREAM_MODEL_ID = 'doubao-seedream-5-0-flash-260915';

/**
 * 顺序按控制台模型广场的展示顺序，默认选中保持原插件的 Seedream 5.0 flash。
 * requestDefaults 取自官方「快速接入」中纯文本生图的请求体；watermark 由插件统一传 false。
 */
export const SEEDREAM_MODELS = Object.freeze([
  Object.freeze({
    id: 'doubao-seedream-5-5-261028',
    modelName: 'doubao-seedream-5-5',
    version: '261028',
    label: 'Doubao-Seedream-5.5',
    badge: '最新旗舰',
    description: '编辑更稳、成图更真，支持透明背景与可编辑文字图层',
    tasks: Object.freeze(['text_to_image', 'image_to_image']),
    inputs: Object.freeze(['text', 'image']),
    outputs: Object.freeze(['image']),
    defaultSize: '2K',
    requestDefaults: Object.freeze({ stream: false, output_format: 'png' }),
  }),
  Object.freeze({
    id: 'doubao-seedream-5-0-pro-260628',
    modelName: 'doubao-seedream-5-0-pro',
    version: '260628',
    label: 'Doubao-Seedream-5.0-pro',
    badge: '专业版',
    description: '精准图像编辑，解锁图层自由',
    tasks: Object.freeze(['text_to_image', 'image_to_image']),
    inputs: Object.freeze(['text', 'image']),
    outputs: Object.freeze(['image']),
    defaultSize: '2K',
    requestDefaults: Object.freeze({ stream: false }),
  }),
  Object.freeze({
    id: 'doubao-seedream-5-0-flash-260915',
    modelName: 'doubao-seedream-5-0-flash',
    version: '260915',
    label: 'Doubao-Seedream-5.0-flash',
    badge: '默认 · 快速',
    description: '快速图像创作，精准编辑，图层拆分与透明背景',
    tasks: Object.freeze(['text_to_image', 'image_to_image']),
    inputs: Object.freeze(['text', 'image']),
    outputs: Object.freeze(['image']),
    defaultSize: '2K',
    requestDefaults: Object.freeze({ stream: false }),
  }),
  Object.freeze({
    id: 'doubao-seedream-4-0-20260415',
    modelName: 'doubao-seedream-4-0',
    version: '20260415',
    label: 'Doubao-Seedream-4.0',
    badge: '经典 · 4K',
    description: '4K 超高清直出，超强主体一致性',
    tasks: Object.freeze(['text_to_image', 'image_to_image']),
    inputs: Object.freeze(['text', 'image']),
    outputs: Object.freeze(['image']),
    defaultSize: '2K',
    requestDefaults: Object.freeze({ sequential_image_generation: 'disabled', stream: false }),
  }),
]);

export function getSeedreamModel(id) {
  return SEEDREAM_MODELS.find((m) => m.id === id) || null;
}

/** 把未知或空的模型引用回退到默认模型，避免旧凭据/手写配置把生图卡死。 */
export function resolveSeedreamModel(id) {
  return getSeedreamModel(id) || getSeedreamModel(DEFAULT_SEEDREAM_MODEL_ID);
}

/** 给设置页与工具输出用的轻量选项列表。 */
export function seedreamModelOptions() {
  return SEEDREAM_MODELS.map((m) => ({
    id: m.id,
    label: m.label,
    badge: m.badge,
    description: m.description,
    defaultSize: m.defaultSize,
    isDefault: m.id === DEFAULT_SEEDREAM_MODEL_ID,
  }));
}

/** 按官方接口拼出 REST 请求地址与请求体（纯函数，测试可直接断言）。 */
export function buildSeedreamRequest(modelId, { prompt, size, watermark = false } = {}) {
  const model = getSeedreamModel(modelId);
  if (!model) throw new Error(`未知的 Seedream 模型：${modelId}（可选 ${SEEDREAM_MODELS.map((m) => m.id).join(' / ')}）`);
  return {
    url: `${SEEDREAM_API_BASE}${SEEDREAM_API_PATH}`,
    body: {
      model: model.id,
      prompt: String(prompt || ''),
      ...model.requestDefaults,
      size: size ? String(size) : model.defaultSize,
      response_format: 'url',
      watermark: watermark === true,
    },
  };
}
