import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CHILD = fileURLToPath(new URL('../fixtures/host-child.mjs', import.meta.url));
const RESULT_PREFIX = '__DSH_CHILD_RESULT__';

/**
 * 找到当前机器上的 DSH Desktop 宿主（不读 npm 全局旧版 dsh）。
 * 优先使用 DSH 会话注入的环境变量；普通终端下回退到 Windows 默认安装位置。
 * @returns {{ executable: string, installDir: string } | null}
 */
export function resolveCurrentHost(env = process.env) {
  const candidates = [];
  if (env.DSH_NODE_EXECUTABLE && env.DSH_INSTALL_DIR) {
    candidates.push({ executable: env.DSH_NODE_EXECUTABLE, installDir: env.DSH_INSTALL_DIR });
  } else if (env.DSH_INSTALL_DIR) {
    candidates.push({ executable: process.execPath, installDir: env.DSH_INSTALL_DIR });
  }
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    const exe = path.join(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe');
    candidates.push({
      executable: exe,
      installDir: path.join(path.dirname(exe), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'),
    });
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate.executable)) return candidate;
    } catch {
      // 继续尝试下一个候选。
    }
  }
  return null;
}

export function missingHostReason() {
  return '未找到当前 DSH Desktop（需要 DSH_NODE_EXECUTABLE 与 DSH_INSTALL_DIR，或 Windows 默认安装路径）；真实宿主回归测试未运行';
}

/**
 * 用宿主自带的 Electron / Node 运行时执行子脚本，以便能读取 app.asar 里的 Cordis 与服务实现。
 * @param {'smoke' | 'timing' | 'failure'} mode
 */
export function runHostChild(mode, { env = process.env, timeoutMs = 90_000 } = {}) {
  const host = resolveCurrentHost(env);
  if (!host) return { unavailable: true };
  const result = spawnSync(host.executable, [CHILD, mode], {
    env: {
      ...env,
      ELECTRON_RUN_AS_NODE: '1',
      DSH_INSTALL_DIR: host.installDir,
    },
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  return { host, ...result };
}

/** 解析子脚本输出的结果；失败时把 stderr 一并带进断言信息。 */
export function parseHostChild(result, mode) {
  if (result.unavailable) throw new Error(missingHostReason());
  const stdout = String(result.stdout || '');
  const stderr = String(result.stderr || '');
  const detail = `exit=${result.status} signal=${result.signal || ''} error=${result.error || ''}\nstdout:\n${stdout}\nstderr:\n${stderr}`;
  if (result.error) throw new Error(`当前宿主子进程（${mode}）执行失败：${detail}`);
  if (result.status !== 0) throw new Error(`当前宿主子进程（${mode}）返回非零：${detail}`);
  const line = stdout.split(/\r?\n/).find((item) => item.startsWith(RESULT_PREFIX));
  if (!line) throw new Error(`当前宿主子进程（${mode}）没有输出结果标记：${detail}`);
  return JSON.parse(line.slice(RESULT_PREFIX.length));
}
