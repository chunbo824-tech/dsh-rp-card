import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ensureState, readState, writeState, markAwaiting, passPart, failPart, detectChanged,
  changedDependencies, assemble,
} from '../lib/core.js';

function workspace() {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-dep-'));
  ensureState(out, { brief: '依赖测试', type: 'auto', platform: 'test' });
  fs.writeFileSync(path.join(out, 'w.txt'), 'writing v1', 'utf8');
  fs.writeFileSync(path.join(out, 'p.txt'), 'profile built on v1', 'utf8');
  return out;
}

test('上游重交后，基于旧上游交付、仍待验证的下游变 stale 且不能直接 PASS', () => {
  const out = workspace();
  try {
    markAwaiting(out, readState(out), 'writing', ['w.txt']);
    passPart(out, 'writing');
    markAwaiting(out, readState(out), 'profile', ['p.txt']);
    let state = readState(out);
    assert.equal(state.parts.profile.status, 'awaiting_user_validation');
    assert.deepEqual(state.parts.profile.upstreamDigests, { writing: state.parts.writing.digest });

    fs.writeFileSync(path.join(out, 'w.txt'), 'writing v2 changed', 'utf8');
    markAwaiting(out, readState(out), 'writing', ['w.txt']);
    state = readState(out);
    assert.equal(state.parts.profile.status, 'stale', '待验证的下游也必须失效');
    assert.throws(() => passPart(out, 'profile'), /当前部分不能 PASS：第二部分.*stale/);

    passPart(out, 'writing');
    assert.throws(() => passPart(out, 'profile'), /stale/, '上游重新 PASS 不能自动恢复旧下游');

    // 按当前上游重新交付后，才能重新验证通过
    markAwaiting(out, readState(out), 'profile', ['p.txt']);
    state = readState(out);
    assert.equal(state.parts.profile.status, 'awaiting_user_validation');
    assert.equal(state.parts.profile.upstreamDigests.writing, state.parts.writing.digest);
    passPart(out, 'profile');
    assert.equal(readState(out).parts.profile.status, 'pass');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('上游失败或文件被手工改动，同样使待验证的下游失效', () => {
  const a = workspace();
  try {
    markAwaiting(a, readState(a), 'writing', ['w.txt']);
    passPart(a, 'writing');
    markAwaiting(a, readState(a), 'profile', ['p.txt']);
    failPart(a, 'writing', '需要重写');
    assert.equal(readState(a).parts.profile.status, 'stale');
  } finally {
    fs.rmSync(a, { recursive: true, force: true });
  }

  const b = workspace();
  try {
    markAwaiting(b, readState(b), 'writing', ['w.txt']);
    passPart(b, 'writing');
    markAwaiting(b, readState(b), 'profile', ['p.txt']);
    fs.appendFileSync(path.join(b, 'w.txt'), '\nmanual edit', 'utf8');
    assert.deepEqual(detectChanged(b), ['writing']);
    assert.equal(readState(b).parts.profile.status, 'stale');
  } finally {
    fs.rmSync(b, { recursive: true, force: true });
  }
});

test('交付快照与上游摘要不一致时，PASS 与组装都拒绝旧产物', () => {
  const out = workspace();
  try {
    markAwaiting(out, readState(out), 'writing', ['w.txt']);
    passPart(out, 'writing');
    markAwaiting(out, readState(out), 'profile', ['p.txt']);
    const state = readState(out);
    assert.equal(changedDependencies(state, 'profile').length, 0);

    state.parts.writing.digest = 'tampered-upstream-digest';
    writeState(out, state);
    assert.deepEqual(changedDependencies(readState(out), 'profile'), ['writing']);
    assert.throws(() => passPart(out, 'profile'), /基于旧版上游（第一部分/);
    assert.equal(readState(out).parts.profile.status, 'stale');

    // 即使状态被手工改成全部 pass，摘要不一致也不得组装
    const forged = readState(out);
    forged.parts.profile.status = 'pass';
    forged.parts.chat.status = 'pass';
    forged.parts.profile.upstreamDigests = { writing: 'old-digest' };
    writeState(out, forged);
    assert.throws(() => assemble(out), /无法组装：第二部分.*基于旧版上游（第一部分/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('升级前的旧状态没有交付快照时仍可正常 PASS（向后兼容）', () => {
  const out = workspace();
  try {
    markAwaiting(out, readState(out), 'writing', ['w.txt']);
    passPart(out, 'writing');
    markAwaiting(out, readState(out), 'profile', ['p.txt']);
    const state = readState(out);
    delete state.parts.profile.upstreamDigests;
    writeState(out, state);
    passPart(out, 'profile');
    assert.equal(readState(out).parts.profile.status, 'pass');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
