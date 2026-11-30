import test from 'node:test';
import assert from 'node:assert/strict';
import { compileGoRegex, testGoRegex } from '../lib/re2.js';

const hit = (pattern, text) => {
  const result = testGoRegex(pattern, text);
  assert.equal(result.ok, true, pattern + ' 应能编译：' + result.error);
  assert.equal(result.matched, true, pattern + ' 应命中 ' + JSON.stringify(text));
};

const miss = (pattern, text) => {
  const result = testGoRegex(pattern, text);
  assert.equal(result.ok, true, pattern + ' 应能编译：' + result.error);
  assert.equal(result.matched, false, pattern + ' 不应命中 ' + JSON.stringify(text));
};

const rejected = (pattern) => {
  const result = compileGoRegex(pattern);
  assert.equal(result.ok, false, pattern + ' 应被拒绝');
  assert.ok(result.error, '应给出拒绝原因');
};

// 12.7 支持项：基础字符/类/量词/锚点
test('RE2 支持：基础字符、类、量词、锚点、\\b/\\B', () => {
  hit('RX01', 'RX01');
  hit('RX02.', 'RX02X');
  hit('RX03[abc]', 'RX03b');
  hit('RX04[^x]', 'RX04a');
  miss('RX04[^x]', 'RX04x');
  hit('RX05\\d+', 'RX05123');
  hit('RX06a+', 'RX06aaa');
  hit('RX07a*', 'RX07');
  hit('RX08a{2,3}', 'RX08aa');
  hit('^RX09', 'RX09x');
  miss('^RX09', 'xRX09');
  hit('RX10$', 'RX10');
  miss('RX10$', 'RX10x');
  miss('RX10$', 'RX10\n');
  hit('RX11\\w+', 'RX11abc_1');
  hit('RX12\\s+', 'RX12 \t');
  hit('\\bRX16\\b', ' RX16 ');
  hit('\\BRX17', 'XRX17');
});

test('RE2 支持：行内标志 (?m)(?i)(?s)(?U)', () => {
  hit('(?m)^RX13', 'x\nRX13');
  hit('(?i)rx18', 'RX18');
  hit('(?s)RX19.X', 'RX19\nX');
  hit('(?U)RX50a+', 'RX50aa');
});

test('RE2 支持：POSIX 类、\\x、\\p、\\Q、\\A、\\z、命名组', () => {
  hit('RX14[[:alpha:]]+', 'RX14abc');
  hit('\\x52X15', 'RX15');
  hit('RX21\\p{Han}', 'RX21中');
  hit('RX22\\pL', 'RX22A');
  hit('RX23\\p{L}', 'RX23A');
  hit('RX24\\p{Latin}', 'RX24A');
  hit('RX25\\p{Script=Latin}', 'RX25A');
  hit('(?P<n>RX37)', 'RX37');
  hit('\\QRX38 * ?\\E', 'RX38 * ?');
  hit('\\ARX30', 'RX30');
  miss('\\ARX30', 'xRX30');
  hit('RX31\\z', 'RX31');
  miss('RX31\\z', 'RX31x');
});

// 12.7 不支持项：平台不命中；JS 会命中，所以兼容层必须拒绝
test('RE2 拒绝：前瞻/后顾/反向引用/原子/占有/条件/\\Z/\\C/\\K/类交集', () => {
  rejected('RX40(?=X)');
  rejected('RX40(?!X)');
  rejected('(?<=X)RX41');
  rejected('(?<!X)RX41');
  rejected('(RX42)\\1');
  rejected('(?>RX43)');
  rejected('RX44a*+');
  rejected('RX44a++');
  rejected('RX44a?+');
  rejected('RX44a{2,3}+');
  rejected('(?(1)RX45|X)');
  rejected('RX46\\Z');
  rejected('RX47\\C');
  rejected('RX48\\K');
  rejected('RX49[a&&b]');
});

test('RE2 拒绝时 matched=false，避免 JS 误命中', () => {
  const r = testGoRegex('RX40(?=X)', 'RX40X');
  assert.equal(r.ok, false);
  assert.equal(r.matched, false);
});
