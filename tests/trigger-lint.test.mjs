import test from 'node:test';
import assert from 'node:assert/strict';
import { lintWorldbook, matchWorldbook } from '../lib/core.js';

const base = {
  group: 'g',
  match_type: 2,
  key: '_or_A',
  key_region: 6,
  value_region: 1,
  value: 'V',
  enable: true,
};

test('WB214：平台不支持的正则只报 warning，并要求平台实测', () => {
  const diags = lintWorldbook([{ ...base, match_type: 3, key: 'RX40(?=X)' }]);
  const d = diags.find((x) => x.id === 'WB214');
  assert.ok(d);
  assert.equal(d.severity, 'warning');
  assert.equal(d.platformTestRequired, true);
  assert.equal(diags.some((x) => x.id === 'WB214' && x.severity === 'error'), false);
});

test('WB215：兼容层翻不动的写法只报 warning', () => {
  const diags = lintWorldbook([{ ...base, match_type: 3, key: '(?i:RX)' }]);
  assert.ok(diags.some((x) => x.id === 'WB215' && x.severity === 'warning'));
  assert.equal(diags.some((x) => x.id === 'WB214'), false);
});

test('WB216：depth/probability 范围异常', () => {
  const diags = lintWorldbook([{ ...base, depth: 21, probability: 101 }]);
  const d = diags.filter((x) => x.id === 'WB216');
  assert.ok(d.length >= 2);
  assert.ok(d.every((x) => x.severity === 'warning'));
});

test('WB217：空布尔词给出 error', () => {
  const diags = lintWorldbook([{ ...base, key: '_or_' }]);
  const d = diags.find((x) => x.id === 'WB217');
  assert.ok(d);
  assert.equal(d.severity, 'error');
});

test('合法条目没有新增诊断', () => {
  const diags = lintWorldbook([base, { ...base, match_type: 3, key: 'RX\\d+' }]);
  assert.equal(diags.some((x) => ['WB214', 'WB215', 'WB216', 'WB217'].includes(x.id)), false);
});

test('matchWorldbook 走 RE2：前瞻不命中，合法正则命中', () => {
  assert.equal(matchWorldbook({ ...base, match_type: 3, key: 'RX40(?=X)' }, 'RX40X', ''), false);
  assert.equal(matchWorldbook({ ...base, match_type: 3, key: 'RX\\d+' }, 'RX42', ''), true);
  assert.equal(matchWorldbook({ ...base, key: '_or_A' }, 'A', ''), true);
  assert.equal(matchWorldbook({ ...base, key: '_and_A@wb@B' }, 'A', ''), false);
});

test('WB218：残缺分隔符与字面 or 会报错', () => {
  const broken = lintWorldbook([{ ...base, key: '_or_A@wb_B' }]);
  assert.ok(broken.some((x) => x.id === 'WB218' && x.severity === 'error'));

  const literalOr = lintWorldbook([{ ...base, key: 'A or B' }]);
  assert.ok(literalOr.some((x) => x.id === 'WB218' && x.severity === 'error'));
});
