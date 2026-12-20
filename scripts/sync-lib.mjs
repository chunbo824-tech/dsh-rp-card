import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const validVersion = v => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v);
export const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
export function writeJson(p, value) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  fs.renameSync(tmp, p);
}
export function newer(a, b) {
  if (!validVersion(a) || !validVersion(b)) throw new Error('仅接受正式版本号');
  const x = a.split('.').map(BigInt), y = b.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
// Only project source is copied. Runtime data, credentials and dependencies stay local.
const dirs = new Set(['.agents', '.codex-plugin', 'docs', 'vendor', 'scripts', 'test', 'tests',
  'src', 'skills', 'assets', 'references']);
const rootFile = n => n === '.gitignore' || n === '.upstream-state.json' ||
  /^(?!\.)(?!.*(?:secret|credential|token|\.local\.))[^/]+\.(?:js|mjs|cjs|json|md|toml|ya?ml|txt|ps1|sh|svg)$/i.test(n);
const omitted = n => ['node_modules', '.git', '.npmrc', '.codex', '.sync'].includes(n) ||
  n.startsWith('.env') || n.endsWith('.tmp');
export function tree(root, { omitReport = false } = {}) {
  const files = {};
  function walk(dir, prefix = '') {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name, 'en'))) {
      const n = e.name, rel = prefix ? prefix + '/' + n : n;
      if (omitted(n) || (!prefix && !dirs.has(n) && !rootFile(n)) ||
          (omitReport && rel === 'SYNC-REPORT.md')) continue;
      const p = path.join(dir, n);
      if (e.isSymbolicLink()) throw new Error('拒绝符号链接 ' + rel);
      if (e.isDirectory()) {
        if (!prefix && !dirs.has(n)) continue;
        walk(p, rel);
      } else if (e.isFile()) files[rel] = createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      else throw new Error('不支持的文件类型 ' + rel);
    }
  }
  walk(root);
  return files;
}
export function treeHash(root, options) {
  const entries = Object.entries(tree(root, options)).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}
export function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const rel of Object.keys(tree(src))) {
    const to = path.join(dst, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(src, rel), to);
  }
}
export function baseline(root) {
  const r = spawnSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true });
  let commit = null;
  if (r.status === 0 && path.resolve(r.stdout.trim()).toLowerCase() === path.resolve(root).toLowerCase()) {
    const h = spawnSync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8', windowsHide: true });
    if (h.status === 0) commit = h.stdout.trim();
  }
  return { commit, tree: treeHash(root), version: readJson(path.join(root, '.upstream-state.json')).version };
}
export function assertBaseline(root, frozen) {
  const now = baseline(root);
  if (now.tree !== frozen.tree || now.commit !== frozen.commit || now.version !== frozen.version)
    throw new Error('主项目基线已漂移，请保留候选并重新准备');
}
export function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
// A short-lived lock protects filesystem transitions. Never steal from a live process.
export async function withLock(area, fn) {
  fs.mkdirSync(area, { recursive: true });
  const lock = path.join(area, 'sync.lock');
  const token = randomUUID();
  let acquired = false;
  for (let attempt = 0; attempt < 3 && !acquired; attempt++) {
    try {
      const fd = fs.openSync(lock, 'wx');
      try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() })); }
      finally { fs.closeSync(fd); }
      acquired = true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let owner;
      try {
        owner = readJson(lock);
        if (typeof owner === 'number') owner = { pid: owner };
      } catch {
        if (Date.now() - fs.statSync(lock).mtimeMs < 300000) throw new Error('同步锁正在初始化');
        owner = {};
      }
      if (processAlive(owner.pid)) throw new Error('同步正在运行，PID ' + owner.pid);
      // Serialize stale-lock recovery with a second short-lived lock.
      const reap = lock + '.reap';
      let fd;
      try { fd = fs.openSync(reap, 'wx'); }
      catch {
        let r;
        try { r = readJson(reap); } catch {
          if (Date.now() - fs.statSync(reap).mtimeMs < 300000) throw new Error('同步锁正在恢复');
          r = {};
        }
        if (processAlive(r.pid)) throw new Error('同步锁正在恢复，请稍后重试');
        fs.unlinkSync(reap);
        continue;
      }
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token: randomUUID() }));
        let current;
        try { current = readJson(lock); } catch { current = {}; }
        if (!processAlive(current.pid) && (current.token === owner.token)) fs.unlinkSync(lock);
      } finally { fs.closeSync(fd); fs.unlinkSync(reap); }
    }
  }
  if (!acquired) throw new Error('无法取得同步锁');
  try { return await fn(); }
  finally {
    try { if (readJson(lock).token === token) fs.unlinkSync(lock); } catch { /* 已释放 */ }
  }
}
export function differences(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap(p =>
    a[p] === b[p] ? [] : [{ path: p, change: !a[p] ? 'added' : !b[p] ? 'removed' : 'modified' }]);
}
