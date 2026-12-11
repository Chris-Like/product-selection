import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_PORT, PATHS } from '../app/store/paths.ts';
import { findRunningService } from '../app/server/service-instance.ts';

const windows = process.platform === 'win32';
const cmd = process.env.ComSpec || 'cmd.exe';
const [major, minor] = process.versions.node.split('.').map(Number);

function run(file, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: PATHS.root, stdio: 'inherit', windowsVerbatimArguments: windows && file === cmd });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`${file} 运行失败（${code ?? '已中止'}）`)));
  });
}

async function prepareDependencies() {
  const modules = path.join(PATHS.root, 'node_modules');
  const stamp = path.join(modules, '.auto-pick-lock-hash');
  const lock = await readFile(path.join(PATHS.root, 'package-lock.json'));
  const hash = createHash('sha256').update(lock).digest('hex');
  const installed = await readFile(stamp, 'utf8').catch(() => null);
  const browserCli = path.join(modules, 'playwright', 'cli.js');
  const files = [browserCli, ...['echarts', 'read-excel-file', 'tsx', 'typescript'].map((name) =>
    path.join(modules, name, 'package.json'))];
  const complete = await Promise.all(files.map((file) => access(file))).then(() => true, () => false);
  if (!complete || (installed !== hash && !process.argv.includes('--dependencies-installed'))) {
    console.log('需要更新项目依赖，准备重新启动…');
    process.exitCode = 75;
    return false;
  }
  if (!complete || installed !== hash) await writeFile(stamp, hash);
  try {
    await run(process.execPath, [browserCli, 'install', 'chromium']);
  } catch (error) {
    console.warn(`Chromium 安装未完成，仍会打开选品台。站点登录和网页采集需要安装成功后才能使用。\n${error.message}`);
  }
  return true;
}

async function openBrowser(url) {
  try {
    if (windows) await run(cmd, ['/d', '/c', `start "" "${url}"`]);
    else await run('open', [url]);
  } catch {
    console.log(`请在浏览器中打开 ${url}`);
  }
}

async function openRunningService(port) {
  const url = `http://127.0.0.1:${port}/assistant.html`;
  console.log(`选品台服务已在运行：${url}`);
  console.log('浏览器将连接已有服务。本窗口用于启动检查，关闭本窗口后已有服务会继续运行。');
  await openBrowser(url);
}

async function launch() {
  if (major < 20 || (major === 20 && minor < 12)) throw new Error('请先安装 Node.js 20.12 或更新版本（含 npm）。');
  const port = Number(process.env.AUTO_PICK_PORT || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('AUTO_PICK_PORT 必须是 1–65535 之间的整数。');
  const current = await findRunningService();
  if (current) {
    await openRunningService(current.port);
    return;
  }
  const url = `http://127.0.0.1:${port}/assistant.html`;
  if (!(await prepareDependencies())) return;
  const { startServer } = await import('../app/server/index.ts');
  try {
    await startServer({ port });
  } catch (error) {
    if (error.code !== 'SERVICE_ALREADY_RUNNING') throw error;
    await openRunningService(error.port);
    return;
  }
  console.log(`选品台已启动：${url}\n请保持此窗口打开。按 Ctrl+C 停止服务。`);
  await openBrowser(url);
}

try {
  await launch();
} catch (error) {
  console.error(`启动失败：${error.code === 'EADDRINUSE' ? '端口已被占用，请设置 AUTO_PICK_PORT 后重试。' : error.message}`);
  process.exitCode = 1;
}
