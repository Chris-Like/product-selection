import { err, ok } from '../core/shared/result.ts';
import { loadPlaywright } from './driver.ts';
import { captureThumbnail } from './thumbnails.ts';

export const domesticWebSites = {
  '1688': { name: '1688', search: (q: string) => `https://s.1688.com/selloffer/offer_search.htm?keywords=${encodeURIComponent(q)}` },
  pinduoduo: { name: '拼多多', search: (q: string) => `https://mobile.yangkeduo.com/search_result.html?search_key=${encodeURIComponent(q)}` },
  douyin: { name: '抖音', search: (q: string) => `https://www.douyin.com/search/${encodeURIComponent(q)}?type=product` },
  xiaohongshu: { name: '小红书', search: (q: string) => `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(q)}` },
} as const;
export type DomesticWebSite = keyof typeof domesticWebSites;
export function isDomesticWebSite(site: unknown): site is DomesticWebSite {
  return typeof site === 'string' && Object.hasOwn(domesticWebSites, site);
}

export function webProductLink(site: DomesticWebSite, href: string) {
  try {
    const url = new URL(href);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
    const { hostname, pathname } = url;
    let id: string | null | undefined;
    let parameter = '';
    if (site === '1688' && hostname === 'detail.1688.com') id = pathname.match(/^\/offer\/(\d+)\.html$/u)?.[1];
    if (site === 'pinduoduo' && hostname === 'mobile.yangkeduo.com' && pathname === '/goods.html') parameter = 'goods_id';
    if (site === 'douyin' && hostname === 'haohuo.jinritemai.com' &&
      /^\/(?:views\/product\/(?:item2?|detail)|ecommerce\/trade\/detail\/index\.html)$/u.test(pathname)) parameter = 'id';
    if (site === 'xiaohongshu' && ['www.xiaohongshu.com', 'fe.xiaohongshu.com'].includes(hostname)) {
      id = pathname.match(/^\/(?:goods-detail\/|(?:goods|product)\/(?:detail\/)?)([a-f\d]{24})\/?$/iu)?.[1];
    }
    if (parameter) {
      id = url.searchParams.get(parameter);
      if (!id || !/^\d{4,30}$/u.test(id)) return null;
    }
    if (!id) return null;
    return { id, url: url.origin + pathname + (parameter ? `?${parameter}=${id}` : '') };
  } catch { return null; }
}

const problem = (code: string, message: string, hint: string) => err(code, message, hint);
export async function captureDomesticWeb(site: DomesticWebSite, query: string, auth, loadBrowser = loadPlaywright) {
  const { name, search } = domesticWebSites[site];
  const productPage = webProductLink(site, query);
  const state = await auth.requireValid(site);
  if (!state.ok) {
    const message = state.code === 'AUTH_EXPIRED' ? `${name}登录已过期`
      : state.code === 'CAPTCHA_BLOCKED' ? `${name}需要人工验证` : `${name}未登录`;
    return problem(state.code, message, '在基础配置完成登录或验证后重试');
  }
  const playwright = await loadBrowser();
  if (!playwright) return problem('PLAYWRIGHT_MISSING', '本机缺少浏览器采集组件', '使用一键启动脚本安装 Chromium');
  const source = productPage?.url || search(query);
  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true, timeout: 12_000 });
    const context = await browser.newContext({ storageState: state.data.path });
    const page = await context.newPage();
    await page.goto(source, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    await page.waitForSelector('main a[href], a[href*="goods"], a[href*="product"], a[href*="/offer/"]', { timeout: 6_000 }).catch(() => {});
    const pageUrl = new URL(page.url());
    const expected = new URL(source);
    const visible = await page.evaluate(() => ({
      text: (document.title + ' ' + (document.body?.innerText || '').slice(0, 160)).trim(),
      productTitle: (document.querySelector<HTMLElement>('[itemprop="name"], h1')?.innerText ||
        document.querySelector<HTMLMetaElement>('meta[property="og:title"]')?.content || '').trim().slice(0, 160),
      links: Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).filter((anchor) => anchor.getClientRects().length > 0)
        .slice(0, 400).map((anchor) => ({
          href: anchor.href, title: (anchor.querySelector<HTMLElement>('[itemprop="name"]')?.innerText ||
            anchor.getAttribute('aria-label') || anchor.getAttribute('title') || anchor.innerText ||
            anchor.querySelector('img[alt]')?.getAttribute('alt') || '').trim().replace(/\s+/gu, ' ').slice(0, 160),
          image: anchor.querySelector('img')?.currentSrc,
        })),
    }));
    if (/验证码|安全验证|访问受限|滑块验证|captcha|verify/iu.test(visible.text) || /(?:captcha|verify|punish)/iu.test(pageUrl.pathname)) {
      // 采集态拦截只回传 CAPTCHA_BLOCKED，不写登录态 auth_status。
      return problem('CAPTCHA_BLOCKED', `${name}要求人工验证，本轮未采集`, '在基础配置完成验证后再试');
    }
    if (/(?:^|\.)(?:login|passport|signin)\./iu.test(pageUrl.hostname) ||
      /(?:login|passport|signin)/iu.test(pageUrl.pathname) ||
      /^.{0,25}(?:登录后|请先登录)/u.test(visible.text)) {
      await auth.mark(site, 'expired');
      return problem('AUTH_EXPIRED', `${name}登录态不可用，页面要求重新登录`, '回到基础配置重新登录');
    }
    if (pageUrl.hostname !== expected.hostname || decodeURI(pageUrl.pathname) !== decodeURI(expected.pathname) ||
      [...expected.searchParams].some(([key, value]) => pageUrl.searchParams.get(key) !== value)) {
      return problem('PAGE_CHANGED', `${name}未保留这次搜索条件`, '本轮未保存其他页面的数据');
    }
    const seen = new Set<string>();
    const items = [];
    if (productPage && visible.productTitle.length >= 3 && !/^(?:拼多多|抖音|小红书|1688|商品详情)$/u.test(visible.productTitle)) {
      items.push({ ...productPage, title: visible.productTitle });
    }
    for (const link of productPage ? [] : visible.links) {
      const identity = webProductLink(site, link.href);
      if (!identity || seen.has(identity.id) || link.title.length < 3 || /^(?:查看商品|商品详情|去购买|立即购买|查看详情)$/u.test(link.title)) continue;
      seen.add(identity.id);
      items.push({ ...identity, title: link.title, image: link.image });
      if (items.length === 20) break;
    }
    if (!items.length) return problem('RULE_MISSING', `${name}网页未露出能核验的商品链接`, '检查商品搜索页和登录状态；也可从该平台导入 Excel');
    return ok({ provider: 'retail_web', platform: site, market: 'CN', query: productPage?.url || query, tool: `${name}网页登录态采集`,
      window: '本次网页观察', items: await Promise.all(items.map(async ({ image, ...item }) => ({ ...item, thumbnail: await captureThumbnail(image) }))),
      coverage: `本页取得 ${items.length} 条可核验商品链接`,
      caveat: '仅保存可核验的商品标题和原页，价格、销量和规格待核对。' });
  } catch {
    return problem('STORAGE_FAILED', `${name}网页采集未完成`, '检查网络、浏览器组件和登录状态后重试');
  } finally {
    await browser?.close().catch(() => {});
  }
}
