import { ok, err } from '../core/shared/result.ts';
import { productImageUrl } from '../core/shared/thumbnail.ts';

const amazonDomains = { US: 'amazon.com', GB: 'amazon.co.uk', DE: 'amazon.de', JP: 'amazon.co.jp' };
const fastMossCurrencies = { US: 'USD', GB: 'GBP', DE: 'EUR', JP: 'JPY', TH: 'THB', ID: 'IDR', VN: 'VND', MY: 'MYR', PH: 'PHP', SG: 'SGD', MX: 'MXN', BR: 'BRL', ES: 'EUR', FR: 'EUR', IT: 'EUR' };
const providers = { amazon: 'linkfox', ozon: 'linkfox', tiktok_shop: 'fastmoss' };
const configNames = { linkfox: 'LinkFox', fastmoss: 'FastMoss' };

const failed = (message, hint = '检查查询条件或到基础配置核对连接') => err('STORAGE_FAILED', message, hint);
const numeric = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const productId = (value) => typeof value === 'string' ? value : Number.isSafeInteger(value) ? String(value) : null;

/**
 * @param {{env?: Object, fetcher?: Function, observe?: (entry:Object)=>void}} opts
 * observe 为可选成本账本钩子：只在真正发起外部请求后触发，失败不影响主流程。
 */
