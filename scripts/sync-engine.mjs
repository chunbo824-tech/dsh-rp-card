import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validVersion, newer, readJson, writeJson, treeHash, differences, tree,
  copyTree, baseline, assertBaseline } from './sync-lib.mjs';

const MIN = 60000;
const REPORT = 'SYNC-REPORT.md';
const next = {
  preparing: 'status', ready: 'claim', dispatching: 'status', running: 'poll',
  awaiting_test: 'verify', tested: 'review_then_ack', failed: 'retry',
  stalled: 'reconcile_then_retry', blocked: 'archive_then_trigger', acknowledged: 'none'
};
export class SyncEngine {
  constructor({ root, area = path.join(root, '.sync'), source, test, now = Date.now }) {
    Object.assign(this, { root, area, source, test, now });
  }
  dir(v) {
    if (!validVersion(v)) throw new Error('需要正式版本号');
    return path.join(this.area, 'candidates', v);
  }
  file(v, name) { return path.join(this.dir(v), name); }
  project(v) { return this.file(v, 'project'); }
  event(v, type, detail = {}) {
    fs.mkdirSync(this.area, { recursive: true });
    const line = JSON.stringify({ at: new Date(this.now()).toISOString(), version: v, type, ...detail }) + '\n';
    fs.appendFileSync(path.join(this.area, 'events.jsonl'), line);
    if (['ready', 'failed', 'stalled', 'blocked', 'tested', 'acknowledged', 'command_error'].includes(type))
      fs.appendFileSync(path.join(this.area, 'notifications.jsonl'), line);
  }
  save(v, s, type) {
    s.updatedAt = this.now();
    writeJson(this.file(v, 'state.json'), s);
    this.event(v, type || s.status, { status: s.status, ...(s.error ? { error: s.error } : {}) });
    return this.result(v, s);
  }
  load(v) {
    const dir = this.dir(v);
    if (!fs.existsSync(dir)) return null;
    if (!fs.existsSync(this.file(v, 'state.json'))) return { status: 'legacy' };
    return readJson(this.file(v, 'state.json'));
  }
  result(v, s) {
    return { version: v, ...s, project: this.project(v),
      task: path.join(this.project(v), 'docs', 'CODEX-SYNC-TASK.md'),
      next: s.status === 'legacy' ? 'archive_then_trigger' : next[s.status] };
  }
  refresh(v, s) {
    if (!s || s.status === 'legacy') return s;
    if (['dispatching', 'running'].includes(s.status) && this.now() > s.deadline) {
      s.status = 'stalled';
      s.error = '派单或心跳超时，请先在桥接端核实任务是否仍运行';
      this.save(v, s);
    }
    return s;
  }
  status(v) {
    const s = this.refresh(v, this.load(v));
    return s ? this.result(v, s) : { version: v, status: 'absent', next: 'trigger' };
  }
  frozen(v, s) {
    try { assertBaseline(this.root, s.baseline); }
    catch (e) {
      s.status = 'blocked'; s.error = e.message; this.save(v, s);
      throw e;
    }
  }
  async trigger(v) {
    if (!validVersion(v)) throw new Error('需要正式版本号');
    const base = baseline(this.root);
    if (!newer(v, base.version)) {
      if (v === base.version) return { version: v, status: 'baseline', next: 'none' };
      throw new Error('目标版本低于已确认基线');
    }
    let s = this.refresh(v, this.load(v));
    if (s) {
      if (s.status !== 'legacy' && s.status !== 'blocked') this.frozen(v, s);
      return this.result(v, s);
    }
    // Check the explicit published version even for a manual trigger.
    await this.source.published(v);
    s = { status: 'preparing', baseline: base, version: v };
    this.save(v, s);
    try {
      const before = await this.source.snapshot(base.version);
      const after = await this.source.snapshot(v);
      assertBaseline(this.root, base);
      copyTree(this.root, this.project(v));
      const input = path.join(this.project(v), '.sync-input');
      fs.mkdirSync(input);
      fs.cpSync(before, path.join(input, 'before'), { recursive: true });
      fs.cpSync(after, path.join(input, 'after'), { recursive: true });
      const changes = this.source.changes(before, after);
      writeJson(path.join(input, 'changes.json'), changes);
      s.initialTree = treeHash(this.project(v), { omitReport: true });
      s.status = 'ready';
      return this.save(v, s);
    } catch (e) {
      s.status = 'failed'; s.phase = 'prepare'; s.error = e.message;
      this.save(v, s); throw e;
    }
  }
  require(v, states) {
    const s = this.refresh(v, this.load(v));
    if (!s || !states.includes(s.status)) throw new Error('当前状态不允许此操作 ' + (s?.status || 'absent'));
    return s;
  }
  token(s, token) {
    if (!token || s.token !== token) throw new Error('派单令牌不匹配');
  }
  claim(v) {
    const s = this.require(v, ['ready']);
    this.frozen(v, s);
    s.status = 'dispatching'; s.token = randomUUID(); s.deadline = this.now() + 10 * MIN;
    return this.save(v, s);
  }
  dispatched(v, token, thread, turn, model = '', fallback = '') {
    const s = this.require(v, ['dispatching']);
    this.token(s, token); this.frozen(v, s);
    if (!thread || !turn) throw new Error('需要桥接返回的 thread_id 和 turn_id');
    s.status = 'running'; s.threadId = thread; s.turnId = turn;
    s.model = model; s.modelFallback = fallback; s.deadline = this.now() + 30 * MIN;
    return this.save(v, s);
  }
  heartbeat(v, token) {
    const s = this.require(v, ['running']);
    this.token(s, token); this.frozen(v, s); s.deadline = this.now() + 30 * MIN;
    return this.save(v, s, 'heartbeat');
  }
  complete(v, token) {
    const s = this.require(v, ['running', 'dispatching']);
    this.token(s, token); this.frozen(v, s);
    s.status = 'awaiting_test'; delete s.deadline;
    return this.save(v, s);
  }
  fail(v, token, reason) {
    const s = this.require(v, ['dispatching', 'running', 'awaiting_test']);
    this.token(s, token);
    if (!reason) throw new Error('需要失败原因');
    s.status = 'failed'; s.phase = 'dispatch'; s.error = reason;
    return this.save(v, s);
  }
  verify(v) {
    const s = this.require(v, ['awaiting_test', 'tested', 'failed']);
    if (s.status === 'failed' && s.phase !== 'verify') throw new Error('请先完成派单');
    this.frozen(v, s);
    try {
      const project = this.project(v);
      const report = fs.readFileSync(path.join(project, REPORT), 'utf8');
      for (const heading of ['## 变更', '## 测试', '## 限制与跳过'])
        if (!report.includes(heading)) throw new Error('报告缺少 ' + heading);
      if (treeHash(project, { omitReport: true }) === s.initialTree)
        throw new Error('候选没有实际移植改动');
      const changed = differences(tree(this.root, { omitReport: true }), tree(project, { omitReport: true }));
      if (!changed.length) throw new Error('候选没有实际移植改动');
      const hash = treeHash(project);
      const log = this.file(v, 'test.log');
      this.test(project, log);
      if (hash !== treeHash(project)) throw new Error('测试期间候选文件发生变化');
      this.frozen(v, s);
      writeJson(this.file(v, 'tested.json'), { tree: hash, baseline: s.baseline,
        testedAt: this.now(), changed });
      s.status = 'tested'; delete s.error; delete s.phase;
      return this.save(v, s);
    } catch (e) {
      s.status = 'failed'; s.phase = 'verify'; s.error = e.message; this.save(v, s); throw e;
    }
  }
  retry(v, confirmedStopped) {
    const s = this.require(v, ['failed', 'stalled']);
    this.frozen(v, s);
    if ((s.status === 'stalled' || s.phase === 'dispatch') && !confirmedStopped)
      throw new Error('请先核实旧任务停止，再传 --confirm-stopped');
    if (s.phase === 'prepare') throw new Error('准备失败，请 archive 后重新 trigger');
    s.status = 'ready'; delete s.error; delete s.phase; delete s.token;
    delete s.threadId; delete s.turnId; delete s.deadline;
    if (fs.existsSync(this.file(v, 'tested.json'))) fs.unlinkSync(this.file(v, 'tested.json'));
    return this.save(v, s);
  }
  ack(v) {
    const s = this.require(v, ['tested']);
    const receipt = readJson(this.file(v, 'tested.json'));
    if (JSON.stringify(receipt.baseline) !== JSON.stringify(s.baseline) ||
        receipt.tree !== treeHash(this.project(v))) throw new Error('候选与测试记录不一致，请重新 verify');
    if (baseline(this.root).version !== s.baseline.version) throw new Error('已确认基线版本已变更');
    // The human must have copied the reviewed candidate source into the main project.
    if (treeHash(this.root) !== receipt.tree) throw new Error('主项目与已测试候选不一致，请先人工合并');
    this.test(this.root, this.file(v, 'ack-test.log'));
    if (treeHash(this.root) !== receipt.tree || treeHash(this.project(v)) !== receipt.tree)
      throw new Error('确认期间文件发生变化');
    writeJson(path.join(this.root, '.upstream-state.json'),
      { version: v, acknowledgedAt: new Date(this.now()).toISOString(), candidateTree: receipt.tree });
    s.status = 'acknowledged'; return this.save(v, s);
  }
  archive(v, confirmedStopped) {
    const s = this.load(v);
    if (!s) throw new Error('候选不存在');
    if (!confirmedStopped) throw new Error('请核实没有任务使用该目录，再传 --confirm-stopped');
    const dest = path.join(this.area, 'archive', v + '-' + this.now() + '-' + randomUUID());
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(this.dir(v), dest);
    this.event(v, 'archived', { destination: dest });
    return { version: v, status: 'archived', destination: dest, next: 'trigger' };
  }
}
