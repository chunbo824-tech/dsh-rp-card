#!/usr/bin/env node
// 发布前宿主组合预检（开发用，不随 npm 包分发）。
// 说明：桌面 profile 名为 desktop 时，DSH CLI 会拒绝由命令行读取；这里不碰产品 profile，
// 而是用当前安装的 DSH CLI 在临时目录组合一个只启用 dsh-rp-card 的沙箱 profile，
// 运行 `--dump-config` 验证：engines.dsh 未被拒绝、cordis.patch.yml 命中、没有未命中 patch 警告。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const PROFILE = 'rp-card-preflight';

function resolveHost() {
  const candidates = [];
  if (process.env.DSH_NODE_EXECUTABLE && process.env.DSH_INSTALL_DIR) {
    candidates.push({ executable: process.env.DSH_NODE_EXECUTABLE, installDir: process.env.DSH_INSTALL_DIR, source: 'DSH 会话环境' });
  } else if (process.env.DSH_INSTALL_DIR) {
    candidates.push({ executable: process.execPath, installDir: process.env.DSH_INSTALL_DIR, source: 'DSH_INSTALL_DIR + 当前 Node' });
  }
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const exe = path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe');
    candidates.push({
      executable: exe,
      installDir: path.join(path.dirname(exe), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'),
      source: 'Windows 默认安装路径',
    });
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate.executable)) return candidate;
    } catch {
      // 尝试下一个候选。
    }
  }
  return null;
}

function runCli(host, args, env) {
  const bin = path.join(host.installDir, 'lib', 'bin.js');
  return spawnSync(host.executable, [bin, ...args], {
    env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
}

function removeLink(link) {
  if (!link) return;
  try {
    fs.unlinkSync(link);
    return;
  } catch {
    // Windows 目录联接可能需要 rmdir；只移除链接本身，绝不递归删除真实插件目录。
  }
  try {
    fs.rmdirSync(link);
  } catch {
    // 清理失败不覆盖主流程的结果。
  }
}

function main() {
  const host = resolveHost();
  if (!host) {
    console.error('未找到当前 DSH Desktop。请在 DSH 会话中运行（会提供 DSH_NODE_EXECUTABLE 与 DSH_INSTALL_DIR），或确认已安装 DSH Desktop。');
    return 1;
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const range = manifest.engines && manifest.engines.dsh;
  if (typeof range !== 'string' || !range.trim()) {
    console.error('package.json 缺少非空的 engines.dsh；请先声明支持的 DSH 版本范围。');
    return 1;
  }

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-rp-card-preflight-'));
  const profileDir = path.join(home, 'profiles', PROFILE);
  const linkDir = path.join(profileDir, 'node_modules');
  const link = path.join(linkDir, 'dsh-rp-card');
  let linked = false;
  try {
    fs.mkdirSync(linkDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-rp-card-preflight',
      private: true,
      dsh: { profile: { bundles: ['dsh-rp-card'] } },
    }, null, 2) + '\n', 'utf8');
    fs.symlinkSync(ROOT, link, process.platform === 'win32' ? 'junction' : 'dir');
    linked = true;

    const env = { ...process.env, DSH_HOME: home };
    delete env.DSH_PROFILE;
    delete env.DSH_PROFILE_DIR;
    delete env.DSH_SNAPSHOT;

    const versionResult = runCli(host, ['--version'], env);
    if (versionResult.error || versionResult.status !== 0) {
      console.error(`读取 DSH 版本失败（来源：${host.source}）：${versionResult.error || versionResult.stderr || versionResult.stdout}`);
      return 1;
    }
    const version = String(versionResult.stdout || '').trim().split(/\r?\n/).pop();

    const dumpResult = runCli(host, ['--profile', PROFILE, '--dump-config'], env);
    const stdout = String(dumpResult.stdout || '');
    const stderr = String(dumpResult.stderr || '');
    if (dumpResult.error || dumpResult.status !== 0) {
      console.error(`DSH ${version} 组合预检失败（退出码 ${dumpResult.status}，来源：${host.source}）：\n${stderr}${stdout}`);
      return 1;
    }
    const problems = stderr.split(/\r?\n/).map((line) => line.trim()).filter((line) => (
      /patch: entry .* not found/i.test(line)
      || /skipping profile bundle/i.test(line)
      || /disabling profile plugin/i.test(line)
    ));
    if (problems.length > 0) {
      console.error(`DSH ${version} 组合预检发现告警：\n${problems.join('\n')}`);
      return 1;
    }
    const hasRow = /^-\s+id:\s+['"]?rp-card['"]?\s*$/m.test(stdout)
      && /^\s+name:\s+['"]?dsh-rp-card['"]?\s*$/m.test(stdout);
    if (!hasRow) {
      console.error(`DSH ${version} 的 dump 输出中没有找到 rp-card / dsh-rp-card 行：\n${stderr}${stdout}`);
      return 1;
    }
    console.log(`DSH ${version} 组合预检通过（来源：${host.source}）：engines.dsh=${range} 未被拒绝，沙箱 profile 命中 rp-card 行，未发现未命中 patch 警告。`);
    return 0;
  } catch (error) {
    console.error(error && error.stack ? error.stack : String(error));
    return 1;
  } finally {
    if (linked) removeLink(link);
    try {
      fs.rmSync(home, { recursive: true, force: true });
    } catch {
      // 临时目录清理失败不影响检查结论。
    }
  }
}

process.exitCode = main();
