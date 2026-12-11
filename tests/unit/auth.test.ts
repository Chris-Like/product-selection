import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  storageStateExpired, loginRedirected, createAuthManager, readStorageState, cleanAbandonedAuthSnapshots,
  platformStorageState,
} from '../../app/collector/auth.ts';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'auto-pick-auth-'));
}

function stubRepos(dir, initial = {}) {
  let meta = { status: 'unknown', ...initial };
  let site = { auth_status: 'unknown' };
  return {
    get status() { return meta.status; },
    AuthStateRepository: {
      pathFor: (id) => path.join(dir, `${id}.json`),
    exists: async (id) => fs.existsSync(path.join(dir, `${id}.json`)),
      meta: async () => ({ ok: true, data: { ...meta } }),
      setMeta: async (id, patch) => { meta = { ...meta, ...patch }; return { ok: true, data: meta }; },
    },
    SiteRepository: {
      update: async (id, patch) => { site = { ...site, ...patch }; return { ok: true, data: site }; },
    },
  };
}

function fakePlaywright() {
  const listeners = [];
  let n = 0;
  const context = {
    async newPage() {
      return {
        async goto() { return undefined; },
        url: () => 'https://www.example.com/list',
        locator: () => ({ count: async () => 0 }),
      };
    },
    async cookies() {
      const count = n === 0 ? 1 : 3; // 基线 1 条 → 登录后 3 条
      n += 1;
      return Array.from({ length: count }, (_, i) => ({
          name: `c${i}`, value: 'v', domain: 'example.com', path: '/',
          expires: Math.floor(Date.now() / 1000) + 3600,
      }));
    },
  };
  const browser = {
    async newContext() { return context; },
    on(ev, fn) { if (ev === 'disconnected') listeners.push(fn); },
    async close() { for (const fn of listeners) fn(); },
  };
  return { pw: { chromium: { launch: async () => browser } }, browser };
}

for (const site of [
  ['taobao', 'https://www.taobao.com/'], ['1688', 'https://login.1688.com/member/signin.htm'],
  ['pinduoduo', 'https://mobile.yangkeduo.com/'], ['douyin', 'https://www.douyin.com/'],
  ['xiaohongshu', 'https://www.xiaohongshu.com/explore'],
]) test(`${site[0]} 登录与 1688 一致，重复打开及过早确认均不关闭窗口`, async (t) => {
  const [id, url] = site;
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repos = stubRepos(dir);
  const auth = createAuthManager({ repos });
  const { pw, browser } = fakePlaywright();
  const context = await browser.newContext();
  let navigations = 0;
  let closed = 0;
  let signedIn = false;
  browser.on('disconnected', () => { closed++; });
  context.newPage = async () => ({ goto: async (address) => { assert.equal(address, url); navigations++; } });
  context.cookies = async () => [{ name: 'guest', value: 'v' },
    ...(signedIn ? [{ name: 'session', value: 'v' }] : [])];
  context.storageState = async () => ({ cookies: await context.cookies(), origins: [] });
  const options = { playwright: pw, url };
  assert.equal((await auth.beginLogin(id, options)).ok, true);
  assert.equal((await auth.beginLogin(id, options)).ok, false);
  assert.equal((await auth.finishLogin(id)).ok, false);
  assert.equal((await auth.status(id)).status, 'logging_in');
  assert.equal(closed, 0);
  assert.equal(navigations, 1);
  signedIn = true;
  assert.equal((await auth.finishLogin(id)).ok, true);
  assert.equal(closed, 1);
  assert.deepEqual((await readStorageState(path.join(dir, `${id}.json`))).origins, []);
});

