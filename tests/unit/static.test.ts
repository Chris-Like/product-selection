import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '../../app/server/static.ts';

const webDir = fileURLToPath(new URL('../../app/web/', import.meta.url));

async function read(pathname: string) {
  let status = 0;
  let body = '';
  await serveStatic(webDir, pathname, {
    writeHead(value: number) { status = value; },
    end(value: string | Buffer) { body = String(value); },
  });
  return { status, body };
}

test('浏览器可加载编译后的模块与图表依赖，TypeScript 源文件不经 HTTP 暴露', async () => {
  const module = await read('/assistant.js');
  assert.equal(module.status, 200);
  assert.match(module.body, /from ['"]\.\/lib\/assistant-platforms\.js['"]/u);
  assert.equal((await read('/assistant.ts')).status, 404);
  assert.equal((await read('/vendor/echarts.min.js')).status, 200);
});
