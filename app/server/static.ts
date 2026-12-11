import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const chartBundle = fileURLToPath(new URL('../../node_modules/echarts/dist/echarts.min.js', import.meta.url));
const pagePolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'";

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
});
const browserCache = new Map<string, { source: string; output: string }>();

async function browserModule(file: string): Promise<string> {
  const source = await fs.readFile(file, 'utf8');
  const cached = browserCache.get(file);
  if (cached?.source === source) return cached.output;
  const compiled = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    reportDiagnostics: true,
  });
  if (compiled.diagnostics?.some((item) => item.category === ts.DiagnosticCategory.Error)) {
    throw new Error('TypeScript browser module syntax error');
  }
  browserCache.set(file, { source, output: compiled.outputText });
  return compiled.outputText;
}

/** 只服务 app/web 和固定的图表依赖。 */
export async function serveStatic(webDir, pathname, res) {
  const rel = pathname === '/' || pathname === '' ? 'index.html' : pathname.replace(/^\/+/, '');
  const root = path.resolve(webDir);
  const target = path.resolve(root, rel);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('403');
    return;
  }
  try {
    const extension = path.extname(target);
    if (!Object.hasOwn(MIME, extension)) throw new Error('Unsupported file extension');
    const buf = pathname === '/vendor/echarts.min.js' ? await fs.readFile(chartBundle)
      : extension === '.js' ? await browserModule(target.slice(0, -3) + '.ts') : await fs.readFile(target);
    // 本机自用工具：静态资源禁用浏览器缓存，改完前端普通刷新即生效，避免旧 JS 导致功能「看不到」。
    res.writeHead(200, { 'content-type': MIME[extension] || 'application/octet-stream',
      'cache-control': 'no-store, max-age=0',
      ...(extension === '.html' && { 'content-security-policy': pagePolicy }) });
    res.end(buf);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('404');
  }
}