test('cookie 全过期才判过期；会话 cookie / 部分未过期不误判', () => {
  const past = Math.floor(Date.now() / 1000) - 10;
  const future = Math.floor(Date.now() / 1000) + 3600;
  assert.equal(storageStateExpired({ cookies: [{ expires: past }, { expires: past }] }), true);
  assert.equal(storageStateExpired({ cookies: [{ expires: past }, { expires: future }] }), false);
  assert.equal(storageStateExpired({ cookies: [{ expires: -1 }] }), false);
  assert.equal(storageStateExpired({ cookies: [] }), false);
  assert.equal(storageStateExpired(null), false);
});

test('登录跳转判定：跨 host / 通用登录路径 / 规则 URL 片段', () => {
  const entry = 'https://www.example.com/list';
  assert.equal(loginRedirected('https://login.example.com/', entry, {}), true);
  assert.equal(loginRedirected('https://www.example.com/login', entry, {}), true);
  assert.equal(loginRedirected('https://www.example.com/list', entry, {}), false);
  assert.equal(loginRedirected('https://www.example.com/member?from=login', entry,
    { login_required_hints: ['from=login'] }), true);
});

test('未建立登录态 → AUTH_REQUIRED，不启动浏览器', async () => {
  const repos = stubRepos(tmpDir());
  const auth = createAuthManager({ repos });
  const r = await auth.requireValid('taobao');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'AUTH_REQUIRED');
  assert.match(r.hint, /配置/);
});

test('本机 storageState 全过期 → AUTH_EXPIRED 且状态落为 expired', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'taobao.json'), JSON.stringify({
    cookies: [{ name: 'sid', value: 'x', domain: 'example.com', path: '/', expires: Math.floor(Date.now() / 1000) - 60 }],
    origins: [],
  }));
  const repos = stubRepos(dir, { status: 'valid' });
  const auth = createAuthManager({ repos });
  const status = await auth.status('taobao');
  assert.equal(status.status, 'expired');
  assert.equal(status.code, 'AUTH_EXPIRED');
  assert.equal(repos.status, 'valid');
  const r = await auth.requireValid('taobao');
  assert.equal(r.code, 'AUTH_EXPIRED');
  assert.equal(repos.status, 'expired');
});

test('点登录 → 本人登录产生新 cookies → 关窗自动保存，全程不录密码', async () => {
  const dir = tmpDir();
  const repos = stubRepos(dir);
  const { pw, browser } = fakePlaywright();
  const auth = createAuthManager({ repos, snapshotIntervalMs: 20 });
  const r = await auth.beginLogin('taobao', { playwright: pw, url: 'https://www.example.com/', intervalMs: 20 });
  assert.equal(r.ok, true);
  assert.equal(repos.status, 'logging_in');
  assert.deepEqual(fs.readdirSync(dir), []);
  await new Promise((res) => setTimeout(res, 90)); // 等待定时快照
  await browser.close();
  await new Promise((res) => setTimeout(res, 50)); // 等待断开回调落盘
  assert.equal(repos.status, 'valid');
  assert.equal(fs.existsSync(path.join(dir, 'taobao.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'taobao.json.pending')), false);
  const state = await readStorageState(path.join(dir, 'taobao.json'));
  assert.equal(state.cookies.length, 3);
});

test('启动清理过期暂存，保留正常登录态和仍可能在写入的暂存', async (t) => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['taobao.json', 'taobao.json.pending', 'other.json.pending']) {
    fs.writeFileSync(path.join(dir, name), '{}');
  }
  const stale = new Date(Date.now() - 20 * 60_000);
  fs.utimesSync(path.join(dir, 'taobao.json.pending'), stale, stale);
  await cleanAbandonedAuthSnapshots(dir);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['other.json.pending', 'taobao.json']);
});

test('服务重启后旧登录窗口状态不会遮挡已保存的登录态', async (t) => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const auth = createAuthManager({ repos: stubRepos(dir, { status: 'logging_in' }) });
  assert.equal((await auth.status('taobao')).status, 'unknown');
  fs.writeFileSync(path.join(dir, 'taobao.json'), JSON.stringify({ cookies: [{ expires: -1 }], origins: [] }));
  assert.equal((await auth.status('taobao')).status, 'valid');
});

