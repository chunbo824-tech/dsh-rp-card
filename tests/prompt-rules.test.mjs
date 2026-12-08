import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const mod = await import(pathToFileURL(path.resolve(import.meta.dirname, '..', 'index.js')).href);

let captured = '';
const ctx = {
  effect: (fn) => fn(),
  inject: (_d, cb) => cb(ctx),
  get: (n) => ({
    commands: { register: () => () => {} },
    tools: { register: () => () => {} },
    systemPrompt: { section: (s) => { captured = s.text; return () => {}; } },
  })[n],
};
mod.apply(ctx);

// 1. 规范路径注入
assert.match(captured, /docs\\5-成人向补充\.txt|docs\/5-成人向补充\.txt/, '必须注入成人向补充路径');
assert.match(captured, /supplements/, '必须注入补充材料目录');

// 2. 数值卡是高级选项，且必须先征得同意
assert.match(captured, /数值卡\.md/, '必须指向数值卡补充材料');
assert.match(captured, /玩家同意后才读/, '读数值卡前必须征得玩家同意');
assert.match(captured, /token 增加/, '必须说明 token 增加的代价');
assert.match(captured, /心算/, '必须说明心算误差的风险');

// 3. 成人向格式方案与部分名 PASS 规则
assert.match(captured, /format-mode --mode semantic/);
assert.match(captured, /部分名/);

// 4. 跨部分边界：聊天原生输入归第三部分，desc 不得另造聊天输入
assert.match(captured, /desc 只做初始化页 iframe 内控件/);
assert.match(captured, /不得在 desc 里新建聊天输入替代它/);
assert.match(captured, /视觉类请求/);
assert.match(captured, /不透明度 0/);
assert.match(captured, /不能把空字段直接当无背景/);
assert.match(captured, /mode=precheck/, '触发词检查必须先做 key 预检');
assert.match(captured, /AI 自测/, '本地模拟前要问 AI 自测或用户输入');
assert.match(captured, /没有样例时工具会拒绝 simulate/, '用户输入模式必须要求真实样例');
assert.match(captured, /测几轮/, '两种测试方式都要先问轮次');
assert.match(captured, /三条可选示例/, '用户输入每轮要给三条示例');
assert.match(captured, /平台实测由玩家在平台执行/, '平台实测不由助手操作');
assert.match(captured, /诊断 0 条不等于全覆盖/, '报告要区分诊断与覆盖');
const profileDoc = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'docs', '2-档案页.txt'), 'utf8');
assert.match(profileDoc, /4\.5 跨部分边界/);
assert.match(profileDoc, /不得在 `desc` 内创建“聊天输入 \/ 发送”/);
const chatDoc = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'docs', '3-聊天页.txt'), 'utf8');
for (const needle of ['8.9.1 图像背景上的控件保底', '8.9.2 固定气泡背景的联动触发', '9.2 视觉类请求的触发范围', '图像 / 跟随平台（无背景）', '背景类型判定', '不能把空字段直接当无背景', '不透明度 0', '8.10 控件分层命名', '8.11 平台图标不可靠时的自绘', '9.1 改样式前置动作', '固定尺寸按钮反例', '#customized-ai-input-container', '#ai-mod-button2', '[data-slot="pagination-item"]', 'aria-current="page"', '#customized-model-selector', '#ai-model-selector', '[data-slot="popover-trigger"]', '!important 判据', '实底填充例外', 'outline-color']) {
  assert.ok(chatDoc.includes(needle), `聊天页规范缺少：${needle}`);
}

