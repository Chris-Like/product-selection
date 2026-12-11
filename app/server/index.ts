import http from 'node:http';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRepositories } from '../store/index.ts';
import { PATHS, DEFAULT_PORT } from '../store/paths.ts';
import { createTaskRuntime } from './task.ts';
import { createRouter } from './router.ts';
import { cleanAbandonedAuthSnapshots } from '../collector/auth.ts';
import { listenLocal, reserveServiceInstance } from './service-instance.ts';

/** 仅绑定 127.0.0.1；端口为示例值，待确认，可用 AUTO_PICK_PORT 覆盖。 */
export async function startServer({ port = Number(process.env.AUTO_PICK_PORT || DEFAULT_PORT), paths = PATHS } = {}) {
  const lease = await reserveServiceInstance(paths);
  const agentToken = randomUUID();
  let router;
  const server = http.createServer((req, res) => {
    if (!router) {
      res.writeHead(503);
      res.end('选品台正在启动');
      return;
    }
    Promise.resolve(router(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, code: 'STORAGE_FAILED', message: '本机服务这一步没走通', hint: '刷新页面后再试' }));
    });
  });
  let repos, runtime;
  try {
    await listenLocal(server, { port, host: '127.0.0.1' });
    port = server.address().port;
    repos = await createRepositories(paths);
    await cleanAbandonedAuthSnapshots(paths.authDir);
    runtime = await createTaskRuntime({ repos, paths });
    router = createRouter({ runtime, paths, sessionToken: randomUUID(), agentToken });
    await fs.writeFile(paths.agentBridgeFile, JSON.stringify({ port, token: agentToken }), { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    if (server.listening) server.close();
    lease.close();
    throw error;
  }
  server.once('close', async () => {
    try {
      const current = JSON.parse(await fs.readFile(paths.agentBridgeFile, 'utf8'));
      if (current.token === agentToken) await fs.unlink(paths.agentBridgeFile);
    } catch { /* 服务已结束或临时文件已清理 */ }
    finally { lease.close(); }
  });
  return { server, port, runtime, repos };
}
