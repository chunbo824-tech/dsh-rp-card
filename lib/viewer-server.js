import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.dirname(HERE);

let current = null;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function closeCurrent() {
  if (!current) return;
  try {
    current.server.close();
  } catch {
    // 忽略关闭错误
  }
  current = null;
}

/**
 * 在插件进程内启动/复用本地 viewer。
 * 只读：页面不发指令，只展示 trigger_check 写入的 live.json。
 */
export async function startViewer({ livePath, port = 0 } = {}) {
  if (current) {
    if (livePath) current.livePath = livePath;
    return { url: current.url, close: closeCurrent };
  }

  const viewerDir = path.join(PLUGIN_DIR, 'viewer');
  const initialLive = livePath || path.join(PLUGIN_DIR, 'card-build', 'trigger-check', 'live.json');

  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');

    if (u.pathname === '/live.json') {
      fs.readFile(current?.livePath || initialLive, 'utf8', (err, data) => {
        if (err) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('live.json missing');
          return;
        }
        res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
        res.end(data);
      });
      return;
    }

    let rel;
    try {
      rel = u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname.slice(1));
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('bad request');
      return;
    }

    const abs = path.resolve(viewerDir, rel);
    if (!abs.startsWith(viewerDir + path.sep) && abs !== viewerDir) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('forbidden');
      return;
    }

    fs.readFile(abs, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(abs)] || 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(data);
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;
  current = { server, url, livePath: initialLive };
  server.unref?.();
  return { url, close: closeCurrent };
}

export { closeCurrent };
