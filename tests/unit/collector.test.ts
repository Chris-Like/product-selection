import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { detectPageKind, extractFields } from '../../app/collector/extract.ts';
import { createCollector } from '../../app/collector/run.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function stubRepos(sites) {
  const runs = [];
  return {
    runs,
    SiteRepository: {
      enabled: async () => ({ ok: true, data: sites }),
      update: async () => ({ ok: true, data: {} }),
    },
    TaskRepository: {
      set: async () => ({ ok: true }),
      patch: async () => ({ ok: true }),
      get: async () => ({ ok: true, data: {} }),
    },
    RuleRepository: { get: async () => ({ ok: false }) },
    AuthStateRepository: {
      pathFor: (id) => `/tmp/${id}.json`,
      exists: async () => false,
      meta: async () => ({ ok: true, data: {} }),
      setMeta: async () => ({ ok: true }),
    },
    RunRepository: {
      upsert: async (record) => {
        const i = runs.findIndex((r) => r.batch_id === record.batch_id);
        if (i >= 0) runs[i] = { ...runs[i], ...record };
        else runs.push({ ...record });
        return { ok: true, data: record.batch_id };
      },
      list: async () => ({ ok: true, data: runs }),
      latest: async () => ({ ok: true, data: runs[runs.length - 1] || null }),
      find: async (id) => ({ ok: true, data: runs.find((r) => r.batch_id === id) || null }),
    },
  };
}

test('规则未回填 URL 模式 → UNSUPPORTED 且标记 rulePending', () => {
  const r = detectPageKind('https://taobao.com/item.htm?id=1', { field_selector_map: {} });
  assert.equal(r.pageKind, 'UNSUPPORTED');
  assert.equal(r.rulePending, true);
});

test('URL 模式来自规则配置，命中才识别页面类型', () => {
  const rule = { url_patterns: { 'PG-1': ['item\\.htm'], 'PG-2': ['s\\.taobao\\.com'] } };
  assert.equal(detectPageKind('https://item.taobao.com/item.htm?id=1', rule).pageKind, 'PG-1');
  assert.equal(detectPageKind('https://s.taobao.com/search?q=x', rule).pageKind, 'PG-2');
  assert.equal(detectPageKind('https://example.com/', rule).pageKind, 'UNSUPPORTED');
});

test('语义锚点为空 → 抽取返回 rulePending，不落库', async () => {
  const fakePage = { locator: () => ({ count: async () => 0, all: async () => [] }) };
  const r = await extractFields(fakePage, { field_selector_map: { 'PG-1': { title: '.t' } }, anchor_selectors: {} }, 'PG-1');
  assert.equal(r.rulePending, true);
  assert.deepEqual(r.items, []);
});

test('没有启用站点 → NO_ENABLED_SITE，不启动浏览器', async () => {
  const collector = createCollector({ repos: stubRepos([]), services: {}, paths: { root: ROOT } });
  const r = await collector.run({});
  assert.equal(r.ok, false);
  assert.equal(r.code, 'NO_ENABLED_SITE');
  assert.ok(r.hint && r.hint.length > 0);
});

test('每点一次采集生成一条记录；无启用站点也留痕', async () => {
  const repos = stubRepos([]);
  const collector = createCollector({ repos, services: {}, paths: { root: ROOT } });
  const r = await collector.run({});
  assert.equal(r.ok, false);
  assert.equal(repos.runs.length, 1);
  assert.equal(repos.runs[0].state, 'not_started');
  assert.ok(repos.runs[0].batch_id);
  assert.match(repos.runs[0].message, /站点/);
});

test('Playwright 未安装 → 明确降级，不静默失败', async () => {
  const repos = stubRepos([{ site_id: 'taobao', name: '淘宝' }]);
  repos.RuleRepository.get = async () => ({ ok: true, data: { entry_urls: ['https://s.taobao.com/search?q=test'] } });
  const collector = createCollector({
    loadBrowser: async () => null,
    repos,
    services: {},
    paths: { root: ROOT },
  });
  const r = await collector.run({});
  assert.equal(r.ok, false);
  assert.equal(r.code, 'PLAYWRIGHT_MISSING');
});

