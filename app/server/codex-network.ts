import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const registryKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

export function windowsHttpsProxy(output: string): string | null {
  const values = new Map<string, string>();
  for (const line of output.split(/\r?\n/u)) {
    const match = /^\s*(\w+)\s+REG_\w+\s+(\S.*?)\s*$/u.exec(line);
    if (match) values.set(match[1], match[2]);
  }
  if (Number(values.get('ProxyEnable')) !== 1 || values.get('AutoConfigURL')) return null;
  const server = values.get('ProxyServer');
  if (!server) return null;
  const endpoint = server.includes('=')
    ? server.split(';').map((entry) => entry.trim()).find((entry) => /^https=/iu.test(entry))?.slice(6).trim()
    : server.trim();
  if (!endpoint) return null;
  try {
    const url = new URL(endpoint.includes('://') ? endpoint : `http://${endpoint}`);
    if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export async function codexNetworkEnvironment(env = process.env) {
  if (process.platform !== 'win32' || Object.entries(env).some(([name, value]) =>
    /^(http|https|all)_proxy$/iu.test(name) && value?.trim())) return env;
  try {
    // 仅复用 Windows 用户已启用的本机 HTTPS 代理，作用域限 Codex 子进程。
    const { stdout } = await run('reg.exe', ['query', registryKey], { timeout: 2000, windowsHide: true });
    const proxy = windowsHttpsProxy(stdout);
    return proxy ? { ...env, HTTPS_PROXY: proxy } : env;
  } catch {
    return env;
  }
}
