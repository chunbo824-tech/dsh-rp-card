import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startViewer } from '../lib/viewer-server.js';

test('viewer server：本地检查页面 + live.json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-'));
  const live = path.join(dir, 'live.json');
  fs.writeFileSync(
    live,
    JSON.stringify({
      card: '测试卡',
      kind: 'local-check',
      updatedAt: new Date().toISOString(),
      turns: [],
    }),
    'utf8',
  );

  let viewer;
  try {
    viewer = await startViewer({ livePath: live });
    const html = await fetch(viewer.url);
    assert.equal(html.status, 200);
    const text = await html.text();
    assert.match(text, /本地检查/);

    const data = await fetch(viewer.url + '/live.json');
    assert.equal(data.status, 200);
    const json = await data.json();
    assert.equal(json.card, '测试卡');
    assert.equal(json.kind, 'local-check');
  } finally {
    if (viewer) viewer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
