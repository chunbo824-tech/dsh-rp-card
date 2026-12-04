import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeCard, digestCard, matchEntries, baselineAction, reconcileAction, restoreAction, readManifest,
} from '../lib/reconcile.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rp-reconcile-'));

const card = (over = {}) => ({
  title: '对账测试',
  summary: '一句话',
  ppt: '你是记录员。',
  ptx: '【当前状态】地点：X',
  post_text: '【时间地点】\n时间：X\n地点：X\n\n正文。',
  opening_statement: '开始。',
  wb: [],
  desc: '',
  built_in_css: '',
  rgx_rep: [],
  ai_variable_tmpl: '',
  ai_v_prompt: '',
  ai_v_json: '',
  ext: { ai_variable_enabled: false },
  ...over,
});

// 1. 字段别名归一后，同一内容 hash 相同
{
  const a = digestCard(normalizeCard({
    name: '对账测试', sum_info: '一句话', pre_prompt: '你是记录员。',
    ptx: '【当前状态】地点：X', post_text: '【时间地点】\n时间：X\n地点：X\n\n正文。',
    opening_statement: '开始。', lore_bk: [],
  }));
  const b = digestCard(normalizeCard(card()));
  assert.equal(a.canonicalHash, b.canonicalHash);
}

// 2. 世界书插入一条：只报新增，不因下标位移把旧条目判改
{
  const e = (key, value) => ({ group: 'g', match_type: 2, key, key_region: 6, value_region: 1, value, enable: true });
  const before = digestCard(normalizeCard(card({ wb: [e('_or_A', '甲'), e('_or_B', '乙'), e('_or_C', '丙')] }))).entries;
  const after = digestCard(normalizeCard(card({ wb: [e('_or_NEW', '新'), e('_or_A', '甲'), e('_or_B', '乙'), e('_or_C', '丙')] }))).entries;
  const diff = matchEntries(before, after);
  assert.equal(diff.added.length, 1);
  assert.equal(diff.deleted.length, 0);
  assert.equal(diff.modified.length, 0);
}

// 3. key 改了但正文没改：算修改，不算一删一增
{
  const e = (key) => ({ group: 'g', match_type: 2, key, key_region: 6, value_region: 1, value: '同一段正文', enable: true });
  const before = digestCard(normalizeCard(card({ wb: [e('_or_A')] }))).entries;
  const after = digestCard(normalizeCard(card({ wb: [e('_or_B')] }))).entries;
  const diff = matchEntries(before, after);
  assert.equal(diff.modified.length, 1);
  assert.equal(diff.added.length, 0);
  assert.equal(diff.deleted.length, 0);
}

// 4. 只在 post_text 开头加一个换行：只有 post_text 变化，不波及其它字段
{
  const out = tmp();
  try {
    fs.writeFileSync(path.join(out, 'part-1-writing.json'), JSON.stringify(card(), null, 2));
    baselineAction(out, { source: 'manual' });
    const changed = card({ post_text: '\n' + card().post_text });
    fs.writeFileSync(path.join(out, 'part-1-writing.json'), JSON.stringify(changed, null, 2));
    const report = reconcileAction(out);
    assert.match(report, /post_text：\+1\/-0 行/);
    assert.ok(!/ppt：/.test(report), '其它字段不应被报变化');
    assert.ok(!/世界书：/.test(report), '世界书不应被报变化');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

// 5. 平台字段名变化但内容相同：识别为仅格式变化
{
  const out = tmp();
  try {
    fs.writeFileSync(path.join(out, 'card.json'), JSON.stringify({
      name: '对账测试', sum_info: '一句话', pre_prompt: '你是记录员。',
      ptx: '【当前状态】地点：X', post_text: '【时间地点】\n时间：X\n地点：X\n\n正文。',
      opening_statement: '开始。', lore_bk: [],
    }, null, 2));
    baselineAction(out, { source: 'platform' });
    fs.writeFileSync(path.join(out, 'card.json'), JSON.stringify(card(), null, 2));
    const report = reconcileAction(out);
    assert.match(report, /内容未变（仅字段名\/文件格式变化）/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

// 5b. 平台回传换了文件名但内容相同：识别为路径变化
{
  const out = tmp();
  try {
    const first = path.join(out, 'card.json');
    fs.writeFileSync(first, JSON.stringify(card(), null, 2));
    baselineAction(out, { source: 'platform' });
    fs.renameSync(first, path.join(out, '平台导出-新.json'));
    const report = reconcileAction(out);
    assert.match(report, /card\.json 移到 平台导出-新\.json（内容相同）/);
    assert.match(report, /路径变化 1/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

// 6. 基线 → 修改 → reconcile → baseline → 一致；restore 能回退
{
  const out = tmp();
  try {
    const file = path.join(out, 'part-1-writing.json');
    fs.writeFileSync(file, JSON.stringify(card(), null, 2));
    baselineAction(out, { source: 'upload' });
    const first = readManifest(out).baselineId;
    assert.ok(fs.existsSync(path.join(out, '.card-build', 'baselines', first, 'files', 'part-1-writing.json')));

    const changed = card({ wb: [{ group: 'g', match_type: 2, key: '_or_新', key_region: 6, value_region: 1, value: '新条目', enable: true }] });
    fs.writeFileSync(file, JSON.stringify(changed, null, 2));
    const report = reconcileAction(out);
    assert.match(report, /世界书：\+1\/-0\/~0/);
    assert.match(report, /未更新基线/);

    baselineAction(out, { source: 'manual' });
    assert.match(reconcileAction(out), /与基线 .* 一致/);

    restoreAction(out, { id: first });
    const restored = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(restored.wb.length, 0, 'restore 应回到旧基线内容');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

console.log('reconcile tests passed');
