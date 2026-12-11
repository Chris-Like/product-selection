import { loadPlaywright } from './driver.ts';

function productUrl(input: string) {
  const url = new URL(input);
  const paths = { 'item.taobao.com': '/item.htm', 'detail.tmall.com': '/item.htm' };
  const id = url.searchParams.get('id');
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !Object.hasOwn(paths, url.hostname) || paths[url.hostname] !== url.pathname || !/^\d{4,30}$/u.test(id || '')) return null;
  return { id, url: `https://${url.hostname}${url.pathname}?id=${id}` };
}

export async function readTaobaoDetail(input: string, auth) {
  const product = productUrl(input);
  if (!product) return { message: '候选缺少可核验的淘宝或天猫商品原链接。' };
  const snapshot = await auth.requireValid('taobao', { markExpired: false });
  const playwright = await loadPlaywright();
  if (!playwright) return { message: '本机浏览器组件暂不可用。' };
  const browser = await playwright.chromium.launch({ headless: true, timeout: 8000 });
  try {
    const context = await browser.newContext(snapshot.ok ? { storageState: snapshot.data.path } : {});
    const page = await context.newPage();
    await page.goto(product.url, { waitUntil: 'domcontentloaded', timeout: 12000 });
    if (await auth.challengeSignal(page, {})) return { message: '淘宝详情页要求验证，本次未填入。' };
    if (productUrl(page.url())?.id !== product.id) return { message: '未到达原商品详情页，可能需要登录或验证。' };
    const documents = await page.locator('script[type="application/ld+json"]').allTextContents();
    const products = documents.flatMap((text) => {
      try {
        const value = JSON.parse(text);
        return [value].flat().flatMap((node) => [node, ...(Array.isArray(node?.['@graph']) ? node['@graph'] : [])])
          .filter((node) => [node?.['@type']].flat().includes('Product'));
      } catch { return []; }
    });
    if (products.length !== 1) return { message: '详情页未提供可唯一确认的结构化商品规格与报价。' };
    const [detail] = products;
    const properties = Array.isArray(detail.additionalProperty) ? detail.additionalProperty : [];
    const spec = properties.filter(({ name, value }) => typeof name === 'string' && ['string', 'number'].includes(typeof value))
      .map(({ name, value }) => `${name}：${value}`).join('；').slice(0, 500);
    const offers = [detail.offers].flat();
    const offer = offers.length === 1 ? offers[0] : null;
    const price = offer?.['@type'] === 'Offer' && /^[A-Z]{3}$/u.test(offer.priceCurrency || '') &&
      /^\d+(?:\.\d+)?$/u.test(String(offer.price)) && Number(offer.price) > 0 ? `${offer.price} ${offer.priceCurrency}` : '';
    return { spec, price, message: spec || price ? '已读取商品原页结构化数据。' : '原页未提供可确认的规格或单一报价。' };
  } finally {
    await browser.close();
  }
}
