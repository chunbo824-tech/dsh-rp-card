import test from 'node:test';
import assert from 'node:assert/strict';
import { importCard, loadAliasTable } from '../lib/card-import.js';

const table = loadAliasTable();

test('外部平台导出：按别名表识别到写卡字段', () => {
  const platform = {
    name: '测试卡',
    sum_info: '简介',
    pre_pt: '主提示词',
    pre_text: '前置词',
    post_tx: '后置词',
    world_bk: [{ key: '_or_A', match_type: 2, key_region: 6, value_region: 1, value: 'V' }],
    open_st: '开场',
    dsc: '不参与触发测试',
    foo: '未知键',
  };

  const result = importCard(platform, 'platform.json', table);
  assert.equal(result.format, 'platform');
  assert.equal(result.ok, true);
  assert.deepEqual(result.mapping, {
    title: 'name',
    summary: 'sum_info',
    ppt: 'pre_pt',
    ptx: 'pre_text',
    post_text: 'post_tx',
    opening_statement: 'open_st',
    wb: 'world_bk',
  });
  assert.equal(result.card.ppt, '主提示词');
  assert.equal(result.card.ptx, '前置词');
  assert.equal(result.card.post_text, '后置词');
  assert.equal(result.card.wb.length, 1);
  assert.ok(result.unknownKeys.includes('foo'));
  assert.ok(result.notUsedKeys.includes('dsc'));
});

test('本地写卡：字段名一致，不做翻译', () => {
  const local = {
    title: '本地卡',
    ppt: '主提示词',
    ptx: '前置词',
    post_text: '后置词',
    wb: [{ key: '_or_A' }],
  };

  const result = importCard(local, 'local.json', table);
  assert.equal(result.format, 'local');
  assert.equal(result.mapping.ppt, 'ppt');
  assert.equal(result.mapping.ptx, 'ptx');
  assert.equal(result.mapping.post_text, 'post_text');
  assert.equal(result.mapping.wb, 'wb');
  assert.equal(result.card.ppt, '主提示词');
});

test('缺少主提示词/世界书时 ok=false，并报告 missing', () => {
  const result = importCard({}, 'empty.json', table);
  assert.equal(result.ok, false);
  assert.ok(result.missing.includes('ppt'));
  assert.ok(result.missing.includes('wb'));
});
