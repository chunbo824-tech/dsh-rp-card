const $ = (id) => document.getElementById(id);

let live = null;
let selectedTurn = null;
let section = null;
let hitIndex = null;

// 调试预览：?open=1 打开上下文；&section=hits 直接看命中列表。默认仍折叠。
const params = new URLSearchParams(location.search);
if (params.get('open') === '1') document.getElementById('ctx').open = true;
if (params.get('section')) section = params.get('section');

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

async function load() {
  try {
    const res = await fetch('/live.json?ts=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(res.status === 500 ? '没有 live.json；先导入卡并跑一轮' : 'HTTP ' + res.status);
    }
    const data = await res.json();

    if (!live || data.updatedAt !== live.updatedAt) {
      live = data;
      if (selectedTurn == null || !live.turns.some((t) => t.turn === selectedTurn)) {
        selectedTurn = live.turns[live.turns.length - 1]?.turn ?? null;
        if (!params.get('section')) section = null;
        hitIndex = null;
      }
      render();
    }

    $('status').textContent =
      '本地检查 · ' + new Date(data.updatedAt).toLocaleString() + ' · ' + data.turns.length + ' 轮';
  } catch (err) {
    $('status').textContent = '载入失败：' + err.message;
  }
}

function render() {
  if (!live) return;
  $('cardName').textContent = live.card || 'cardtest';
  renderChat();
  renderTurnPicker();
  renderContext();
}

function renderChat() {
  const box = $('chat');
  box.replaceChildren();

  for (const t of live.turns) {
    const wrap = el('div', 'turn' + (t.turn === selectedTurn ? ' active' : ''));
    wrap.addEventListener('click', () => {
      selectedTurn = t.turn;
      section = null;
      hitIndex = null;
      render();
    });

    wrap.append(el('div', 'turn-head', '第 ' + t.turn + ' 轮'));

    const player = el('div', 'msg player');
    player.append(el('div', 'msg-label', '玩家（仿）'));
    player.append(el('div', 'msg-body', t.player));

    const ai = el('div', 'msg ai');
    ai.append(el('div', 'msg-label', 'AI（子智能体）'));
    ai.append(el('div', 'msg-body', t.ai));

    wrap.append(player, ai);
    box.append(wrap);
  }

  box.scrollTop = box.scrollHeight;
}

function renderTurnPicker() {
  const box = $('turnPicker');
  box.replaceChildren();

  for (const t of live.turns) {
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
  return live?.turns.find((t) => t.turn === selectedTurn) ?? null;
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
    ['hits', '命中世界书（' + turn.hits.length + '）', null],
  ];

  for (const [key, label, content] of sections) {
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
    turn.hits.forEach((hit, index) => {
      const label = '#' + hit.id + ' · ' + (hit.group || '未分组') + ' · ' + hit.key;
      const btn = el('button', 'hit-btn' + ((hitIndex ?? 0) === index ? ' active' : ''), label);
      btn.addEventListener('click', () => {
        hitIndex = index;
        renderContextPane();
      });
      list.append(btn);
    });
    pane.append(list);

    const hit = turn.hits[hitIndex ?? 0];
    if (!hit) {
      pane.append(el('div', 'muted', '本轮没有命中'));
      return;
    }

    const direction =
      [hit.user ? '用户' : '', hit.ai ? 'AI' : ''].filter(Boolean).join(' + ') || '—';
    pane.append(
      el('div', 'hit-meta', '方向：' + direction + ' ｜ value_region=' + hit.value_region),
    );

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

load();
setInterval(load, 1000);
