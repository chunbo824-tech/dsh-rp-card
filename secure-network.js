export async function readLimited(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'));
  if (declared > maxBytes) { await response.body?.cancel(); throw new Error('响应体过大'); }
  if (!response.body) throw new Error('响应体为空');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new Error('响应体过大'); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}
export async function downloadAsset(value, signal) {
  const url = new URL(value);
  const allowed = (process.env.RP_CARD_IMAGE_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !allowed.includes(url.hostname.toLowerCase())) {
    throw new Error('图片下载域名未列入 RP_CARD_IMAGE_HOSTS');
  }
  const response = await fetch(url, { redirect: 'error', signal: signal || AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error('图片下载失败');
  const bytes = await readLimited(response, 20 * 1024 * 1024);
  return { bytes, contentType: response.headers.get('content-type') || '' };
}
