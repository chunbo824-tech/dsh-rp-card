import assert from 'node:assert/strict';
import { wbKeyGroups, worstCaseInjection, WB_PEAK_LINE, lintWorldbook } from '../lib/core.js';

const entry = (key, value, match_type = 2) => ({
  group: 'g', match_type, key, key_region: 6, value_region: 1,
  value, depth: 0, probability: 100, enable: true,
});

const ids = (d) => d.map((x) => x.id);

// 1. 分组：OR/AND 都按 token 归组，REGEX 跳过
{
  const wb = [
    entry('_or_搜刮@wb@开箱', '甲'),
    entry('_or_搜刮', '乙'),
    entry('_and_搜刮@wb@夜晚', '丙', 1),
    entry('搜刮.*', '丁', 3),
  ];
  const g = wbKeyGroups(wb);
  assert.equal(g.get('搜刮').length, 3);
  assert.equal(g.get('开箱').length, 1);
}

// 2. 最坏注入只算 OR 条目，AND 条目不计入单 token 命中
{
  const wb = [
    entry('_or_搜刮', '甲'.repeat(1000)),
    entry('_or_搜刮', '乙'.repeat(800)),
    entry('_and_搜刮@wb@夜晚', '丙'.repeat(500), 1),
  ];
  const worst = worstCaseInjection(wb);
  assert.equal(worst.token, '搜刮');
  assert.equal(worst.count, 2);
  assert.equal(worst.chars, 1800);
}

// 3. WB117：同一 token 被 3 条 OR 共用才报；2 条不报
{
  const three = [entry('_or_甲', '一'.repeat(100)), entry('_or_甲', '二'.repeat(100)), entry('_or_甲', '三'.repeat(100))];
  const d3 = lintWorldbook(three);
  assert.ok(ids(d3).includes('WB117'));
  assert.match(d3.find((x) => x.id === 'WB117').message, /3 条共用/);

  const two = [entry('_or_甲', '一'.repeat(100)), entry('_or_甲', '二'.repeat(100))];
  assert.ok(!ids(lintWorldbook(two)).includes('WB117'));
}

// 4. WB118：最坏超过峰值线 1600 才报；正好 1600 不报
{
  const big = [entry('_or_锚', '甲'.repeat(1000)), entry('_or_锚', '乙'.repeat(600))];
  assert.equal(worstCaseInjection(big).chars, 1600);
  assert.ok(!ids(lintWorldbook(big)).includes('WB118'));

  const over = [entry('_or_锚', '甲'.repeat(1000)), entry('_or_锚', '乙'.repeat(601))];
  assert.ok(ids(lintWorldbook(over)).includes('WB118'));
  assert.match(lintWorldbook(over).find((x) => x.id === 'WB118').message, new RegExp(String(WB_PEAK_LINE)));
}

// 5. 无重叠的卡不误报
{
  const clean = [entry('_or_甲', '一'), entry('_or_乙', '二'), entry('_and_甲@wb@乙', '三', 1)];
  const d = lintWorldbook(clean);
  assert.ok(!ids(d).includes('WB117'));
  assert.ok(!ids(d).includes('WB118'));
}

console.log('wb injection tests passed');
