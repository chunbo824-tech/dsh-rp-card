import assert from 'node:assert/strict';
import {
  PROMPT_MAX_PPT, PROMPT_MAX_TOTAL, WB_EXP_TABLE, WB_ENTRY_TYPES,
  expOf, reviewLineOf, lintWritingCues,
} from '../lib/core.js';

const value = (over = {}) => ({
  ppt: '', ptx: '', post_text: '', wb: [],
  ...over,
});

const ids = (d) => d.map((x) => x.id);

// 1. 常量层硬线常量
assert.equal(PROMPT_MAX_PPT, 8000);
assert.equal(PROMPT_MAX_TOTAL, 9000);

// 2. CUE019 主提示词 8001 超线；8000 不报
{
  const ok = lintWritingCues(value({ ppt: '规'.repeat(8000) }));
  assert.ok(!ids(ok).includes('CUE019'), '8000 字不应报 CUE019');
  const over = lintWritingCues(value({ ppt: '规'.repeat(8001) }));
  assert.ok(ids(over).includes('CUE019'));
}

// 3. CUE020 三件套达到 9000 报；8999 不报
{
  const ok = lintWritingCues(value({ ppt: 'a'.repeat(3000), ptx: 'b'.repeat(3000), post_text: 'c'.repeat(2999) }));
  assert.ok(!ids(ok).includes('CUE020'), '8999 字不应报 CUE020');
  const over = lintWritingCues(value({ ppt: 'a'.repeat(3000), ptx: 'b'.repeat(3000), post_text: 'c'.repeat(3000) }));
  assert.ok(ids(over).includes('CUE020'));
}

// 4. 经验值表覆盖 13 类，槽位不丢
assert.equal(WB_EXP_TABLE.length, 16);
const typesInTable = new Set(WB_EXP_TABLE.map((e) => e.type));
for (const t of WB_ENTRY_TYPES) assert.ok(typesInTable.has(t), `经验值表缺类型：${t}`);
assert.equal(expOf('character', 'resident').base, 350);
assert.equal(expOf('character', 'other').base, 150);
assert.equal(expOf('mechanic', 'settle').base, 300);
assert.equal(expOf('place').base, 300);
assert.equal(expOf('routing').ratio, 3.0);
assert.equal(expOf('unknown'), null);

// 5. 评审线 = 经验值 × 比例
assert.equal(reviewLineOf(expOf('place')), 450);
assert.equal(reviewLineOf(expOf('setting')), 1000);
assert.equal(reviewLineOf(expOf('plot')), 1600);
assert.equal(reviewLineOf(expOf('routing')), 600);
assert.equal(reviewLineOf(null), 0);

// 6. 校准值抽查：设定 500 / 约束 200 / 剧情线 800 / 地点 300 / 机制 300
assert.equal(expOf('setting').base, 500);
assert.equal(expOf('constraint').base, 200);
assert.equal(expOf('plot').base, 800);
assert.equal(expOf('place').base, 300);
assert.equal(expOf('mechanic').base, 300);

console.log('budget lines tests passed');