// 4.1 消息内面板切换按条件使用 radio / details（实测更正：失败原因是 association / checked 字面量）
assert.match(chatDoc, /2\.6 面板交互实现规范/, '聊天页规范缺少 2.6 面板交互实现规范');
assert.match(chatDoc, /2\.6\.2 单选切换的四条硬条件/, '聊天页规范缺少单选切换四条硬条件');
assert.match(chatDoc, /正则生成的 HTML 中禁止出现 "checked" 字面量/, '规范必须禁止正则侧写 checked 字面量');
assert.match(chatDoc, /details\[name="…"\]/, '规范必须给出同组互斥展开写法');
assert.match(chatDoc, /7\.2 互斥切换（消息内可用，但有条件）/, '聊天页规范缺少 7.2 条件使用小节');
assert.match(captured, /面板 \/ 页签 \/ 条目切换可用 radio \+ `:checked` 或 `details`/, '系统提示词必须给出 radio 的条件使用口径');
assert.ok(!chatDoc.includes('禁止用 radio + ":checked"'), '不应再保留全面禁止 radio 的表述');

// 5. 复制能力：平台 iframe 实测只有 execCommand 可用（2026-11-16）
assert.match(captured, /document\.execCommand\("copy"\)/, '系统提示词必须写明复制只走 execCommand');
assert.match(captured, /禁止 `navigator\.clipboard`/, '系统提示词必须禁止 navigator.clipboard 作主路径或兜底');
assert.match(captured, /data-panel-copy/, '变量面板复制必须指向平台原生 data-panel-copy');
assert.match(profileDoc, /3\.6\.1 平台 iframe 内的复制实现/, '档案页规范缺少复制实现小节');
assert.match(profileDoc, /navigator\.clipboard/, '档案页规范必须点名不可用的异步剪贴板 API');
assert.match(profileDoc, /window\.clipboardData/, '档案页规范必须点名不可用的 window.clipboardData');
assert.match(chatDoc, /复制在聊天页只有三条路/, '聊天页规范缺少复制边界');
const variablesDoc = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'docs', '4-变量面板.txt'), 'utf8');
assert.match(variablesDoc, /面板内的复制没有脚本可用/, '变量面板规范缺少复制边界');
assert.match(variablesDoc, /data-panel-copy/, '变量面板规范缺少平台原生复制说明');

// 6. MOD 写作：触发流程用硬 UI 两问，内容规范随插件分发
assert.match(captured, /## MOD 写作（用户提到「mod 写作 \/ 模组写作 \/ 写个 mod」时触发）/, '系统提示词必须有 MOD 写作触发段');
assert.match(captured, /6-MOD写作规范\.txt/, '系统提示词必须注入 MOD 规范路径');
assert.match(captured, /ask_user_question/, 'MOD 流程必须走硬 UI 提问');
assert.match(captured, /主卡内（继续主卡创作）/, '第一问必须给出主卡内选项');
assert.match(captured, /主卡是自己的作品，还是其他作者的作品/, '第二问必须区分主卡归属');
assert.match(captured, /子串冲突校验/, 'MOD 必须做子串冲突校验');
assert.match(captured, /主卡优先/, 'MOD 与主卡冲突时主卡优先');
assert.match(captured, /无法再被自定义配置识别/, '交付必须说明导出件不可复用');
assert.match(captured, /installedBuiltInCss_css/, '系统提示词必须写明卡片 CSS 的注入节点');
assert.match(captured, /modCustomCss_0_css/, '系统提示词必须写明 MOD CSS 的注入节点');
assert.match(captured, /不要自己再写这层 id/, '系统提示词必须禁止自行重复加作用域前缀');
const modDoc = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'docs', '6-MOD写作规范.txt'), 'utf8');
for (const needle of ['## 〇、触发与流程（硬性 UI 流程）', '## 四、冲突处理', '## 二、平台事实（权威表）', '按子串匹配校验', '23 键', '不能做', '改变量面板（', '主卡规则优先', '未验证项', '全局配置', '自定义配置', '状态栏美化', 'installedBuiltInCss_css', 'modCustomCss_0_css']) {
  assert.ok(modDoc.includes(needle), `MOD 规范缺少：${needle}`);
}

console.log('prompt rules tests passed');
