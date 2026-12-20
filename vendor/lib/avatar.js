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
  const hasWhoRule = /(当前主交互角色|主交互角色)/.test(ppt) && /data-who|data-c/.test(ppt);

  if (hasPlayer) findings.push('已覆盖玩家头像位');
  if (hasAnswer) findings.push('已覆盖 AI 头像位');
  if (hasSwitch) findings.push('已使用 :has([data-c]) 多角色切换');
  if (hasMark) findings.push('已输出或隐藏 data-who 标记');
  if (hasWhoRule) findings.push('主提示词含「当前主交互角色」判断规则');
  if (hasImgTransparent) findings.push('头像位内部 img 已透明');

  if (!hasPlayer) suggestions.push('玩家头像固定：用 #customized-question-avatar 背景图覆盖，不依赖 AI');
  if (!hasAnswer) suggestions.push('单角色 AI 头像固定：用 #customized-answer-avatar 背景图覆盖');
  if (!hasSwitch && hasMark) suggestions.push('已有 data-who 标记，但缺少 :has([data-c]) 切换规则');
  if (hasSwitch && !hasMark) suggestions.push('已有切换规则，但提示词里缺少 data-who 标记输出要求');
  if (hasSwitch && !hasWhoRule) suggestions.push('多角色切换需在主提示词写明「当前主交互角色」判定顺序（大世界场景必备）');
  if ((hasPlayer || hasAnswer) && !hasImgTransparent) suggestions.push('覆盖头像位时需同时让内部 img 透明（opacity:0），否则旧头像会透出');
  if (!suggestions.length && (hasPlayer || hasAnswer)) suggestions.push('实现符合规范：固定头像不依赖 AI，多角色切换用 data-c');

  return { findings, suggestions, flags: { hasPlayer, hasAnswer, hasSwitch, hasMark, hasImgTransparent, hasWhoRule } };
}

/** 纯净操作指南（面向玩家/写卡者，不含测试内容） */
export function avatarGuide() {
  return [
    '# 头像与图像呈现 · 操作指南',
    '',
    '## 全局约定：标准名一致',
    '',
    '标准名（角色档案中的名字）必须在三处逐字一致：状态栏「[姓名/代号]」、世界书角色 key、CSS 的 `data-c`。这是全卡约定，不写进 `ppt` 的角色判断规则里。',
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
    '2. 在卡前端输入直链，点「生成 CSS」；',
    '3. 复制 CSS，粘贴到平台的「自定义配置里的内置 CSS」，保存；',
    '4. 回到聊天页刷新查看。',
    '',
    '前端选图只能本地预览，无法上传；不要在卡里承诺自动上传。',
    '',
    '### 示例代码（可直接复用）',
    '',
    '```js',
    '// 生成覆盖平台头像位的 CSS',
    'function buildAvatarCss(playerUrl, npcList) {',
    '  const clean = (s) => String(s || "").trim().replace(/["\\\\)\\s]/g, "");',
    '  const out = [];',
    '  const p = clean(playerUrl);',
    '  if (p) out.push(',
    '    "#customized-question-avatar{\\n" +',
    '    "  background-image:url(\\"" + p + "\\") !important;\\n" +',
    '    "  background-size:cover !important;background-position:center !important;background-repeat:no-repeat !important;\\n" +',
    '    "}\\n#customized-question-avatar img{opacity:0 !important;}"',
    '  );',
    '  (npcList || []).forEach((n) => {',
    '    const u = clean(n && n.url), name = String((n && n.name) || "").trim();',
    '    if (!u || !name) return;',
    '    out.push(',
    '      "#customized-answer:has([data-c=\\"" + name + "\\"]) #customized-answer-avatar{\\n" +',
    '      "  background-image:url(\\"" + u + "\\") !important;\\n" +',
    '      "  background-size:cover !important;background-position:center !important;background-repeat:no-repeat !important;\\n" +',
    '      "}"',
    '    );',
    '  });',
    '  return out.join("\\n\\n");',
    '}',
    '',
    '// 复制到剪贴板：平台内只能用 execCommand，必须在点击同步栈内执行',
    'function copyText(text, btn) {',
    '  var ta = document.createElement("textarea");',
    '  ta.value = text;',
    '  ta.setAttribute("readonly", "");',
    '  ta.style.position = "fixed";',
    '  ta.style.left = "-9999px";',
    '  document.body.appendChild(ta);',
    '  ta.select();',
    '  var ok = false;',
    '  try { ok = document.execCommand("copy"); } catch (e) { ok = false; }',
    '  ta.remove();',
    '  if (btn) btn.textContent = ok ? "已复制" : "复制失败，请手动选择";',
    '  return ok;',
    '}',
    '```',
    '',
    '说明：玩家头像走 `#customized-question-avatar`；多角色走 `:has([data-c="角色名"])`；URL 先剔除引号、反斜杠、括号与空白；复制结果以 `execCommand` 返回值为准；本地选图只用 `FileReader` 预览，不要写进 CSS。',
    '',
    '## 五、前端插入与玩家文案',
    '',
    '前端（desc）生成或已有代码插入新功能时，可参考示例层级（具体情况具体分析，合理即可）：',
    '',
    '```',
    '#玩家信息收集页',
    '#头像卡：',
    '##每个角色一行（本地选图上传 + 效果预览 + 直链输入）',
    '##生成 CSS 卡：直链输入 + 代码生成 + 预览 + 复制',
    '```',
    '',
    '参考文案：',
    '',
    '- 介绍：「本卡支持自定义头像，你和其他角色的头像都可以换成自己的图片。」',
    '- 选图说明：「图片直接上传只在本页生效，用于效果预览，不会在聊天页面生效；要真正实现切换，请先把图片上传到你的创作图库，获取URL直链后填入下面的输入框。」',
    '- 粘贴位置：「把复制到的 CSS 粘贴到平台的『自定义配置』里的内置 CSS，保存后回到聊天页刷新即可生效。」',
    '- 复制反馈：成功「已复制」/ 失败「复制失败，请手动选择下面的文本」。',
    '',
    '## 六、主提示词中的角色判断规则（当卡内存在多个角色时，需要写入 ppt）',
    '',
    '- 每轮先判定「当前主交互角色」，顺序为：① 场景中正在说话/动作的对象 → ② 玩家最近一句提到的对象 → ③ 事件或任务指定的对象 → ④ 近期玩家互动最频繁的对象',
    '- 用角色档案里的标准名输出 `data-who`，不得使用简称、昵称或代号变体',
    '- 无法判定（多人同屏、环境事件、纯旁白）→ 不输出标记',
    '- 每轮只允许一个主交互角色；每条消息仅允许一个标记',
    '- 标记放在该条消息内容的最前面，不插在气泡文本中间',
    '',
    '## 七、验收清单',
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
