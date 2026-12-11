/**
 * 登录态管理（D3=B′ 修订版）：不录入、不保存任何密码。
 * 本人点「登录」→ 打开有头浏览器到站点登录起始页 → 本人手动输入或扫码
 * → 系统把「同域 cookies + 同域 localStorage」存到本机 → 采集时复用免登录。
 * 网页存储只在平台白名单域名内保存，且过滤密码/凭据类键；第三方域与密码一律不落盘。
 * 过期判定只依据本地 cookie 有效期与页面重定向 / 规则提示，不虚构站点特征。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ok, err } from '../core/shared/result.ts';
import { failure } from '../core/shared/errors.ts';

/** 通用登录跳转兜底词：通用 URL 语义，不是站点实测结论；可由规则 login_required_hints 覆盖。 */
const GENERIC_LOGIN_PATH_HINTS = Object.freeze([
  /\/login\b/i, /\/signin\b/i, /\/passport\b/i, /\/auth\b/i, /\/login\.htm/i,
]);

/**
 * D3=B′ 修订：只保存本平台域名下的网页存储。
 * 只列域名白名单，不记录任何具体 token 值；未知站点退回「仅 cookies」。
 */
const AUTH_ORIGIN_WHITELIST = Object.freeze({
  taobao: [/^https?:\/\/(?:[^.]+\.)?(?:taobao|tmall)\.com(?::\d+)?$/iu],
  '1688': [/^https?:\/\/(?:[^.]+\.)?1688\.com(?::\d+)?$/iu],
  xiaohongshu: [/^https?:\/\/(?:[^.]+\.)?xiaohongshu\.com(?::\d+)?$/iu],
});
const SENSITIVE_STORAGE_KEY = /(?:pass(word|wd)?|secret|credential|private[_-]?key|auth[_-]?code)/iu;

/** 白名单过滤后的 storageState：cookies 与 origins 都只保留本平台域名；密码类键丢弃。 */
export async function platformStorageState(siteId, context) {
  const full = typeof context.storageState === 'function';
  const state = full ? await context.storageState() : { cookies: await context.cookies(), origins: [] };
  const allowed = AUTH_ORIGIN_WHITELIST[siteId] || [];
  const hostAllowed = (domain = '') => allowed.some((re) => re.test(`https://${String(domain).replace(/^\./u, '')}`));
  // 只有完整 storageState 才做域名过滤；只暴露 cookies() 的调用方沿用原语义。
  const cookies = (Array.isArray(state.cookies) ? state.cookies : [])
    .filter((c) => !full || !c.domain || hostAllowed(c.domain));
  const origins = allowed.length ? (Array.isArray(state.origins) ? state.origins : [])
    .filter((o) => allowed.some((re) => re.test(String(o.origin || ''))))
    .map((o) => ({ origin: o.origin, localStorage: (Array.isArray(o.localStorage) ? o.localStorage : [])
      .filter((item) => item && typeof item.name === 'string' && !SENSITIVE_STORAGE_KEY.test(item.name)) }))
    .filter((o) => o.localStorage.length) : [];
  return { cookies, origins };
}

/** 只在本机读 storageState；读不到返回 null，不抛异常。 */
export async function readStorageState(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch { return null; }
}

/**
 * 本地 cookie 过期判定：只有「所有带有效期的 cookie 都已过期」才判过期。
 * 空状态 / 只有会话 cookie 不据此判定，避免把合法会话误判为过期。
 */
export function storageStateExpired(state) {
  const cookies = Array.isArray(state?.cookies) ? state.cookies : [];
  if (!cookies.length) return false;
  const withExpiry = cookies.filter((c) => Number(c.expires) > 0);
  if (!withExpiry.length) return false;
  const now = Date.now() / 1000;
  return withExpiry.every((c) => Number(c.expires) <= now);
}

/** 页面是否被重定向到登录：跨 host、命中规则 URL 片段、或落在通用登录路径。 */
export function loginRedirected(currentUrl, entryUrl, rule = {}) {
  const hints = Array.isArray(rule.login_required_hints) ? rule.login_required_hints : [];
  try {
    const cur = new URL(currentUrl);
    const entry = new URL(entryUrl);
    if (cur.host !== entry.host) return true;
    if (hints.some((h) => typeof h === 'string' && cur.href.includes(h))) return true;
    return GENERIC_LOGIN_PATH_HINTS.some((re) => re.test(cur.pathname));
  } catch {
    return false;
  }
}

export async function cleanAbandonedAuthSnapshots(dir, now = Date.now()) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    if (!entry.isFile() || !/\.json(?:\.[a-f0-9-]{36})?\.pending$/i.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    const meta = await fs.stat(file).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    if (meta && now - meta.mtimeMs >= 10 * 60_000) await fs.rm(file, { force: true });
  }
}

