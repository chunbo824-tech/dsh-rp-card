import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 风月常用网址设置（card_platform）
 * 只负责格式校验、归一与持久化，不联网验证可达性，也不驱动浏览器。
 * 登录状态跟着浏览器域名走，所以用哪个网址由用户确认，不自动换域名或抓取地址发布页。
 */

export const DEFAULT_PLATFORM_URL = 'https://fengyue.ai';
export const PLATFORM_ACTIONS = ['status', 'set_url', 'reset'];

const CONFIRM_HINT = '尚未确认常用网址。请先问用户平时用哪个网址打开风月：默认是 https://fengyue.ai，用户确认默认或给出自己的网址后，调用 set_url 记住，之后不再重复询问。';

function dshDir() {
  // 与图像设置一致：测试可用 RP_CARD_DSH_DIR 指到临时目录，不碰真实 ~/.dsh
  return process.env.RP_CARD_DSH_DIR || path.join(os.homedir(), '.dsh');
}

export function platformStatePath() {
  return path.join(dshDir(), 'rp-card-platform.json');
}

/**
 * 把用户输入整理成根地址：只允许 http/https，去掉路径、查询串、锚点与账号密码。
 * 不改写 www（是否带 www 可能对应不同站点或网络结果，保留用户填写的域名）。
 */
export function normalizePlatformUrl(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) {
    throw new Error('没有收到常用网址。原因：网址为空。两条路：① 确认使用默认网址 https://fengyue.ai；② 粘贴浏览器地址栏里平时打开风月的完整网址。');
  }
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) {
    throw new Error('网址里含有空白或控制字符。原因：复制时可能带入了多余内容。两条路：① 只保留浏览器地址栏里的网址再试；② 改用默认网址 https://fengyue.ai。');
  }

  let candidate = raw;
  if (raw.startsWith('//')) candidate = `https:${raw}`;
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) candidate = `https://${raw}`;

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('网址格式不正确。原因：它不是浏览器能识别的网址。两条路：① 粘贴浏览器地址栏里能打开风月的完整网址；② 改用默认网址 https://fengyue.ai。');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('只支持 http 或 https 网址。原因：其他协议不能作为风月网页入口。两条路：① 换成以 https:// 开头的常用网址；② 改用默认网址 https://fengyue.ai。');
  }
  if (!parsed.hostname) {
    throw new Error('网址缺少域名。原因：无法确定要打开哪个网站。两条路：① 粘贴浏览器地址栏里的完整网址；② 改用默认网址 https://fengyue.ai。');
  }
  if (parsed.username || parsed.password) {
    throw new Error('网址里不能带账号或密码。原因：登录应在浏览器里由用户自己完成，网址配置不保存凭据。两条路：① 删除网址开头的账号密码部分，只保留域名；② 改用默认网址并手动登录。');
  }
  return parsed.origin;
}

function readStored() {
  try {
    const data = JSON.parse(fs.readFileSync(platformStatePath(), 'utf8'));
    if (!data || data.confirmed !== true || typeof data.url !== 'string') return null;
    let normalized;
    try { normalized = normalizePlatformUrl(data.url); } catch { return null; }
    return { ...data, url: normalized };
  } catch {
    return null;
  }
}

function writeStored(data) {
  const file = platformStatePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

/** 当前生效的常用网址；未确认时给出默认值并标记 needsSetup。 */
export function platformSiteStatus() {
  const stored = readStored();
  if (!stored) {
    return {
      ok: true,
      url: DEFAULT_PLATFORM_URL,
      defaultUrl: DEFAULT_PLATFORM_URL,
      isDefault: true,
      confirmed: false,
      needsSetup: true,
      source: 'default',
      message: CONFIRM_HINT,
    };
  }
  return {
    ok: true,
    url: stored.url,
    defaultUrl: DEFAULT_PLATFORM_URL,
    isDefault: stored.url === DEFAULT_PLATFORM_URL,
    confirmed: true,
    needsSetup: false,
    source: stored.source || 'user',
    updatedAt: stored.updatedAt || '',
  };
}

export function setPlatformUrl(input) {
  const url = normalizePlatformUrl(input);
  writeStored({ url, confirmed: true, source: 'user', updatedAt: new Date().toISOString() });
  return platformSiteStatus();
}

/** 清除用户确认：回到未确认的默认值，下次操作会重新询问。 */
export function resetPlatformUrl() {
  writeStored({ url: DEFAULT_PLATFORM_URL, confirmed: false, source: 'default', updatedAt: new Date().toISOString() });
  return platformSiteStatus();
}

export function platformAction(args = {}) {
  const action = args && args.action ? String(args.action) : 'status';
  if (action === 'status') return { action, ...platformSiteStatus() };
  if (action === 'set_url') return { action, ...setPlatformUrl(args.url) };
  if (action === 'reset') return { action, ...resetPlatformUrl() };
  throw new Error(`未知动作：${action}。原因：card_platform 只支持 status、set_url、reset。两条路：① 用 status 查看当前网址；② 用 set_url 并传入用户确认的常用网址。`);
}
