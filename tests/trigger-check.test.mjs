import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { triggerCheckAction } from '../lib/trigger-check.js';

test('trigger_check：静态 + 样例模拟 + 报告 + viewer 数据', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trigger-check-'));
  try {
    const card = {
      title: '测试卡',
      ppt: 'PPT',
      ptx: 'PTX',
      post_text: 'POST',
      wb: [
        { id: 1, group: 'g', match_type: 2, key: '_or_A', key_region: 6, value_region: 1, value: 'VA', enable: true },
        { id: 2, group: 'g', match_type: 3, key: 'RX\\d+', key_region: 2, value_region: 2, value: 'VB', enable: true },
      ],
    };
    fs.writeFileSync(path.join(dir, 'card.json'), JSON.stringify(card), 'utf8');

    const result = triggerCheckAction(
      {
        file: 'card.json',
        mode: 'simulate',
        sampleSource: 'user',
        samples: [{ player: 'A RX12', ai: 'AI A' }],
        windowTurns: 5,
      },
      dir,
    );

    assert.equal(result.ok, true);
    assert.ok(fs.existsSync(result.report), '报告应写入');
    assert.ok(fs.existsSync(result.live), 'viewer 数据应写入');
    assert.equal(result.turns.length, 1);
    assert.ok(result.turns[0].hits.some((h) => h.id === 1));
    assert.ok(result.turns[0].hits.some((h) => h.id === 2));
    assert.equal(result.turns[0].window.messages, 1);
    assert.equal(result.sampleSource, '用户输入');
    assert.equal(result.coverage.entriesHit, 2);
    assert.equal(result.coverage.tokensHit, 1);

    const report = fs.readFileSync(result.report, 'utf8');
    assert.match(report, /本地检查/);
    assert.match(report, /需平台实测/);
    assert.match(report, /覆盖/);
    assert.match(report, /命中体量/);
    assert.match(report, /平均命中/);
    assert.match(report, /wb\[1\]/);
    assert.match(report, /样例来源：用户输入/);

    const live = JSON.parse(fs.readFileSync(result.live, 'utf8'));
    assert.equal(live.kind, 'local-check');
    assert.equal(live.turns.length, 1);
    assert.ok(live.turns[0].system.includes('VA'));
    assert.ok(live.turns[0].pre.includes('VB'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('trigger_check：WB214 进入需平台实测，不改卡', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trigger-check-'));
  try {
    const card = {
      title: '正则卡',
      ppt: 'P',
      ptx: '',
      post_text: '',
      wb: [{ id: 1, group: 'g', match_type: 3, key: 'RX40(?=X)', key_region: 2, value_region: 1, value: 'V', enable: true }],
    };
    const before = JSON.stringify(card);
    fs.writeFileSync(path.join(dir, 'card.json'), before, 'utf8');

    const result = triggerCheckAction({ file: 'card.json', mode: 'static' }, dir);
    assert.equal(result.ok, true);
    assert.equal(result.platformRequired.length, 1);
    assert.equal(result.platformRequired[0].id, 'WB214');
    assert.equal(fs.readFileSync(path.join(dir, 'card.json'), 'utf8'), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('trigger_check：结构预检 + 覆盖列出样例未命中词', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trigger-check-'));
  try {
    const card = {
      title: '死词卡',
      ppt: 'P',
      ptx: '',
      post_text: '',
      wb: [
        { id: 1, group: '关系', match_type: 2, key: '_or_HIT@wb@示例群组上的其他人', key_region: 6, value_region: 1, value: 'V1', enable: true },
        { id: 2, group: '关系', match_type: 2, key: '_or_BROKEN@wb_EX', key_region: 6, value_region: 1, value: 'V2', enable: true },
      ],
    };
    fs.writeFileSync(path.join(dir, 'card.json'), JSON.stringify(card), 'utf8');

    const pre = triggerCheckAction({ file: 'card.json', mode: 'precheck' }, dir);
    assert.equal(pre.ok, true);
    assert.ok(pre.precheck.length > 0);
    assert.equal(pre.live, '');
    assert.match(fs.readFileSync(pre.report, 'utf8'), /结构预检/);

    const sim = triggerCheckAction(
      {
        file: 'card.json',
        mode: 'simulate',
        sampleSource: 'ai',
        rounds: 1,
        samples: [{ player: 'HIT', turn: 1 }],
      },
      dir,
    );
    assert.equal(sim.sampleSource, 'AI 自测');
    assert.equal(sim.rounds, 1);
    assert.equal(sim.coverage.entriesTotal, 2);
    assert.equal(sim.coverage.entriesHit, 1);
    assert.ok(sim.coverage.tokensMissed.some((t) => t.token.includes('示例群组')));
    const report = fs.readFileSync(sim.report, 'utf8');
    assert.match(report, /样例未命中触发词/);
    assert.match(report, /AI 自测/);
    assert.match(report, /诊断 0 条 ≠ 全部触发词有效/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('trigger_check：模拟硬门——必须先问样例来源；用户输入不能空样例', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trigger-check-'));
  try {
    const card = {
      title: '硬门卡',
      ppt: 'P',
      ptx: '',
      post_text: '',
      wb: [{ id: 1, group: 'g', match_type: 2, key: '_or_A', key_region: 6, value_region: 1, value: 'V', enable: true }],
    };
    fs.writeFileSync(path.join(dir, 'card.json'), JSON.stringify(card), 'utf8');

    assert.throws(
      () => triggerCheckAction({ file: 'card.json', mode: 'simulate', samples: [{ player: 'A' }] }, dir),
      /样例来源/,
    );
    assert.throws(
      () => triggerCheckAction({ file: 'card.json', mode: 'simulate', sampleSource: 'user', samples: [] }, dir),
      /没有样例/,
    );
    assert.throws(
      () => triggerCheckAction({ file: 'card.json', mode: 'simulate', sampleSource: 'user', rounds: 3, samples: [{ player: 'A' }] }, dir),
      /样例不足/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
