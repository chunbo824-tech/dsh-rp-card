import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAvatarCss, checkAvatarCard, avatarAction, AVATAR_ACTIONS } from '../lib/avatar.js';

test('buildAvatarCss：空输入返回空串', () => {
  assert.equal(buildAvatarCss({}), '');
  assert.equal(buildAvatarCss({ player: '', npc: [] }), '');
});

test('buildAvatarCss：玩家头像覆盖选择器正确', () => {
  const css = buildAvatarCss({ player: 'https://x/p.png' });
  assert.match(css, /#customized-question-avatar\{/);
  assert.match(css, /background-image:url\("https:\/\/x\/p\.png"\) !important/);
  assert.match(css, /#customized-question-avatar img\{opacity:0 !important;\}/);
});

test('buildAvatarCss：多角色切换规则', () => {
  const css = buildAvatarCss({ npc: [{ name: '苏小小', url: 'https://x/a.png' }, { name: '田甜', url: 'https://x/b.png' }] });
  assert.match(css, /:has\(\[data-c="苏小小"\]\) #customized-answer-avatar/);
  assert.match(css, /:has\(\[data-c="田甜"\]\) #customized-answer-avatar/);
});

test('buildAvatarCss：非法 URL 字符被剔除', () => {
  const css = buildAvatarCss({ player: 'https://x/a "b".png' });
  assert.ok(!css.includes('"b"'));
  assert.match(css, /https:\/\/x\/ab\.png/);
});

test('checkAvatarCard：未实现时给出建议', () => {
  const r = checkAvatarCard({ built_in_css: '', pre_prompt: '' });
  assert.equal(r.flags.hasPlayer, false);
  assert.ok(r.suggestions.length >= 2);
});

test('checkAvatarCard：实现完整时识别', () => {
  const css = [
    '#customized-question-avatar{background-image:url("a")}',
    '#customized-question-avatar img{opacity:0}',
    '#customized-answer-avatar{background-image:url("b")}',
    '#customized-answer-avatar img{opacity:0}',
    '#customized-answer [data-who]{display:none}',
    '#customized-answer:has([data-c="苏小小"]) #customized-answer-avatar{background-image:url("c")}',
  ].join('\n');
  const r = checkAvatarCard({ built_in_css: css, pre_prompt: '每轮先判定当前主交互角色，输出 <span data-who data-c="苏小小"></span>' });
  assert.equal(r.flags.hasPlayer, true);
  assert.equal(r.flags.hasAnswer, true);
  assert.equal(r.flags.hasSwitch, true);
  assert.equal(r.flags.hasMark, true);
  assert.match(r.suggestions.join(''), /符合规范/);
});

test('checkAvatarCard：有切换无标记时提示补提示词', () => {
  const css = '#customized-answer:has([data-c="A"]) #customized-answer-avatar{background-image:url("x")}';
  const r = checkAvatarCard({ built_in_css: css, pre_prompt: '' });
  assert.equal(r.flags.hasSwitch, true);
  assert.equal(r.flags.hasMark, false);
  assert.ok(r.suggestions.some(s => s.includes('data-who')));
});

test('avatarAction：guide 返回操作指南', () => {
  const r = avatarAction({ action: 'guide' });
  assert.match(r.guide, /固定头像/);
  assert.match(r.guide, /自定义配置里的内置 CSS/);
  assert.match(r.guide, /前端插入与玩家文案/);
  assert.match(r.guide, /当前主交互角色/);
});

test('checkAvatarCard：多角色切换但提示词缺判定规则时提示', () => {
  const css = '#customized-answer:has([data-c="A"]) #customized-answer-avatar{background-image:url("x")}';
  const r = checkAvatarCard({ built_in_css: css, pre_prompt: '输出 <span data-who data-c="A"></span>' });
  assert.equal(r.flags.hasWhoRule, false);
  assert.ok(r.suggestions.some(s => s.includes('当前主交互角色')));
});

test('checkAvatarCard：提示词含判定规则时识别', () => {
  const css = '#customized-answer:has([data-c="A"]) #customized-answer-avatar{background-image:url("x")}';
  const ppt = '每轮先判定当前主交互角色，用标准名输出 <span data-who data-c="A"></span>。';
  const r = checkAvatarCard({ built_in_css: css, pre_prompt: ppt });
  assert.equal(r.flags.hasWhoRule, true);
});

test('avatarAction：css 与 check 分发', () => {
  const css = avatarAction({ action: 'css', player_url: 'https://x/p.png' });
  assert.match(css.css, /#customized-question-avatar/);
  const chk = avatarAction({ action: 'check', built_in_css: '' });
  assert.ok(Array.isArray(chk.suggestions));
});

test('avatarAction：未知动作抛错', () => {
  assert.throws(() => avatarAction({ action: 'nope' }), /未知动作/);
  assert.deepEqual(AVATAR_ACTIONS, ['guide', 'css', 'check']);
});