export function createDirectResearch({ env = process.env, fetcher = fetch, observe = null } = {}) {
  const keys = {
    linkfox: (env.LINKFOX_AGENT_API_KEY || env.LINKFOXAGENT_API_KEY || '').trim(),
    fastmoss: (env.AUTO_PICK_FASTMOSS_API_KEY || '').trim(),
  };
  /** 记账钩子隔离：同步抛错或异步拒绝都不能影响查询主流程。 */
  function safeObserve(entry) {
    if (!observe) return;
    try { void Promise.resolve(observe(entry)).catch(() => undefined); }
    catch { /* 钩子本身故障与本工具无关，静默 */ }
  }
  /** 包一层 fetcher：仅当请求真的发出才记账（本地校验拒绝不记）。 */
  async function metered(provider, operation, body) {
    const ctx = { called: false, httpStatus: null, ms: null };
    const trackedFetcher = async (url, init) => {
      ctx.called = true;
      const started = performance.now();
      try {
        const res = await fetcher(url, init);
        ctx.httpStatus = res.status;
        return res;
      } finally {
        // 成功、失败都记耗时：从真正发起请求开始计时，不把参数校验等本地开销算进去。
        ctx.ms = performance.now() - started;
      }
    };
    let result;
    try {
      result = await body(trackedFetcher);
    } catch (error) {
      if (ctx.called) safeObserve({ provider, operation, httpStatus: ctx.httpStatus, ms: ctx.ms,
        result: { ok: false, message: String(error && error.message ? error.message : error) } });
      throw error;
    }
    if (ctx.called) safeObserve({ provider, operation, httpStatus: ctx.httpStatus, ms: ctx.ms, result });
    return result;
  }
  const status = () => ok(Object.fromEntries(Object.keys(configNames).map((provider) => [provider, Boolean(keys[provider])])));
  function configure({ provider, key, clear } = {}) {
    if (!Object.hasOwn(configNames, provider)) return failed('未知的数据源');
    if (clear === true) keys[provider] = '';
    else {
      const value = typeof key === 'string' ? key.trim() : '';
      if (!/^[!-~]{1,1024}$/.test(value)) return failed('API Key 格式无效', '复制服务商提供的完整 API Key');
      keys[provider] = value;
    }
    return status();
  }

  async function search({ platform, market, query, limit } = {}, fetcherFn = fetcher) {
    const keyword = typeof query === 'string' ? query.trim() : '';
    if (!Object.hasOwn(providers, platform) || !keyword || keyword.length > 80 || ![10, 20].includes(limit)) {
      return failed('请选择平台并填写有效关键词');
    }
    const provider = providers[platform];
    const key = keys[provider];
    if (!key) return failed(`请先配置 ${configNames[provider]} API Key`, '打开基础配置 → 第三方连接');
    const isTikTok = platform === 'tiktok_shop';
    let endpoint, body, map, tool, window, caveat;
    if (platform === 'amazon') {
      if (!Object.hasOwn(amazonDomains, market)) return failed('不支持此亚马逊站点');
      endpoint = 'https://tool-gateway.linkfox.com/amazon/search';
      body = { keyword, amazonDomain: amazonDomains[market], sort: 'relevanceblender', page: 1, includeSellerSpriteData: false };
      map = (r) => ({ id: productId(r.asin), title: r.title, url: r.asinUrl, image_url: productImageUrl(r.imageUrl),
        price: numeric(r.extractedPrice) ?? numeric(r.price), currency: r.currency, price_type: '页面展示价' });
      tool = 'LinkFox 亚马逊前台搜索';
      window = '查询时的前台搜索结果';
      caveat = '未启用卖家精灵销量补全。';
    } else if (isTikTok) {
      if (!Object.hasOwn(fastMossCurrencies, market)) return failed('不支持此 TikTok Shop 站点');
      endpoint = 'https://openapi.fastmoss.com/product/v1/search';
      body = { keywords: keyword, filter: { region: market }, orderby: [{ field: 'day7_units_sold', order: 'desc' }], page: 1, pagesize: limit };
      map = (r) => ({ id: productId(r.product_id), title: r.title, url: r.tiktok_url, source_url: r.fastmoss_url, image_url: productImageUrl(r.cover),
        price: numeric(r.floor_price), currency: fastMossCurrencies[market], price_type: '最低规格价',
        units_sold: numeric(r.day7_units_sold), sales_basis: 'FastMoss 近 7 天售出件数' });
      tool = 'FastMoss 商品搜索 API';
      window = '近 7 天（接口未提供起止日期及时区）';
      caveat = '销量未注明估算或实测；关键词可能命中其他类目。';
    } else {
      if (market !== 'RU') return failed('Ozon 当前仅支持俄罗斯站');
      if (/\p{Script=Han}/u.test(keyword)) return failed('Ozon 请填写俄语关键词或商品原文', '例如「органайзер」表示收纳用品');
      endpoint = 'https://tool-gateway.linkfox.com/mpstats/ozon/productSearch';
      body = { keyword };
      map = (r) => ({ id: productId(r.productId), title: r.title, url: r.productPageUrl, image_url: productImageUrl(r.imageUrl) });
      tool = 'LinkFox MPSTATS Ozon 商品搜索';
      window = '关键词搜索样本（接口未返回销量时间窗）';
      caveat = '该搜索接口只返回商品身份信息，价格和销量需到原页或详情核对。';
    }
    try {
      const response = await fetcherFn(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
        headers: { 'Content-Type': 'application/json', Authorization: isTikTok ? `Bearer ${key}` : key,
          ...(isTikTok ? {} : { 'User-Agent': 'LinkFox-Skill/2.0' }) }, body: JSON.stringify(body),
      });
      if ([401, 403].includes(response.status)) return failed(`${configNames[provider]} 拒绝访问`, '核对 API Key 和商品搜索权限');
      if ([402, 429].includes(response.status)) return failed(`${configNames[provider]} 配额不足或查询过于频繁`);
      if (!response.ok) return failed(`${configNames[provider]} 服务暂时无法完成查询`);
      const payload = await response.json();
      const linkfoxError = payload.errcode != null && String(payload.errcode).trim() !== '' &&
        (!Number.isInteger(Number(payload.errcode)) || Number(payload.errcode) < 200 || Number(payload.errcode) >= 300);
      if (isTikTok ? payload.code !== 0 : linkfoxError || (platform === 'ozon' && payload.code != null && String(payload.code) !== '200')) {
        return failed(`${configNames[provider]} 返回查询失败`, '检查商品接口权限、余额和搜索条件');
      }
      const rows = isTikTok ? payload.data?.list : payload.products;
      if (!Array.isArray(rows)) return failed('数据源返回结构异常');
      if (!rows.length) return ok(null);
      const items = rows.filter((row) => row && (!isTikTok || !row.region || row.region === market))
        .map(map).filter((row) => row.title && (row.id || row.url)).slice(0, limit);
      if (!items.length) return failed('数据源没有返回可核对的商品记录');
      return ok({ provider, platform, market, query: keyword, tool, window, items,
        coverage: `只调用一次商品搜索；来源返回 ${rows.length} 条，本轮展示 ${items.length} 条`, caveat });
    } catch {
      return failed(`${configNames[provider]} 连接失败或超时`, '检查网络后再查，系统未自动重试');
    }
  }
  async function search1688(keyword, fetcherFn = fetcher) {
    if (typeof keyword !== 'string' || keyword.length > 50 || !/\p{Script=Han}/u.test(keyword)) {
      return failed('1688 需要中文商品检索词，最多 50 字');
    }
    if (!keys.linkfox) return err('LINKFOX_CONNECTION_MISSING', '1688 自动查询尚未连接 LinkFox', '打开基础配置 → 第三方连接，查看 LinkFox 接入方式');
    const denied = () => err('LINKFOX_ACCESS_DENIED', 'LinkFox 凭据无效、已过期或没有 1688 商品搜索权限', '在 LinkFox 核对账号和商品搜索权限');
    const quota = () => err('LINKFOX_QUOTA_LIMIT', 'LinkFox 算力不足或查询过于频繁', '在 LinkFox 核对额度或稍后重试');
    try {
      const response = await fetcherFn('https://tool-gateway.linkfox.com/dld/productSearch', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
        headers: { 'Content-Type': 'application/json', Authorization: keys.linkfox, 'User-Agent': 'LinkFox-Skill/2.0' },
        body: JSON.stringify({ keyWord: keyword, pageIndex: 1, pageSize: 10 }),
      });
      if ([401, 403].includes(response.status)) return denied();
      if ([402, 429].includes(response.status)) return quota();
      if (!response.ok) return failed('LinkFox 暂时无法查询 1688');
      const payload = await response.json();
      const code = [payload.errcode, payload.errorCode].find((value) => value != null && String(value).trim() && !(Number(value) >= 200 && Number(value) < 300));
      if (code != null) {
        if ([401, 403].includes(Number(code))) return denied();
        if ([402, 429].includes(Number(code))) return quota();
        return failed('LinkFox 拒绝本次 1688 查询');
      }
      if (!Array.isArray(payload.products)) return failed('1688 查询返回结构异常');
      const string = (value) => typeof value === 'string' ? value.trim().slice(0, 500) : null;
      const items = payload.products.filter((row) => row?.title).slice(0, 10).map((row) => {
        const id = productId(row.offerId);
        let url = null;
        try {
          const link = new URL(row.asinUrl);
          if (link.protocol === 'https:' && link.hostname === 'detail.1688.com') url = link.href;
        } catch { /* 使用服务返回的商品编号核验原页 */ }
        if (!url && /^\d+$/u.test(id || '')) url = `https://detail.1688.com/offer/${id}.html`;
        const imageUrl = productImageUrl(row.imageUrl);
        return { id, url, ...(imageUrl && { image_url: imageUrl }), title: string(row.title), supplier: string(row.company), price: numeric(row.price),
          currency: string(row.currency) || 'CNY', minimumOrder: numeric(row.quantityBegin), unit: string(row.unit),
          tiers: string(row.quantityPrices), sampleFee: null, shipping: null, match: '规格待核对' };
      }).filter((row) => row.url && row.title);
      if (payload.products.length && !items.length) return failed('1688 返回了记录，但没有可核验的商品链接');
      return ok({ platform: '1688', tool: 'LinkFox · 店雷达 1688 商品搜索', keyword, queriedAt: new Date().toISOString(),
        total: numeric(payload.total), items });
    } catch {
      return failed('1688 搜索连接失败或超时', '保留历史结果，检查网络后可手动重试');
    }
  }

  async function detail1688(offerId, fetcherFn = fetcher) {
    if (!keys.linkfox || !/^[1-9]\d{0,49}$/u.test(offerId || '')) return failed('缺少可查询的 1688 商品编号或连接');
    try {
      const response = await fetcherFn('https://tool-gateway.linkfox.com/alibaba1688/productDetail', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25_000),
        headers: { 'Content-Type': 'application/json', Authorization: keys.linkfox, 'User-Agent': 'LinkFox-Skill/2.0' },
        body: JSON.stringify({ offerId }),
      });
      if (!response.ok) return failed('1688 商品详情未返回，请核对详情权限');
      const row = await response.json();
      if (productId(row.offerId) !== offerId || (row.errcode != null && String(row.errcode).trim() && Number(row.errcode) !== 200)) {
        return failed('1688 商品详情不可用或商品编号不一致');
      }
      const money = (value) => typeof value === 'string' && /^\d+(?:\.\d+)?$/u.test(value.trim()) ? value.trim() : numeric(value);
      const skus = Array.isArray(row.skuList) ? row.skuList.filter((sku) => productId(sku?.skuId)).slice(0, 8).map((sku) => ({
        id: productId(sku.skuId), onePiece: money(sku.retailPrice), listedPrice: money(sku.price),
      })) : [];
      const tiers = Array.isArray(row.saleInfo?.priceRanges) ? row.saleInfo.priceRanges
        .filter((tier) => Number.isInteger(tier?.startQuantity) && tier.startQuantity > 0 && money(tier.price) != null)
        .slice(0, 8).map((tier) => ({ quantity: tier.startQuantity, price: money(tier.price) })) : [];
      return ok({ offerId, queriedAt: new Date().toISOString(), minimumOrder: numeric(row.minOrderQuantity),
        attributes: Array.isArray(row.productAttributes) ? row.productAttributes.filter((item) =>
          typeof item?.attributeName === 'string' && typeof item?.value === 'string').slice(0, 8)
          .map((item) => ({ name: item.attributeName.slice(0, 60), value: item.value.slice(0, 120) })) : [],
        skus, tiers });
    } catch {
      return failed('1688 商品详情连接失败或超时');
    }
  }

  async function testConnection(provider) {
    if (!Object.hasOwn(configNames, provider)) return failed('未知的数据源');
    if (!keys[provider]) return failed(`请先应用 ${configNames[provider]} API Key`);
    const result = provider === 'linkfox'
      ? await api.search1688('桌面收纳盒')
      : await api.search({ platform: 'tiktok_shop', market: 'US', query: 'desk organizer', limit: 10 });
    return result.ok ? ok({ count: result.data?.items.length ?? 0 }) : result;
  }

  // 成本账本包装：只在真正发出 HTTP 请求后记账；无 observe 时原样返回，零开销。
  // testConnection 经由 api 调用，保证连接测试也记账，避免闭包时序问题。
  const api = {
    status,
    configure,
    search: (input) => metered(providers[input?.platform] || 'unknown', 'search', (fn) => search(input, fn)),
    search1688: (keyword) => metered('linkfox', 'search1688', (fn) => search1688(keyword, fn)),
    detail1688: (offerId) => metered('linkfox', 'detail1688', (fn) => detail1688(offerId, fn)),
    testConnection,
  };
  return api;
}