export function createAuthManager({ repos, sessions = new Map(), snapshotIntervalMs = 1500, loginTimeoutMs = 10 * 60_000 } = {}) {
  async function status(siteId) {
    const meta = (await repos.AuthStateRepository.meta(siteId)).data || {};
    const exists = await repos.AuthStateRepository.exists(siteId);
    const target = repos.AuthStateRepository.pathFor(siteId);
    const state = exists ? await readStorageState(target) : null;
    const loggingIn = sessions.has(siteId);
    const cookieCount = Array.isArray(state?.cookies) ? state.cookies.length : 0;
    // 登录态只认凭据本身：cookie 存在且未过期即 valid。
    // captcha_blocked 是采集态（本轮遇到风控拦截），不进登录态——历史残留的
    // meta.status=captcha_blocked 也不再让用户扫码后仍看到「需人工验证」。
    const status = loggingIn ? 'logging_in'
      : !cookieCount ? 'unknown'
      : meta.status === 'expired' || storageStateExpired(state) ? 'expired'
      : 'valid';
    return {
      site_id: siteId,
      status,
      code: { unknown: 'AUTH_REQUIRED', expired: 'AUTH_EXPIRED' }[status] || null,
      exists,
      path: target,
      updated_at: meta.updated_at || null,
      cookie_count: cookieCount,
      logging_in: loggingIn,
    };
  }

  async function mark(siteId, next) {
    await repos.AuthStateRepository.setMeta(siteId, { status: next });
    await repos.SiteRepository.update(siteId, { auth_status: next });
    return ok({ site_id: siteId, status: next });
  }

  /** 采集前门禁：登录态缺失 → AUTH_REQUIRED；cookie 全过期 → AUTH_EXPIRED 并落状态。 */
  async function requireValid(siteId, { markExpired = true } = {}) {
    const s = await status(siteId);
    if (s.status === 'expired') {
      if (markExpired) await mark(siteId, 'expired');
      return failure('AUTH_EXPIRED', { site: siteId });
    }
    if (s.status !== 'valid') return failure(s.code || 'AUTH_REQUIRED', { site: siteId });
    return ok(s);
  }

  async function finalize(siteId, { keepOpenOnMissing = false } = {}) {
    const s = sessions.get(siteId);
    if (!s || s.finalized) return s?.result || 'none';
    s.finalized = true;
    try {
      const st = await s.readState();
      if (Array.isArray(st.cookies)) s.snapshot = st;
    } catch { /* 窗口已关闭，用最后一次定时快照 */ }

    const hasNewCookies = (s.snapshot?.cookies.length || 0) > s.baseline;
    if (!hasNewCookies && keepOpenOnMissing && !s.disconnected) {
      s.finalized = false;
      return 'keep_open';
    }
    s.closed = true;
    if (s.timer) clearInterval(s.timer);
    clearTimeout(s.expiry);

    if (hasNewCookies) {
      const pending = `${s.target}.${randomUUID()}.pending`;
      try {
        await fs.writeFile(pending, JSON.stringify(s.snapshot), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        await fs.rename(pending, s.target);
        await mark(siteId, 'valid');
        s.result = 'saved';
      } catch {
        s.result = 'failed';
      } finally {
        await fs.rm(pending, { force: true }).catch(() => undefined);
      }
    } else {
      try {
        await mark(siteId, s.prevStatus || 'unknown');
        s.result = 'no_cookies';
      } catch {
        s.result = 'failed';
      }
    }
    sessions.delete(siteId);
    return s.result;
  }

  /** 打开有头浏览器，本人在里面登录；登录期间持续快照，关窗即自动保存。 */
  async function beginLogin(siteId, { playwright, url, intervalMs } = {}) {
    if (!playwright) return failure('PLAYWRIGHT_MISSING', { site: siteId });
    if (!url) return failure('RULE_MISSING', { site: siteId, field: '登录入口' });
    if (sessions.has(siteId)) {
      return err('AUTH_REQUIRED', '该平台的登录窗口已打开', '请在现有窗口完成验证，或先取消本次登录');
    }
    const prev = await status(siteId);

    let browser;
    try {
      browser = await playwright.chromium.launch({ headless: false });
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      // D3=B′ 修订：本人扫码期间读取同域 cookies + 网页存储（白名单 + 过滤密码类键）。
      const readState = async () => platformStorageState(siteId, context);

      const target = repos.AuthStateRepository.pathFor(siteId);
      await fs.mkdir(path.dirname(target), { recursive: true });
      const session = {
        browser, context, page, target, readState, snapshot: null,
        baseline: 0, timer: null, finalized: false, closed: false, disconnected: false,
        prevStatus: prev.status, result: 'none',
      };
      try {
        const initial = await readState();
        session.baseline = Array.isArray(initial.cookies) ? initial.cookies.length : 0;
      } catch { /* 首次状态读不到按 0 处理 */ }

      let reading = false;
      const tick = async () => {
        if (session.closed || session.finalized || reading) return;
        reading = true;
        try {
          const st = await readState();
          if (!session.closed && !session.finalized && Array.isArray(st.cookies)) session.snapshot = st;
        } catch { /* 窗口正在关闭，忽略单次快照 */ }
        finally { reading = false; }
      };
      await tick();
      const ms = Math.max(5000, Number(intervalMs ?? snapshotIntervalMs) || 5000);
      session.timer = setInterval(() => { void tick(); }, ms);
      session.timer.unref?.();
      sessions.set(siteId, session);
      session.expiry = setTimeout(() => {
        if (sessions.get(siteId) === session) void cancelLogin(siteId).catch(() => undefined);
      }, loginTimeoutMs);
      session.expiry.unref?.();
      browser.on('disconnected', () => {
        session.disconnected = true;
        if (sessions.get(siteId) === session) void finalize(siteId).catch(() => undefined);
      });
      await mark(siteId, 'logging_in');
      return ok({
        site_id: siteId, url,
        message: '已打开浏览器窗口，请本人在里面登录或扫码；登录完成后关闭窗口即可自动保存，也可点「确认已登录」',
      });
    } catch (e) {
      if (browser) { try { await browser.close(); } catch { /* 已关闭 */ } }
      return err('AUTH_REQUIRED', `登录窗口没能打开：${String(e && e.message ? e.message : e)}`,
        '确认已安装 Playwright 浏览器，或在配置页填一个可打开的登录页地址');
    }
  }

  /** 显式确认：立刻把最后一次快照落盘；没检测到新 cookies 则如实说明，不假装成功。 */
  async function finishLogin(siteId) {
    const s = sessions.get(siteId);
    if (!s) return err('AUTH_REQUIRED', '这次登录会话已结束', '重新点「登录」再试一次');
    const result = await finalize(siteId, { keepOpenOnMissing: true });
    if (result === 'keep_open') return err('AUTH_REQUIRED', '还没有检测到新的登录信息，登录窗口已保留',
      '等平台页面完成扫码确认或人工验证，再点「确认已登录」');
    try { await s.browser.close(); } catch { /* 已关闭 */ }
    if (result === 'saved') return ok({ site_id: siteId, path: s.target, status: 'valid' });
    return err('AUTH_REQUIRED', '还没有检测到新的登录信息',
      '请在打开的浏览器里完成登录，再点一次「确认已登录」；或关掉窗口让它自动保存');
  }

  /** 取消：丢弃本次快照，不覆盖已有的有效登录态。 */
  async function cancelLogin(siteId) {
    const s = sessions.get(siteId);
    if (!s) return ok();
    if (s.finalized) return err('AUTH_REQUIRED', '登录态正在保存', '等待保存完成后查看登录状态');
    s.finalized = true;
    s.closed = true;
    if (s.timer) clearInterval(s.timer);
    clearTimeout(s.expiry);
    sessions.delete(siteId);
    try { await s.browser.close(); } catch { /* 已关闭 */ }
    await mark(siteId, s.prevStatus || 'unknown');
    return ok();
  }

  /** 返回命中的验证信号，避免在诊断记录中保存完整 URL 或网页内容。 */
  async function challengeSignal(page, rule) {
    if (/(?:^|\/)_____tmd_____\/punish(?:\/|$)/u.test(new URL(page.url()).pathname)) return '验证页地址';
    const signals = [
      ...(rule?.challenge_hints || []).map((hint) => [hint, '站点配置的验证提示']),
      ['.baxia-dialog', '可见的 Baxia 验证弹层'],
      ['iframe[src*="_____tmd_____/punish"], iframe[src*="action=captcha"]', '可见的验证码框架'],
    ];
    for (const [hint, signal] of signals) {
      try {
        if (typeof hint !== 'string') continue;
        for (const match of await page.locator(hint).all()) {
          if (await match.isVisible()) return signal;
        }
      } catch { /* 单个提示词不可用不阻断 */ }
    }
    return null;
  }

  /** 过期页面判定：规则提示选择器 + URL 重定向双路，任一路命中即认为需重新授权。 */
  async function looksLikeLoginRequired(page, rule, entryUrl) {
    const hints = Array.isArray(rule?.login_required_hints) ? rule.login_required_hints : [];
    for (const hint of hints) {
      try {
        if (typeof hint === 'string' && (await page.locator(hint).count()) > 0) return true;
      } catch { /* 单个提示词不可用不阻断 */ }
    }
    return loginRedirected(page.url(), entryUrl, rule);
  }

  return Object.freeze({
    status, requireValid, mark, beginLogin, finishLogin, cancelLogin,
    challengeSignal, looksLikeLoginRequired, sessions,
  });
}
