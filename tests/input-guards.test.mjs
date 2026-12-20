import test from 'node:test';
import assert from 'node:assert/strict';
import { lintStageJson } from '../lib/core.js';

const base = {
  title: 't', ppt: 'p', ptx: 'x', post_text: 'y', opening_statement: 'o',
  desc: '', built_in_css: '', ai_variable_tmpl: '', ai_v_prompt: '', ai_v_json: '',
  wb: [], rgx_rep: [], ext: { ai_variable_enabled: false },
};

test('lintStageJson：缺失或 null 的 ext 只报 STAGE003，不抛异常', () => {
  const missing = { ...base };
  delete missing.ext;
  const d1 = lintStageJson('writing', missing);
  assert.ok(d1.some((x) => x.id === 'STAGE003' && x.severity === 'error'));

  const d2 = lintStageJson('writing', { ...base, ext: null });
  assert.ok(d2.some((x) => x.id === 'STAGE003'));
});

test('lintStageJson：wb 非数组或含无效条目时只报 STAGE 诊断，不抛异常', () => {
  for (const wb of [{}, 5, 'text', null]) {
    const d = lintStageJson('writing', { ...base, wb });
    assert.ok(d.some((x) => x.id === 'STAGE002'), `wb=${String(wb)} 应报 STAGE002`);
    assert.ok(d.some((x) => x.id === 'STAGE003') === false);
  }
  const withBadEntry = lintStageJson('writing', { ...base, wb: [null, { value: '正文' }] });
  assert.ok(withBadEntry.some((x) => x.id === 'STAGE005'));
  assert.doesNotThrow(() => lintStageJson('writing', null));
  assert.doesNotThrow(() => lintStageJson('chat', { ...base, built_in_css: null }));
  assert.doesNotThrow(() => lintStageJson('profile', {}));
});
