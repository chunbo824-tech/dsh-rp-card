import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AUTOMATION_MODES, AUTOMATION_LABELS, normalizeAutomationMode, automationLabel,
  getAutomationMode, setAutomationMode, ensureState, readState, writeState,
  missingPrerequisites,
} from '../lib/core.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rp-mode-'));

// 1. 归一：英文、中文都认；不认识返回空
assert.deepEqual(AUTOMATION_MODES, ['auto', 'semi', 'manual']);
assert.equal(normalizeAutomationMode('auto'), 'auto');
assert.equal(normalizeAutomationMode('全自动'), 'auto');
assert.equal(normalizeAutomationMode('半自动'), 'semi');
assert.equal(normalizeAutomationMode('手动'), 'manual');
assert.equal(normalizeAutomationMode('bogus'), '');
assert.equal(automationLabel('auto'), '全自动');
assert.equal(automationLabel(''), '半自动');
assert.equal(AUTOMATION_LABELS.manual, '手动');

// 2. 新状态默认 semi；缺字段的旧状态读出来按 semi
{
  const out = tmp();
  const st = ensureState(out, { brief: '测试', type: 'auto', platform: 'x' });
  assert.equal(st.automationMode, 'semi');
  assert.equal(getAutomationMode(st), 'semi');
  const legacy = { ...st };
  delete legacy.automationMode;
  assert.equal(getAutomationMode(legacy), 'semi');
  fs.rmSync(out, { recursive: true, force: true });
}

// 3. set 持久化，非法值报错
{
  const out = tmp();
  const st = ensureState(out, { brief: '测试', type: 'auto', platform: 'x' });
  assert.equal(setAutomationMode(st, 'auto'), 'auto');
  writeState(out, st);
  assert.equal(getAutomationMode(readState(out)), 'auto');
  assert.throws(() => setAutomationMode(st, '全手动'), /未知自动化模式/);
  fs.rmSync(out, { recursive: true, force: true });
}

// 4. 前置依赖：auto 允许“已交付待验证”，semi 必须 PASS
{
  const st = (mode, statuses) => ({
    automationMode: mode,
    dependencies: { profile: ['writing'], chat: ['writing', 'profile'] },
    parts: Object.fromEntries(Object.entries(statuses).map(([k, v]) => [k, { status: v }])),
  });
  assert.deepEqual(missingPrerequisites(st('semi', { writing: 'awaiting_user_validation' }), 'profile'), ['writing']);
  assert.deepEqual(missingPrerequisites(st('semi', { writing: 'pass' }), 'profile'), []);
  assert.deepEqual(missingPrerequisites(st('auto', { writing: 'awaiting_user_validation' }), 'profile'), []);
  assert.deepEqual(missingPrerequisites(st('auto', { writing: 'not_started' }), 'profile'), ['writing']);
  assert.deepEqual(missingPrerequisites(st('auto', { writing: 'awaiting_user_validation', profile: 'awaiting_user_validation' }), 'chat'), []);
}

// 5. 命令端到端：start → mode auto → status
{
  const mod = await import(pathToFileURL(path.resolve(import.meta.dirname, '..', 'index.js')).href);
  const registered = {};
  const ctx = {
    effect: (fn) => fn(),
    inject: (_d, cb) => cb(ctx),
    get: (n) => ({
      commands: { register: (d) => { registered.command = d; return () => {}; } },
      tools: { register: (d) => { registered.tool = d; return () => {}; } },
      systemPrompt: { section: (s) => { registered.prompt = s; return () => {}; } },
    })[n],
  };
  mod.apply(ctx);
  const out = tmp();
  const run = (line) => registered.command.handler({ rawInput: line });
  assert.equal(run(`start --out "${out}" --title 模式卡`).kind, 'success');

  const set = run(`mode auto --out "${out}"`);
  assert.equal(set.kind, 'success');
  assert.match(set.text, /全自动/);

  const status = run(`status --out "${out}"`);
  assert.equal(status.kind, 'success');
  assert.equal(JSON.parse(status.text).automationMode, 'auto');
  assert.equal(JSON.parse(status.text).automationLabel, '全自动');

  const bad = run(`mode bogus --out "${out}"`);
  assert.equal(bad.kind, 'error');
  assert.match(bad.text, /未知自动化模式/);
  fs.rmSync(out, { recursive: true, force: true });
}

console.log('automation mode tests passed');
