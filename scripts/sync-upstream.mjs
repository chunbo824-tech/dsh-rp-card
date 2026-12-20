import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { SyncEngine } from './sync-engine.mjs';
import { withLock, readJson, validVersion } from './sync-lib.mjs';
import { latest, published, snapshot, sourceChanges, npm } from './sync-source.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const area = path.join(root, '.sync');
function test(project, log) {
  // Install dependencies without running package lifecycle scripts when needed.
  if (!fs.existsSync(path.join(project, 'node_modules'))) {
    npm(['ci', '--ignore-scripts', '--registry=https://registry.npmjs.org',
      '--cache', path.join(area, 'npm-cache')], project, false, 600000);
  }
  const cli = process.env.npm_execpath;
  if (!cli || !fs.existsSync(cli)) throw new Error('请通过 npm run sync:upstream 运行');
  const fd = fs.openSync(log, 'w');
  try {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^npm_config_allow[-_]scripts$/i.test(k)) delete env[k];
    const r = spawnSync(process.execPath, [cli, 'test'], { cwd: project, env,
      stdio: ['ignore', fd, fd], timeout: 900000, windowsHide: true });
    if (r.error || r.status !== 0) throw new Error('测试失败或超时，请查看 ' + log);
  } finally { fs.closeSync(fd); }
}
const source = {
  published: v => published(v, root, area),
  snapshot: v => snapshot(v, root, area),
  changes: sourceChanges
};
const engine = new SyncEngine({ root, area, source, test });
const [mode = 'check', v, ...args] = process.argv.slice(2);
const stopped = args.includes('--confirm-stopped');
try {
  const result = await withLock(area, async () => {
    switch (mode) {
      case 'check': return { baseline: readJson(path.join(root, '.upstream-state.json')).version,
        latest: latest(root, area) };
      case 'prepare': return engine.trigger(v || latest(root, area));
      case 'trigger': return engine.trigger(v);
      case 'status': return engine.status(v);
      case 'claim': return engine.claim(v);
      case 'dispatched': return engine.dispatched(v, ...args);
      case 'heartbeat': return engine.heartbeat(v, ...args);
      case 'complete': return engine.complete(v, ...args);
      case 'fail': return engine.fail(v, args[0], args.slice(1).join(' '));
      case 'verify': return engine.verify(v);
      case 'retry': return engine.retry(v, stopped);
      case 'ack': return engine.ack(v);
      case 'archive': return engine.archive(v, stopped);
      case 'watch': case 'run': case 'resume':
        throw new Error('旧入口已退役，请使用 trigger、claim 和桥接派单流程');
      default: throw new Error('未知命令 ' + mode);
    }
  });
  console.log(JSON.stringify(result, null, 2));
} catch (e) {
  try { engine.event(validVersion(v) ? v : null, 'command_error', { command: mode, error: e.message }); }
  catch { /* 保留原始错误 */ }
  console.error(JSON.stringify({ status: 'error', command: mode, error: e.message }));
  process.exitCode = 1;
}
