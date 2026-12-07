const cdns = ['alicdn.com', 'yangkeduo.com', 'pddpic.com', 'douyinpic.com', 'byteimg.com', 'xhscdn.com'];
const maxBytes = 32 * 1024;

export async function captureThumbnail(value: unknown): Promise<string | null> {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !cdns.some((host) => url.hostname === host || url.hostname.endsWith('.' + host))) return null;
    const response = await fetch(url, { signal: AbortSignal.timeout(2200), redirect: 'error' });
    const mime = response.headers.get('content-type')?.split(';')[0];
    if (!response.ok || !response.body) return null;
    const reader = response.body.getReader();
    try {
      if (!mime || !/^image\/(?:webp|jpeg|png)$/u.test(mime) ||
        Number(response.headers.get('content-length')) > maxBytes) return null;
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const { value: chunk, done } = await reader.read();
        if (done) break;
        size += chunk.length;
        if (size > maxBytes) return null;
        chunks.push(chunk);
      }
      return size ? `data:${mime};base64,${Buffer.concat(chunks).toString('base64')}` : null;
    } finally {
      await reader.cancel().catch(() => {});
    }
  } catch { return null; }
}
