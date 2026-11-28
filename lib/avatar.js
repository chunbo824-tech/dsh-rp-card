/**
 * 头像与图像呈现（card_avatar）
 * 纯函数模块：不调模型、不读写卡；产出操作指南、CSS 片段与检查结论。
 */

export const AVATAR_ACTIONS = ['guide', 'css', 'check'];

const cleanUrl = (s) => String(s || '').trim().replace(/["\\)\s]/g, '');

/** 生成「覆盖平台头像位」的 CSS 片段 */
export function buildAvatarCss({ player = '', npc = [] } = {}) {
  const rules = [];
  const p = cleanUrl(player);
  if (p) {
    rules.push(
      '#customized-question-avatar{\n' +
      '  background-image:url("' + p + '") !important;\n' +
      '  background-size:cover !important;background-position:center !important;background-repeat:no-repeat !important;\n' +
      '}\n' +
      '#customized-question-avatar img{opacity:0 !important;}'
    );
  }
  for (const item of Array.isArray(npc) ? npc : []) {
    const url = cleanUrl(item && item.url);
    const name = String((item && item.name) || '').trim();
    if (!url || !name) continue;
    rules.push(
      '#customized-answer:has([data-c="' + name + '"]) #customized-answer-avatar{\n' +
      '  background-image:url("' + url + '") !important;\n' +
      '  background-size:cover !important;background-position:center !important;background-repeat:no-repeat !important;\n' +
      '}'
    );
  }
  return rules.join('\n\n');
}

/** 检查卡内头像实现状态 */
export function checkAvatarCard({ built_in_css = '', pre_prompt = '' } = {}) {
  const css = String(built_in_css || '');
  const ppt = String(pre_prompt || '');
  const findings = [];
  const suggestions = [];

  const hasPlayer = css.includes('#customized-question-avatar');
  const hasAnswer = css.includes('#customized-answer-avatar');
  const hasSwitch = /:has\(\s*\[data-c=/i.test(css);
  const hasMark = /data-who/i.test(css) || /data-who/i.test(ppt);
  const hasImgTransparent = /#customized-(question|answer)-avatar\s+img\s*\{[^}]*opacity\s*:\s*0/i.test(css);

  if (hasPlayer) findings.push('已覆盖玩家头像位');
  if (hasAnswer) findings.push('已覆盖 AI 头像位');
  if (hasSwitch) findings.push('已使用 :has([data-c]) 多角色切换');
  if (hasMark) findings.push('已输出或隐藏 data-who 标记');
  if (hasImgTransparent) findings.push('头像位内部 img 已透明');

  if (!hasPlayer) suggestions.push('玩家头像固定：用 #customized-question-avatar 背景图覆盖，不依赖 AI');
  if (!hasAnswer) suggestions.push('单角色 AI 头像固定：用 #customized-answer-avatar 背景图覆盖');
  if (!hasSwitch && hasMark) suggestions.push('已有 data-who 标记，但缺少 :has([data-c]) 切换规则');
  if (hasSwitch && !hasMark) suggestions.push('已有切换规则，但提示词里缺少 data-who 标记输出要求');
  if ((hasPlayer || hasAnswer) && !hasImgTransparent) suggestions.push('覆盖头像位时需同时让内部 img 透明（opacity:0），否则旧头像会透出');
  if (!suggestions.length && (hasPlayer || hasAnswer)) suggestions.push('实现符合规范：固定头像不依赖 AI，多角色切换用 data-c');

  return { findings, suggestions, flags: { hasPlayer, hasAnswer, hasSwitch, hasMark, hasImgTransparent } };
}

/** 纯净操作指南（面向玩家/写卡者，不含测试内容） */
export function avatarGuide() {
  return [
    '# 头像与图像呈现 · 操作指南',
    '',
    '## 适用场景',
    '用户要求「换头像 / 头像自定义 / 头像切换 / 多角色头像」时使用本指南。',
    '',
    '## 一、先判断需求属于哪类',
    '',
    '| 需求 | 做法 | 依赖 AI |',
    '|---|---|---|',
    '| 固定玩家头像 / 单角色 AI 头像 | CSS 直接覆盖平台头像位 | 否 |',
    '| 多角色随说话人切换 | AI 输出 data-who 标记 + CSS :has 查表 | 是 |',
    '| 玩家自己换图 | 生成 CSS，复制到「自定义配置里的内置 CSS」 | 否 |',
    '',
    '## 二、固定头像（最可靠，首选）',
    '',
    '```css',
    '/* 玩家头像 */',
    '#customized-question-avatar{',
    '  background-image:url("玩家头像.png") !important;',
    '  background-size:cover !important;background-position:center !important;background-repeat:no-repeat !important;',
    '}',
    '#customized-question-avatar img{opacity:0 !important;}',
    '',
    '/* AI 头像（单角色） */',
    '#customized-answer-avatar{',
    '  background-image:url("AI头像.png") !important;',
    '  background-size:cover !important;background-position:center !important;background-repeat:no-repeat !important;',
    '}',
    '#customized-answer-avatar img{opacity:0 !important;}',
    '```',
    '',
    '要点：容器设背景图，内部 img 透明；只改其一会出现旧图透出或布局跳动。',
    '',
    '## 三、多角色头像切换',
    '',
    '1. 在输出格式里要求 AI 每条消息前输出隐藏标记：',
    '',
    '```html',
    '<span data-who data-c="角色标准名"></span>',
    '```',
    '',
    '2. CSS 里隐藏标记并按角色切换：',
    '',
    '```css',
    '#customized-answer [data-who]{ display:none !important; }',
    '#customized-answer:has([data-c="角色A"]) #customized-answer-avatar{ background-image:url("A.png") !important; }',
    '#customized-answer:has([data-c="角色B"]) #customized-answer-avatar{ background-image:url("B.png") !important; }',
    '```',
    '',
    '规则：',
    '- data-c 必须与角色档案、状态栏、世界书的角色名逐字一致；',
    '- 必须保留默认头像（未命中标记时回落）；',
    '- 玩家自己的消息不输出标记；',
    '- 一条消息只有一个头像位：同一轮出现多个角色时，拆成多条消息分别输出标记。',
    '',
    '## 四、玩家自定义换图',
    '',
    '1. 玩家把图片上传到图床，拿到直链；',
    '2. 在卡前端或本工具生成 CSS；',
    '3. 复制 CSS，粘贴到平台的「**自定义配置里的内置 CSS**」，保存；',
    '4. 回到聊天页刷新查看。',
    '',
    '前端选图只能本地预览，无法上传；不要在卡里承诺自动上传。',
    '',
    '## 五、验收清单',
    '',
    '- 玩家头像打开即显示，AI 漏写不受影响；',
    '- 单角色 AI 头像固定显示；',
    '- 多角色消息头像各自切换，未命中时回落默认；',
    '- data-who 标记在正文里不可见；',
    '- 覆盖后平台其它 UI（按钮、输入框）未受影响。',
  ].join('\n');
}

/** 工具动作分发 */
export function avatarAction(args = {}) {
  const action = String(args.action || 'guide');
  if (action === 'guide') return { action, guide: avatarGuide() };
  if (action === 'css') {
    const css = buildAvatarCss({ player: args.player_url || '', npc: args.npc || [] });
    return { action, css, note: css ? '复制到「自定义配置里的内置 CSS」' : '未提供图片地址' };
  }
  if (action === 'check') {
    const result = checkAvatarCard({ built_in_css: args.built_in_css || '', pre_prompt: args.pre_prompt || '' });
    return { action, ...result };
  }
  throw new Error(`未知动作：${action}（可用：${AVATAR_ACTIONS.join(' / ')}）`);
}
