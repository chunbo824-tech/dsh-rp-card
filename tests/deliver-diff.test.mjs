import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const mod = await import(pathToFileURL(path.resolve(import.meta.dirname, '..', 'index.js')).href);
const registered = {};
const ctx = {
  effect: (fn) => fn(),
  inject: (_d, cb) => cb(ctx),
  get: (n) => ({
    commands: { register: (d) => { registered.command = d; return () => {}; } },
    tools: { register: (d) => { registered.tool = d; return () => {}; } },
    systemPrompt: { section: () => () => {} },
  })[n],
};
mod.apply(ctx);

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-diff-'));
const run = (line) => {
  const r = registered.command.handler({ rawInput: line });
  assert.equal(r.kind, 'success', `命令失败：${line} → ${r.text}`);
  return r.text;
};
const deliver = (line) => JSON.parse(run(line));
const w = (name, data) => {
  const f = path.join(out, name);
  fs.writeFileSync(f, JSON.stringify(data, null, 2));
  return f;
};
const postText = '【时间地点】\n时间：X\n地点：X\n\n【正文】X\n\n【角色信息】\n姓名：X\n\n【记忆区】\n短期：1. X\n\n【行动建议】\n1. X\n2. X\n3. X\n4. 自定义：';
const entry = (i) => ({
  group: '测试',
  match_type: 2,
  key: `_or_测试词${i}`,
  key_region: 6,
  value_region: 1,
  value: `第 ${i} 条测试规则。`,
  enable: true,
});
const base = {
  title: '差异测试',
  ppt: '你是守夜人。',
  ptx: '【当前状态】地点：X',
  post_text: postText,
  opening_statement: '开始。',
  wb: [entry(1), entry(2)],
  desc: '',
  built_in_css: '',
  rgx_rep: [],
  ai_variable_tmpl: '',
  ai_v_prompt: '',
  ai_v_json: '',
  ext: { ai_variable_enabled: false },
};

run(`start --out "${out}" --title 差异测试`);

// 1. 首次交付：无上一版
{
  const r = deliver(`deliver --part writing --file "${w('w1.json', base)}"`);
  assert.equal(r.ok, true);
  assert.match(r.message, /首次交付/);
  assert.ok(!fs.existsSync(path.join(out, '.card-build', 'history', 'writing')), '首次交付不应有快照');
}

// 2. 重复交付：差异为 0，上一版进入快照
{
  const r = deliver(`deliver --part writing --file "${w('w2.json', base)}"`);
  assert.equal(r.ok, true);
  assert.match(r.message, /新增 0 条 \/ 修改 0 条 \/ 删除 0 条/);
  const hist = path.join(out, '.card-build', 'history', 'writing');
  assert.ok(fs.existsSync(hist));
  assert.equal(fs.readdirSync(hist).filter((f) => f.endsWith('.json')).length, 1);
}

// 3. 删除一条但未确认：拦下，不覆盖
{
  const r = deliver(`deliver --part writing --file "${w('w3.json', { ...base, wb: [entry(1)] })}"`);
  assert.equal(r.ok, false);
  assert.match(r.message, /检测到将删除 1 条/);
  assert.ok(r.diagnostics.some((d) => d.id === 'STAGE006'));
  const stage = JSON.parse(fs.readFileSync(path.join(out, 'part-1-writing.json'), 'utf8'));
  assert.equal(stage.wb.length, 2, '被拦下时不得覆盖已有产物');
}

// 4. 带确认再交付：允许删除并记录
{
  const r = deliver(`deliver --part writing --file "${w('w4.json', { ...base, wb: [entry(1)] })}" --confirm-delete`);
  assert.equal(r.ok, true);
  assert.match(r.message, /删除 1 条/);
  const stage = JSON.parse(fs.readFileSync(path.join(out, 'part-1-writing.json'), 'utf8'));
  assert.equal(stage.wb.length, 1);
  const hist = path.join(out, '.card-build', 'history', 'writing');
  assert.equal(fs.readdirSync(hist).filter((f) => f === '.json' || f.endsWith('.json')).length, 2);
}

// 5. 24 条重复正文：build 交付带 RV 只读提示，且不阻断
{
  const out2 = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-rv-'));
  const run2 = (line) => {
    const r = registered.command.handler({ rawInput: line.replaceAll('__OUT__', out2) });
    assert.equal(r.kind, 'success', `命令失败：${line} → ${r.text}`);
    return r.text;
  };
  const deliver2 = (line) => JSON.parse(run2(line));
  const w2 = (name, data) => {
    const f = path.join(out2, name);
    fs.writeFileSync(f, JSON.stringify(data, null, 2));
    return f;
  };
  const repeated = '这是一段重复的规则说明，用来测试跨条目的样板段。'.repeat(3);
  const many = Array.from({ length: 24 }, (_, i) => ({ ...entry(i + 1), value: repeated }));
  run2('start --out "__OUT__" --title RV测试');
  const r = deliver2(`deliver --part writing --file "${w2('many.json', { ...base, wb: many })}"`);
  assert.equal(r.ok, true);
  assert.ok(r.diagnostics.some((d) => ['RV230', 'RV236'].includes(d.id)), '24 条重复正文应出现 RV230/RV236');
  assert.ok(r.diagnostics.filter((d) => ['RV230', 'RV236'].includes(d.id)).every((d) => d.severity !== 'error'), 'build 侧 RV 只提示不阻断');
  fs.rmSync(out2, { recursive: true, force: true });
}

fs.rmSync(out, { recursive: true, force: true });
console.log('deliver diff tests passed');
