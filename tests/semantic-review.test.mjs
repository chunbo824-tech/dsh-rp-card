import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSemanticTasks, collectSemanticResults, semanticStatusText, semanticReportLine, loadSemanticReview, SEM_FILE } from '../lib/semantic.js';

const wbEntry = (key, value, extra = {}) => ({
  group: 'g', match_type: 2, key, key_region: 6, value_region: 1,
  value, depth: 0, probability: 100, enable: true, ...extra,
});

function project() {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-sem-'));
  fs.mkdirSync(path.join(out, '.card-build'), { recursive: true });
  const wb = [
    wbEntry('_or_秘密', '这是秘密：A 知道，B 不知道。途径：偷听。'),
    wbEntry('_or_禁止', '禁止替玩家发言；违反即重写。'),
    wbEntry('_or_暴风城', '暴风城是港口。'),
    wbEntry('_or_无名', '没有类型的世界书条目。'),
  ];
  const stage = { title: '测试', ppt: '你是叙事者。', ptx: '', post_text: '玩家输入已结束。', wb, rgx_rep: [], ext: { ai_variable_enabled: false } };
  fs.writeFileSync(path.join(out, 'stage-1-writing.json'), JSON.stringify(stage, null, 2), 'utf8');
  fs.writeFileSync(path.join(out, '.card-build', 'state.json'), JSON.stringify({ parts: { writing: { files: [{ path: 'stage-1-writing.json' }] } } }), 'utf8');
  const plan = {
    version: 2,
    entries: [
      { index: 1, 类型: 'info', 职责: '知识', 激活: '内容锚', 载体: 'wb' },
      { index: 2, 类型: 'constraint', 职责: '规则', 激活: '内容锚', 载体: 'wb' },
      { index: 3, 类型: 'event', 职责: '知识', 激活: '内容锚', 载体: 'wb' },
      { index: 4, 职责: '知识', 激活: '内容锚', 载体: 'wb' },
    ],
  };
  fs.writeFileSync(path.join(out, '.card-build', 'wb-plan.json'), JSON.stringify(plan, null, 2), 'utf8');
  return { out, wb, stage };
}

// 1. 任务包：只含必评类型；未声明类型与非常驻类型跳过
{
  const { out } = project();
  const text = buildSemanticTasks(out);
  assert.match(text, /2 个单条组/);
  assert.match(text, /未声明类型跳过 1 条/);
  assert.match(text, /类型不在必评 1 条/);
  const dir = path.join(out, '.card-build', 'semantic-tasks');
  const files = fs.readdirSync(dir);
  assert.ok(files.includes('manifest.json'));
  assert.ok(files.some((f) => f.startsWith('single-info')));
  assert.ok(files.some((f) => f.startsWith('single-constraint')));
  assert.ok(!files.some((f) => f.includes('event')));
  const infoTask = JSON.parse(fs.readFileSync(path.join(dir, files.find((f) => f.startsWith('single-info'))), 'utf8'));
  assert.equal(infoTask.items[0].index, 1);
  assert.ok(infoTask.rubric.length >= 3);
  assert.equal(infoTask.dual, true);
}

// 2. 无 wb-plan：任务包为空并提示先补类型
{
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-sem-noplan-'));
  fs.mkdirSync(path.join(out, '.card-build'), { recursive: true });
  const stage = { wb: [wbEntry('_or_甲', '甲')] };
  fs.writeFileSync(path.join(out, 'stage-1-writing.json'), JSON.stringify(stage), 'utf8');
  fs.writeFileSync(path.join(out, '.card-build', 'state.json'), JSON.stringify({ parts: { writing: { files: [{ path: 'stage-1-writing.json' }] } } }), 'utf8');
  const text = buildSemanticTasks(out);
  assert.match(text, /没有任何条目声明类型/);
}

// 3. 回收：引文逐字校验，引文不存在 → 不可执行
{
  const { out } = project();
  const text = collectSemanticResults(out, [
    { bucket: 'single:info', kind: 'single', items: [{ index: 1, verdict: 'pass', quote: 'A 知道，B 不知道' }] },
    { bucket: 'single:constraint', kind: 'single', items: [{ index: 2, verdict: 'pass', quote: '这条原文根本不存在' }] },
  ]);
  assert.match(text, /通过 1/);
  assert.match(text, /不可执行 1/);
  assert.match(text, /引文不存在/);
  const review = loadSemanticReview(out);
  assert.equal(review.entries.find((e) => e.index === 1).verdict, 'pass');
  assert.equal(review.entries.find((e) => e.index === 2).verdict, 'unusable');
  assert.equal(review.summary.unreviewed, 0);
}

// 4. 双评分歧 → 有歧义；冲突组单独计数
{
  const { out } = project();
  collectSemanticResults(out, [
    { bucket: 'single:info', kind: 'single', items: [{ index: 1, verdict: 'pass', quote: '这是秘密' }] },
    { bucket: 'single:info', kind: 'single', items: [{ index: 1, verdict: 'ambiguous', quote: '这是秘密' }] },
    { bucket: 'single:constraint', kind: 'single', items: [{ index: 2, verdict: 'pass', quote: '禁止替玩家发言' }] },
    { bucket: 'conflict:1', kind: 'conflict', items: [{ ids: [1, 2], verdict: 'ambiguous', quote: '这是秘密' }] },
  ]);
  const review = loadSemanticReview(out);
  assert.equal(review.entries.find((e) => e.index === 1).verdict, 'ambiguous');
  assert.equal(review.summary.conflicts, 1);
  assert.equal(review.conflicts[0].verdict, 'ambiguous');
}

// 5. 摘要绑定：正文改过 → 结论标为已过期
{
  const { out } = project();
  collectSemanticResults(out, [
    { bucket: 'single:info', kind: 'single', items: [{ index: 1, verdict: 'pass', quote: '这是秘密' }] },
  ]);
  const stagePath = path.join(out, 'stage-1-writing.json');
  const stage = JSON.parse(fs.readFileSync(stagePath, 'utf8'));
  stage.wb[0].value = '改过的正文：A 知道，C 不知道。';
  fs.writeFileSync(stagePath, JSON.stringify(stage), 'utf8');
  const text = semanticStatusText(out);
  assert.match(text, /已过期 1/);
}

// 6. 没有评审记录：报告行提示怎么跑，且不阻断
{
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-sem-empty-'));
  assert.match(semanticReportLine(out, { wb: [] }), /未跑/);
  assert.match(semanticReportLine(out, { wb: [] }), /不阻断交付/);
}

console.log('semantic review tests passed');