test('淘宝等待本人完成验证后在原页面采集', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'studio-collector-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const snapshot = path.join(dir, 'taobao.json');
  await writeFile(snapshot, JSON.stringify({ cookies: [{ expires: -1 }], origins: [] }));
  const rule = JSON.parse(await readFile(path.join(ROOT, 'app/config/site-rules/taobao.json'), 'utf8'));
  const repos = stubRepos([{ site_id: 'taobao', name: '淘宝' }]);
  repos.RuleRepository.get = async () => ({ ok: true, data: rule });
  repos.AuthStateRepository.pathFor = () => snapshot;
  repos.AuthStateRepository.exists = async () => true;
  let verified = false;
  const messages = [];
  repos.TaskRepository.patch = async ({ message }) => {
    if (message) {
      messages.push(message);
      verified = true;
    }
    return { ok: true };
  };
  let navigations = 0;
  const node = { first: () => node, textContent: async () => '样本', getAttribute: async () => null };
  const page = {
    goto: async () => { navigations++; },
    url: () => rule.entry_urls[0],
    isClosed: () => false,
    waitForSelector: async () => {},
    locator: (selector) => ({ ...node,
      count: async () => Number(verified),
      all: async () => selector === '.baxia-dialog' ? [{ isVisible: async () => !verified }] : [],
    }),
  };
  const launchModes = [];
  const collector = createCollector({ repos, paths: { root: ROOT },
    loadBrowser: async () => ({ chromium: { launch: async ({ headless }) => {
      launchModes.push(headless);
      return { close: async () => {}, newContext: async () => ({ newPage: async () => page }) };
    } } }),
    services: { capture: { capture: async () => ({ ok: true, data: { stored: ['sample'], skipped: [] } }) } },
  });
  const result = await collector.run({});
  assert.deepEqual(launchModes, [true, false]);
  assert.equal(navigations, 1);
  assert.match(messages[0], /本人完成验证/);
  assert.equal(result.data.stored, 1);
});

test('单站超时关闭迟到的浏览器，后续站点继续并独立落库', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'studio-timeout-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'app', 'config'), { recursive: true });
  await writeFile(path.join(dir, 'app', 'config', 'runtime.json'), JSON.stringify({ site_timeout_ms: 100 }));
  const snapshot = path.join(dir, 'auth.json');
  await writeFile(snapshot, JSON.stringify({ cookies: [{ expires: -1 }], origins: [] }));
  const rule = JSON.parse(await readFile(path.join(ROOT, 'app/config/site-rules/taobao.json'), 'utf8'));
  const repos = stubRepos([{ site_id: 'slow', name: '慢站' }, { site_id: 'fast', name: '快站' }]);
  repos.RuleRepository.get = async () => ({ ok: true, data: rule });
  repos.AuthStateRepository.pathFor = () => snapshot;
  repos.AuthStateRepository.exists = async () => true;
  const element = { first: () => element, textContent: async () => '样本', getAttribute: async () => null,
    count: async () => 1, all: async () => [] };
  const page = { goto: async () => {}, url: () => rule.entry_urls[0], locator: () => element, waitForSelector: async () => {} };
  let launchCount = 0;
  let release;
  let lateClosed;
  const closed = new Promise((resolve) => { lateClosed = resolve; });
  let writes = 0;
  const collector = createCollector({ repos, paths: { root: dir },
    loadBrowser: async () => ({ chromium: { launch: async () => {
      launchCount++;
      if (launchCount === 2) return new Promise((resolve) => { release = resolve; });
      return { close: async () => {}, newContext: async () => ({ newPage: async () => page }) };
    } } }),
    services: { capture: { capture: async () => { writes++; return { ok: true, data: { stored: ['sample'], skipped: [] } }; } } },
  });
  const result = await collector.run({});
  assert.deepEqual(result.data.results.map(({ status }) => status), ['failed', 'done']);
  assert.match(result.data.results[0].reason, /时间上限/u);
  release({ close: async () => lateClosed(), newContext: async () => { throw new Error('迟到浏览器不应采集'); } });
  await closed;
  assert.equal(writes, 1);
});
