import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { PATHS } from '../store/paths.ts';

export async function findRunningService(paths = PATHS) {
  try {
    const { port, token } = JSON.parse(await fs.readFile(paths.agentBridgeFile, 'utf8'));
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !token) return null;
    const base = `http://127.0.0.1:${port}`;
    const response = await fetch(`${base}/api/agent-bridge/readiness`, {
      headers: { 'x-auto-pick-agent-token': token }, redirect: 'error', signal: AbortSignal.timeout(1200),
    });
    return response.ok && (await response.json()).ok ? { port, base } : null;
  } catch {
    return null;
  }
}

export function listenLocal(server, options) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

const alreadyRunning = (instance) => Object.assign(new Error(`此数据目录的选品台已在运行：${instance.base}/`),
  { code: 'SERVICE_ALREADY_RUNNING', port: instance.port });

export async function reserveServiceInstance(paths) {
  await fs.mkdir(paths.data, { recursive: true });
  const canonical = await fs.realpath(paths.data);
  const windows = process.platform === 'win32';
  const digest = createHash('sha256').update(windows ? canonical.toLowerCase() : canonical).digest('hex');
  // 系统在进程退出时释放监听地址，断电或强制结束后无需清理锁文件。
  const address = windows ? { path: `\\\\.\\pipe\\auto-pick-studio-${digest.slice(0, 32)}` }
    : { host: '127.0.0.1', port: 21000 + parseInt(digest.slice(0, 8), 16) % 9000 };
  const lease = net.createServer((socket) => socket.destroy());
  try {
    await listenLocal(lease, address);
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    for (let attempt = 0; attempt < 12; attempt++) {
      const current = await findRunningService(paths);
      if (current) throw alreadyRunning(current);
      await delay(200);
    }
    throw Object.assign(new Error('此数据目录正在启动或实例锁已被占用，请稍后重试'), { code: 'SERVICE_STARTING' });
  }
  // 兼容尚未升级的在跑实例，它们有桥接登记但没有系统实例锁。
  const current = await findRunningService(paths);
  if (current) { lease.close(); throw alreadyRunning(current); }
  return lease;
}
