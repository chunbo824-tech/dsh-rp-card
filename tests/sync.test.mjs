import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SyncEngine } from '../scripts/sync-engine.mjs';
import { copyTree, treeHash, newer, withLock, readJson, writeJson } from '../scripts/sync-lib.mjs';

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-sync-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'project'), src = path.join(tmp, 'upstream');
  fs.mkdirSync(root); fs.mkdirSync(src);
  writeJson(path.join(root, '.upstream-state.json'), { version: '1.0.0' });
  writeJson(path.join(root, 'package.json'), { name: 'fixture' });
  fs.writeFileSync(path.join(root, 'app.js'), 'before');
  fs.writeFileSync(path.join(src, 'README.md'), 'upstream');
  let time = 1000000, snapshots = 0, tests = 0;
  const engine = new SyncEngine({ root, now: () => time,
    source: { published: async v => { if (v !== '1.1.0') throw new Error('未发布'); },
      snapshot: async () => { snapshots++; return src; }, changes: () => [{ path: 'app.js', change: 'modified' }] },
    test: () => { tests++; } });
  return { root, engine, tick: n => { time += n; }, counts: () => ({ snapshots, tests }) };
}
async function dispatched(e) {
  await e.trigger('1.1.0');
  const c = e.claim('1.1.0');
  e.dispatched('1.1.0', c.token, 'thread', 'turn', 'luna', 'fallback');
  return c.token;
}
function edit(e) {
  fs.writeFileSync(path.join(e.project('1.1.0'), 'app.js'), 'after');
  fs.writeFileSync(path.join(e.project('1.1.0'), 'SYNC-REPORT.md'),
    '## 变更\n修改逻辑\n## 测试\n测试通过\n## 限制与跳过\n无\n');
}
test('formal versions and explicit published target', async t => {
  const { engine: e } = fixture(t);
  assert(newer('1.10.0', '1.9.9'));
  assert.throws(() => newer('1.2.0-beta', '1.0.0'));
  await assert.rejects(e.trigger('1.2.0'), /未发布/);
  await assert.rejects(e.trigger('../escape'), /版本/);
  assert.equal((await e.trigger('1.0.0')).status, 'baseline');
});
test('trigger is idempotent and dispatch requires a unique claim', async t => {
  const { engine: e, counts } = fixture(t);
  assert.equal((await e.trigger('1.1.0')).status, 'ready');
  assert.equal((await e.trigger('1.1.0')).next, 'claim');
  assert.equal(counts().snapshots, 2);
  const c = e.claim('1.1.0');
  assert.throws(() => e.claim('1.1.0'));
  assert.throws(() => e.dispatched('1.1.0', 'wrong', 'a', 'b'));
  e.dispatched('1.1.0', c.token, 'a', 'b', 'luna', 'fallback');
  assert.equal((await e.trigger('1.1.0')).next, 'poll');
  assert.equal(e.status('1.1.0').modelFallback, 'fallback');
});
test('expired dispatch and running turns require reconciliation before retry', async t => {
  const { engine: e, tick } = fixture(t);
  const token = await dispatched(e);
  tick(31 * 60000);
  assert.equal(e.status('1.1.0').status, 'stalled');
  assert.throws(() => e.heartbeat('1.1.0', token));
  assert.throws(() => e.retry('1.1.0', false), /停止/);
  assert.equal(e.retry('1.1.0', true).status, 'ready');
  const c = e.claim('1.1.0');
  tick(11 * 60000);
  assert.equal(e.status('1.1.0').status, 'stalled');
  assert.throws(() => e.complete('1.1.0', c.token));
});
test('baseline drift blocks recovery and archive preserves the candidate', async t => {
  const { root, engine: e } = fixture(t);
  await e.trigger('1.1.0');
  fs.writeFileSync(path.join(root, 'app.js'), 'external edit');
  await assert.rejects(e.trigger('1.1.0'), /漂移/);
  assert.equal(e.status('1.1.0').status, 'blocked');
  assert.throws(() => e.claim('1.1.0'));
  assert.throws(() => e.archive('1.1.0', false));
  const a = e.archive('1.1.0', true);
  assert(fs.existsSync(a.destination));
  assert.equal((await e.trigger('1.1.0')).status, 'ready');
});
test('empty migration and report omissions fail visibly', async t => {
  const { engine: e, counts } = fixture(t);
  const token = await dispatched(e);
  e.complete('1.1.0', token);
  assert.throws(() => e.verify('1.1.0'), /ENOENT/);
  assert.equal(e.status('1.1.0').status, 'failed');
  fs.writeFileSync(path.join(e.project('1.1.0'), 'SYNC-REPORT.md'), '## 变更\n## 测试\n## 限制与跳过\n');
  assert.throws(() => e.verify('1.1.0'), /没有实际/);
  assert.equal(counts().tests, 0);
  edit(e);
  assert.equal(e.verify('1.1.0').status, 'tested');
});
test('tested tree must match candidate and manually merged main tree at ack', async t => {
  const { root, engine: e, counts } = fixture(t);
  const token = await dispatched(e);
  edit(e); e.complete('1.1.0', token); e.verify('1.1.0');
  assert.equal(readJson(e.file('1.1.0', 'tested.json')).tree, treeHash(e.project('1.1.0')));
  assert.throws(() => e.ack('1.1.0'), /人工合并/);
  fs.appendFileSync(path.join(e.project('1.1.0'), 'app.js'), ' changed');
  assert.throws(() => e.ack('1.1.0'), /测试记录/);
  e.verify('1.1.0');
  copyTree(e.project('1.1.0'), root);
  assert.equal(e.ack('1.1.0').status, 'acknowledged');
  assert.equal(readJson(path.join(root, '.upstream-state.json')).version, '1.1.0');
  assert.equal(counts().tests, 3);
});
test('dispatch failure is visible and retries preserve work', async t => {
  const { engine: e } = fixture(t);
  const token = await dispatched(e);
  edit(e);
  e.fail('1.1.0', token, 'bridge failed');
  assert.equal(e.status('1.1.0').error, 'bridge failed');
  assert.throws(() => e.retry('1.1.0', false));
  e.retry('1.1.0', true);
  assert.equal(fs.readFileSync(path.join(e.project('1.1.0'), 'app.js'), 'utf8'), 'after');
  assert(fs.readFileSync(path.join(e.area, 'events.jsonl'), 'utf8').includes('bridge failed'));
  assert(fs.readFileSync(path.join(e.area, 'notifications.jsonl'), 'utf8').includes('bridge failed'));
});
test('heartbeat refuses a changed baseline', async t => {
  const { root, engine: e } = fixture(t);
  const token = await dispatched(e);
  fs.writeFileSync(path.join(root, 'app.js'), 'drift');
  assert.throws(() => e.heartbeat('1.1.0', token), /漂移/);
  assert.equal(e.status('1.1.0').status, 'blocked');
});
test('test failures cannot be acknowledged', async t => {
  const { engine: e } = fixture(t);
  const token = await dispatched(e);
  edit(e); e.complete('1.1.0', token);
  e.test = () => { throw new Error('test failed'); };
  assert.throws(() => e.verify('1.1.0'), /test failed/);
  assert.equal(e.status('1.1.0').status, 'failed');
  assert.throws(() => e.ack('1.1.0'));
});
test('live locks are protected and dead locks recover', async t => {
  const { root } = fixture(t);
  const area = path.join(root, '.sync');
  fs.mkdirSync(area);
  const lock = path.join(area, 'sync.lock');
  writeJson(lock, { pid: process.pid, token: 'live' });
  await assert.rejects(withLock(area, () => {}), /正在运行/);
  writeJson(lock, { pid: 2147483647, token: 'dead' });
  writeJson(lock + '.reap', { pid: 2147483647 });
  assert.equal(await withLock(area, () => 42), 42);
  assert(!fs.existsSync(lock));
});