test('取消登录丢弃本次快照，不覆盖已有的有效登录态', async () => {
  const dir = tmpDir();
  const target = path.join(dir, 'taobao.json');
  fs.writeFileSync(target, JSON.stringify({
    cookies: [{ name: 'old', value: 'v', domain: 'example.com', path: '/', expires: Math.floor(Date.now() / 1000) + 3600 }],
    origins: [],
  }));
  const repos = stubRepos(dir, { status: 'valid' });
  const { pw } = fakePlaywright();
  const auth = createAuthManager({ repos, snapshotIntervalMs: 20 });
  assert.equal((await auth.beginLogin('taobao', { playwright: pw, url: 'https://www.example.com/', intervalMs: 20 })).ok, true);
  await new Promise((res) => setTimeout(res, 60));
  await auth.cancelLogin('taobao');
  assert.equal(repos.status, 'valid');
  const state = await readStorageState(target);
  assert.equal(state.cookies[0].name, 'old');
  assert.equal(fs.existsSync(`${target}.pending`), false);
});

test('采集态验证拦截不污染登录态：历史 captcha_blocked 残留 + 有效 cookie 仍判为 valid', async (t) => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'taobao.json'), JSON.stringify({
    cookies: [{ name: 'sid', value: 'v', domain: '.taobao.com', path: '/',
      expires: Math.floor(Date.now() / 1000) + 3600 }],
    origins: [],
  }));
  const repos = stubRepos(dir, { status: 'captcha_blocked' });
  const auth = createAuthManager({ repos });
  const s = await auth.status('taobao');
  assert.equal(s.status, 'valid');
  assert.equal(s.code, null);
});

test('风控弹层即使规则提示词为空也判为验证码，不绕行', async () => {
  const auth = createAuthManager({ repos: stubRepos(tmpDir()) });
  const page = {
    url: () => 'https://s.taobao.com/search',
    locator: (selector) => ({ all: async () => selector.includes('baxia') ? [{ isVisible: async () => true }] : [] }),
  };
  assert.equal(await auth.challengeSignal(page, { challenge_hints: [] }), '可见的 Baxia 验证弹层');
  assert.equal(await auth.challengeSignal(page, { challenge_hints: ['不存在的选择器'] }), '可见的 Baxia 验证弹层');
  const hidden = { ...page, locator: () => ({ all: async () => [{ isVisible: async () => false }] }) };
  assert.equal(await auth.challengeSignal(hidden, { challenge_hints: ['.hidden-challenge'] }), null);
  assert.equal(await auth.challengeSignal({ ...hidden,
    url: () => 'https://s.taobao.com/_____tmd_____/punish',
  }, {}), '验证页地址');
});

test('登录态只保留本平台域名的网页存储，密码类键与第三方域丢弃', async () => {
  const context = { storageState: async () => ({
    cookies: [
      { name: 'session', domain: '.taobao.com' },
      { name: 'tracker', domain: '.mmstat.com' },
      { name: 'other', domain: '.example.com' },
    ],
    origins: [
      { origin: 'https://s.taobao.com', localStorage: [
        { name: '_m_h5_tk', value: 'site-token' },
        { name: 'saved_password', value: 'should-drops' },
      ] },
      { origin: 'https://login.tmall.com', localStorage: [{ name: 'prefs', value: 'ok' }] },
      { origin: 'https://evil.example.com', localStorage: [{ name: 'x', value: 'y' }] },
    ],
  }) };
  const state = await platformStorageState('taobao', context);
  assert.deepEqual(state.cookies.map((c) => c.name), ['session']);
  assert.deepEqual(state.origins.map((o) => o.origin), ['https://s.taobao.com', 'https://login.tmall.com']);
  assert.deepEqual(state.origins[0].localStorage.map((x) => x.name), ['_m_h5_tk']);
  const unknown = await platformStorageState('unknown-site', context);
  assert.equal(unknown.origins.length, 0);
});
