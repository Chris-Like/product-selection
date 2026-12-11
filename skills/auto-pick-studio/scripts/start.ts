/** 启动本机服务。用法：node --import tsx skills/auto-pick-studio/scripts/start.ts */
import { startServer } from '../../../app/server/index.ts';

try {
  const { port } = await startServer();
  console.log(`选品台已启动：http://127.0.0.1:${port}/`);
  console.log('页面配置站点 → 重建登录态 → 点「采集」。按 Ctrl+C 停止。');
} catch (e) {
  const msg = String(e && e.message ? e.message : e);
  if (e.code === 'SERVICE_ALREADY_RUNNING') {
    console.log(`复用已运行的选品台：http://127.0.0.1:${e.port}/`);
  } else {
    console.error(`启动失败：${e.code === 'EADDRINUSE' ? '端口已被其他程序占用' : msg}`);
    process.exitCode = 1;
  }
}
