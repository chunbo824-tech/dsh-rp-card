import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as tar from 'tar';
import { validVersion, readJson, writeJson, tree, differences } from './sync-lib.mjs';

const registry = 'https://registry.npmjs.org';
export function npm(args, cwd, inherit = false, timeout = 180000) {
  const cli = process.env.npm_execpath;
  if (!cli || !fs.existsSync(cli)) throw new Error('请通过 npm run sync:upstream 运行');
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^npm_config_allow[-_]scripts$/i.test(k)) delete env[k];
  const r = spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8',
    stdio: inherit ? 'inherit' : 'pipe', maxBuffer: 16 * 1024 * 1024, timeout, windowsHide: true });
  if (r.error || r.status !== 0) throw new Error(r.error?.message || r.stderr || 'npm 执行失败');
  return r.stdout;
}
function view(spec, field, root, area) {
  const value = JSON.parse(npm(['view', spec, field, '--json', '--registry=' + registry,
    '--cache', path.join(area, 'npm-cache'), '--fetch-retries=1', '--fetch-timeout=15000'], root));
  return Array.isArray(value) && value.length === 1 ? value[0] : value;
}
export function latest(root, area) {
  const v = view('dsh-rp-card', 'dist-tags.latest', root, area);
  if (!validVersion(v)) throw new Error('latest 不是正式版本');
  return v;
}
export function published(v, root, area) {
  if (!validVersion(v)) throw new Error('仅接受正式版本号');
  if (view('dsh-rp-card@' + v, 'version', root, area) !== v) throw new Error('目标版本尚未发布');
}
export async function snapshot(version, root, area) {
  if (!validVersion(version)) throw new Error('无效版本');
  const dir = path.join(area, 'snapshots', version);
  const done = path.join(dir, 'verified.json');
  const pkg = path.join(dir, 'package');
  if (fs.existsSync(done)) {
    const receipt = readJson(done);
    const archive = path.join(dir, 'dsh-rp-card-' + version + '.tgz');
    const integrity = 'sha512-' + createHash('sha512').update(fs.readFileSync(archive)).digest('base64');
    if (receipt.version !== version || integrity !== receipt.integrity || !fs.existsSync(pkg))
      throw new Error('缓存完整性异常，请检查 ' + dir);
    if (receipt.tree && receipt.tree !== digestFiles(pkg)) throw new Error('快照文件已变更，请检查 ' + dir);
    if (receipt.tree) return pkg;
    // Upgrade a legacy cache only after checking registry integrity and the archive contents.
    if (view('dsh-rp-card@' + version, 'dist', root, area).integrity !== integrity)
      throw new Error('旧快照与 registry 不一致');
    await validateArchive(archive);
    const temp = fs.mkdtempSync(path.join(dir, 'verify-'));
    try {
      await tar.x({ file: archive, cwd: temp, strict: true });
      const hash = digestFiles(path.join(temp, 'package'));
      if (hash !== digestFiles(pkg)) throw new Error('旧快照文件已变更');
      writeJson(done, { ...receipt, tree: hash });
      return pkg;
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }
  fs.mkdirSync(dir, { recursive: true });
  const dist = view('dsh-rp-card@' + version, 'dist', root, area);
  if (!/^sha512-[A-Za-z0-9+/]+=*$/.test(dist.integrity || '')) throw new Error('缺少 SHA-512');
  const packed = JSON.parse(npm(['pack', 'dsh-rp-card@' + version, '--json', '--ignore-scripts',
    '--registry=' + registry, '--cache', path.join(area, 'npm-cache'), '--pack-destination', dir], root));
  const name = packed[0]?.filename;
  if (name !== 'dsh-rp-card-' + version + '.tgz') throw new Error('异常压缩包名称');
  const archive = path.join(dir, name);
  if ('sha512-' + createHash('sha512').update(fs.readFileSync(archive)).digest('base64') !== dist.integrity)
    throw new Error('压缩包完整性校验失败');
  await validateArchive(archive);
  if (fs.existsSync(pkg)) throw new Error('存在未完成的快照，请检查 ' + dir);
  await tar.x({ file: archive, cwd: dir, strict: true });
  if (readJson(path.join(pkg, 'package.json')).version !== version) throw new Error('包版本不匹配');
  writeJson(done, { version, integrity: dist.integrity, tree: digestFiles(pkg) });
  return pkg;
}
async function validateArchive(archive) {
  let bad = false, count = 0, size = 0;
  await tar.t({ file: archive, strict: true, onReadEntry(e) {
    count++; size += e.size;
    if (!['File', 'Directory'].includes(e.type) || !/^package(?:\/[^\\/:]+)*\/?$/.test(e.path) ||
        e.path.split('/').includes('..') || count > 10000 || size > 100 * 1024 * 1024) bad = true;
  } });
  if (bad) throw new Error('压缩包包含不允许的条目');
}
// Upstream packages include arbitrary paths outside the project source allowlist.
function digestFiles(dir) {
  const entries = [];
  function walk(base, prefix = '') {
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      const p = path.join(base, e.name), rel = prefix + e.name;
      if (e.isSymbolicLink()) throw new Error('快照包含符号链接');
      if (e.isDirectory()) walk(p, rel + '/');
      else if (e.isFile()) entries.push([rel, createHash('sha256').update(fs.readFileSync(p)).digest('hex')]);
      else throw new Error('异常快照条目');
    }
  }
  walk(dir);
  entries.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}
export function sourceChanges(a, b) {
  const all = dir => {
    const out = {};
    function walk(base, prefix = '') {
      for (const e of fs.readdirSync(base, { withFileTypes: true })) {
        const p = path.join(base, e.name), rel = prefix + e.name;
        if (e.isSymbolicLink()) throw new Error('快照包含符号链接');
        if (e.isDirectory()) walk(p, rel + '/');
        else if (e.isFile()) out[rel] = createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      }
    }
    walk(dir); return out;
  };
  return differences(all(a), all(b));
}
