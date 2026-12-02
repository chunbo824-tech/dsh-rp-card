const $ = (id) => document.getElementById(id);

let config = null;
let live = null;
let selectedTurn = null;
let section = null;
let hitIndex = null;
let pollTimer = null;

const params = new URLSearchParams(location.search);
if (params.get('open') === '1') $('ctx').open = true;
if (params.get('section')) section = params.get('section');

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function setStatus(text) {
  $('status').textContent = text || '';
}

async function request(path, options) {
  const res = await fetch(path, { cache: 'no-store', ...(options || {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function loadConfig() {
  try {
    config = await request('/api/config');
  } catch {
    // 旧的只读报告页没有 /api/config：回退成本地检查查看器。
    config = { mode: 'report', backend: '', hasKey: false, ended: false };
  }
  applyConfig();
  if (config.mode === 'report' || config.mode === 'local') {
    await loadLive();
    if (!pollTimer) pollTimer = setInterval(loadLive, 1000);
  }
}

function applyConfig() {
  const setup = $('setup');
  const consent = $('consent');
  const app = $('app');
  const keyPanel = $('keyPanel');
  const composer = $('composer');
  const endBtn = $('endBtn');
  const switchBtn = $('switchBtn');
  const modeLabel = $('modeLabel');

  const hasMode = Boolean(config.mode);
  setup.classList.toggle('hidden', hasMode);
  app.classList.toggle('hidden', !hasMode);
  switchBtn.classList.toggle('hidden', !hasMode);
  consent.classList.add('hidden');

  keyPanel.classList.add('hidden');
  composer.classList.add('hidden');
  endBtn.classList.add('hidden');

  if (!hasMode) {
    modeLabel.textContent = '选择测试方式';
    setStatus('第一次使用先选择一次');
    return;
  }

  const needsConsent = config.mode === 'local' && !['granted', 'session'].includes(config.consent || '');
  if (needsConsent) {
    consent.classList.remove('hidden');
    setStatus('先确认是否允许本机保存测试站');
    return;
  }

  if (config.mode === 'report') {
    modeLabel.textContent = '本地检查（非平台实测）';
    setStatus('只读查看：trigger_check 的样例结果');
    return;
  }

  if (config.mode === 'light') {
    modeLabel.textContent = '轻量自动测试（由 DSH 执行）';
    setStatus('本页只做说明；请回 DSH 会话继续轻量检查');
    return;
  }

  if (config.backend === 'subagent') {
    modeLabel.textContent = '子智能体（只读）';
    setStatus('只读：由 DSH 子智能体输出');
    return;
  }

  modeLabel.textContent = '本地 API（可交互）';
  keyPanel.classList.remove('hidden');
  composer.classList.remove('hidden');
  endBtn.classList.remove('hidden');
  $('keyStatus').textContent = config.hasKey
    ? (config.consent === 'session' ? '已保存 key（仅本次）' : '已保存 key（不会回显）')
    : '还没有保存 key';
  setStatus(config.ended ? '测试已结束' : '本地聊天测试');
  if (config.ended) {
    composer.classList.add('hidden');
    endBtn.classList.add('hidden');
  }
}

async function loadLive() {
  try {
    const data = await fetch('/live.json?ts=' + Date.now(), { cache: 'no-store' }).then((r) => r.json());
    live = data;
    $('cardName').textContent = data.card || config?.card || '本地测试';
    if (selectedTurn == null || !(data.turns || []).some((t) => t.turn === selectedTurn)) {
      selectedTurn = data.turns?.length ? data.turns[data.turns.length - 1].turn : null;
      section = null;
      hitIndex = null;
    }
    render();
    if (data.ended) {
      setStatus('测试已结束');
      $('composer').classList.add('hidden');
      $('endBtn').classList.add('hidden');
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    } else if (config?.backend === 'api') {
      setStatus('本地聊天测试 · 第 ' + (data.turns?.length || 0) + ' 轮');
    }
  } catch (error) {
    if (config?.backend === 'api') setStatus('本地服务已停止：' + error.message);
  }
}

function render() {
  if (!live) return;
  renderChat();
  renderTurnPicker();
  renderContext();
}

function renderChat() {
  const box = $('chat');
  box.replaceChildren();
  const turns = live.turns || [];
  if (!turns.length) {
    box.append(el('div', 'muted empty', config?.mode === 'light' ? '轻量自动测试不显示在本地页；请回 DSH 会话查看报告。' : '暂无对话。'));
    return;
  }
  for (const t of turns) {
    const wrap = el('div', 'turn' + (t.turn === selectedTurn ? ' active' : ''));
    wrap.addEventListener('click', () => {
      selectedTurn = t.turn;
      section = null;
      hitIndex = null;
      render();
    });
    wrap.append(el('div', 'turn-head', '第 ' + t.turn + ' 轮'));
    const player = el('div', 'msg player');
    player.append(el('div', 'msg-label', '玩家'));
    player.append(el('div', 'msg-body', t.player));
    const ai = el('div', 'msg ai');
    ai.append(el('div', 'msg-label', config?.mode === 'report' ? 'AI' : config?.backend === 'subagent' ? 'AI（子智能体）' : 'AI（本地 API）'));
    ai.append(el('div', 'msg-body', t.ai));
    wrap.append(player, ai);
    box.append(wrap);
  }
  box.scrollTop = box.scrollHeight;
}

function renderTurnPicker() {
  const box = $('turnPicker');
  box.replaceChildren();
  for (const t of live.turns || []) {
    const btn = el('button', 'turn-btn' + (t.turn === selectedTurn ? ' active' : ''), '第 ' + t.turn + ' 轮');
    btn.addEventListener('click', () => {
      selectedTurn = t.turn;
      section = null;
      hitIndex = null;
      render();
    });
    box.append(btn);
  }
}

function currentTurn() {
  return (live?.turns || []).find((t) => t.turn === selectedTurn) || null;
}

function renderContext() {
  const turn = currentTurn();
  const nav = $('ctxNav');
  const pane = $('ctxPane');
  nav.replaceChildren();
  if (!turn) {
    pane.replaceChildren(el('div', 'muted', '没有可查看的轮次'));
    return;
  }
  if (!section) section = 'system';
  const sections = [
    ['ppt', '主提示词（ppt）', turn.ppt],
    ['system', '系统提示词（本轮）', turn.system],
    ['pre', '前置词', turn.pre],
    ['post', '后置词', turn.post],
    ['hits', '命中世界书（' + (turn.hits?.length || 0) + '）', null],
  ];
  for (const [key, label] of sections) {
    const btn = el('button', 'ctx-btn' + (section === key ? ' active' : ''), label);
    btn.dataset.key = key;
    btn.addEventListener('click', () => {
      section = key;
      hitIndex = null;
      for (const other of nav.querySelectorAll('.ctx-btn')) {
        other.classList.toggle('active', other.dataset.key === key);
      }
      renderContextPane();
    });
    nav.append(btn);
  }
  renderContextPane();
}

function renderContextPane() {
  const turn = currentTurn();
  const pane = $('ctxPane');
  pane.replaceChildren();
  if (!turn) return;
  if (section === 'hits') {
    const list = el('div', 'hit-list');
    (turn.hits || []).forEach((hit, index) => {
      const btn = el('button', 'hit-btn' + ((hitIndex ?? 0) === index ? ' active' : ''), '#' + hit.id + ' · ' + (hit.group || '未分组') + ' · ' + hit.key);
      btn.addEventListener('click', () => {
        hitIndex = index;
        renderContextPane();
      });
      list.append(btn);
    });
    pane.append(list);
    const hit = (turn.hits || [])[hitIndex ?? 0];
    if (!hit) {
      pane.append(el('div', 'muted', '本轮没有命中'));
      return;
    }
    const direction = [hit.user ? '用户' : '', hit.ai ? 'AI' : ''].filter(Boolean).join(' + ') || '—';
    pane.append(el('div', 'hit-meta', '方向：' + direction + ' ｜ value_region=' + hit.value_region));
    const pre = el('pre', 'code');
    pre.textContent = 'key：' + hit.key + '\n\n' + hit.value;
    pane.append(pre);
    return;
  }
  const map = { ppt: turn.ppt, system: turn.system, pre: turn.pre, post: turn.post };
  const pre = el('pre', 'code');
  pre.textContent = map[section] ?? '';
  pane.append(pre);
}

async function setup(mode, backend) {
  try {
    await request('/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, backend }),
    });
    location.reload();
  } catch (error) {
    setStatus('设置失败：' + error.message);
  }
}

async function saveKey() {
  const key = $('keyInput').value.trim();
  if (!key) {
    $('keyStatus').textContent = '先填 key';
    return;
  }
  try {
    const data = await request('/api/key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    });
    $('keyInput').value = '';
    $('keyStatus').textContent = data.persisted ? '已保存（本机，不会回显）' : '已保存（仅本次，未落盘）';
    config.hasKey = true;
  } catch (error) {
    $('keyStatus').textContent = '保存失败：' + error.message;
  }
}

async function consent(persist) {
  try {
    const data = await request('/api/consent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ persist }),
    });
    if (persist) {
      if (data.siteSaved === false) {
        config.consent = 'granted';
        applyConfig();
        setStatus(`站点未复制到 ${data.sitePath}：${data.siteError || '未知错误'}；本次仍用插件自带页面`);
        return;
      }
      location.reload();
    } else {
      config.consent = 'session';
      applyConfig();
      setStatus('仅本次保存：关闭后配置与 key 丢弃');
    }
  } catch (error) {
    setStatus('授权失败：' + error.message);
  }
}

async function send() {
  const input = $('playerInput');
  const text = input.value.trim();
  if (!text) return;
  $('sendBtn').disabled = true;
  setStatus('等待 AI 回复…');
  try {
    await request('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: text }),
    });
    input.value = '';
    await loadLive();
  } catch (error) {
    setStatus('发送失败：' + error.message);
  } finally {
    $('sendBtn').disabled = false;
  }
}

async function endTest() {
  $('endBtn').disabled = true;
  try {
    await request('/api/end', { method: 'POST' });
    setStatus('测试已结束；后台测试服务已停止');
    $('composer').classList.add('hidden');
    $('endBtn').classList.add('hidden');
  } catch (error) {
    setStatus('结束失败：' + error.message);
  }
}

for (const btn of document.querySelectorAll('.setup-choice')) {
  btn.addEventListener('click', () => setup(btn.dataset.mode, btn.dataset.backend || ''));
}
$('switchBtn').addEventListener('click', () => {
  $('setup').classList.remove('hidden');
  $('app').classList.add('hidden');
});
$('saveKey').addEventListener('click', saveKey);
$('consentAllow').addEventListener('click', () => consent(true));
$('consentSession').addEventListener('click', () => consent(false));
$('sendBtn').addEventListener('click', send);
$('playerInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') send();
});
$('endBtn').addEventListener('click', endTest);

loadConfig();
