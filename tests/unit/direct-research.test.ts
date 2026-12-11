import assert from 'node:assert/strict';
import test from 'node:test';
import { createDirectResearch } from '../../app/server/direct-research.ts';
import { classifyOutcome } from '../../app/core/service/usage-ledger.ts';

test('1688 保留供应商、阶梯价和起批量，按真实商品链接回填', async () => {
  const calls = [];
  const api = createDirectResearch({ env: {}, fetcher: async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return new Response(JSON.stringify({ total: 2, products: [
      { offerId: '123456789', title: '增高架', company: '样本店', price: 18, quantityBegin: 3, unit: '件', quantityPrices: '3–9 件 18 元', imageUrl: '//img.alicdn.com/product.jpg' },
      { title: '链接不可核验', asinUrl: 'https://example.org/' },
    ] }));
  } });
  assert.equal((await api.search1688('电脑增高架')).code, 'LINKFOX_CONNECTION_MISSING');
  assert.equal(calls.length, 0);
  api.configure({ provider: 'linkfox', key: 'test-key' });
  const result = (await api.search1688('电脑增高架')).data;
  assert.deepEqual(calls, [['https://tool-gateway.linkfox.com/dld/productSearch', { keyWord: '电脑增高架', pageIndex: 1, pageSize: 10 }]]);
  assert.deepEqual(result.items, [{ id: '123456789', url: 'https://detail.1688.com/offer/123456789.html',
    title: '增高架', image_url: 'https://img.alicdn.com/product.jpg', supplier: '样本店', price: 18, currency: 'CNY', minimumOrder: 3, unit: '件',
    tiers: '3–9 件 18 元', sampleFee: null, shipping: null, match: '规格待核对' }]);
});

test('1688 区分本机未连接、上游权限不足和额度错误', async () => {
  let response;
  const api = createDirectResearch({ env: { LINKFOX_AGENT_API_KEY: 'test' }, fetcher: async () => response });
  response = new Response('{}', { status: 403 });
  assert.equal((await api.search1688('电脑增高架')).code, 'LINKFOX_ACCESS_DENIED');
  response = new Response(JSON.stringify({ errcode: '', errorCode: 402 }));
  assert.equal((await api.search1688('电脑增高架')).code, 'LINKFOX_QUOTA_LIMIT');
});

test('1688 详情绑定商品编号，不用 SKU 标示价填补缺失的一件价', async () => {
  const api = createDirectResearch({ env: { LINKFOX_AGENT_API_KEY: 'test' }, fetcher: async (url, init) => {
    assert.match(url, /\/alibaba1688\/productDetail$/u);
    assert.deepEqual(JSON.parse(init.body), { offerId: '123456' });
    return new Response(JSON.stringify({ errcode: 200, offerId: '123456', skuList: [{ skuId: '123', price: '4.05' }],
      saleInfo: { priceRanges: [{ startQuantity: 2, price: '4.05' }] } }));
  } });
  const detail = (await api.detail1688('123456')).data;
  assert.deepEqual(detail.skus, [{ id: '123', onePiece: null, listedPrice: '4.05' }]);
  assert.deepEqual(detail.tiers, [{ quantity: 2, price: '4.05' }]);
});

test('三个平台使用各自官方接口，保留原始销量和空缺指标', async () => {
  const calls = [];
  const api = createDirectResearch({ env: { LINKFOX_AGENT_API_KEY: 'linkfox-key' },
    fetcher: async (endpoint, init) => {
      calls.push({ endpoint, body: JSON.parse(init.body), auth: init.headers.Authorization });
      const data = endpoint.includes('fastmoss')
        ? { code: 0, data: { list: [{ product_id: '1731969778477208162', title: 'Pens', region: 'US',
          day7_units_sold: 0, floor_price: 2.5, fastmoss_url: 'https://www.fastmoss.com/e-commerce/detail/1731969778477208162' }] } }
        : endpoint.includes('/amazon/')
          ? { products: [{ asin: 'B012345678', title: 'Organizer', extractedPrice: 9.99, currency: 'USD' }] }
          : { code: '200', products: [{ productId: 12, title: 'органайзер', productPageUrl: 'https://www.ozon.ru/product/12/' }] };
      return new Response(JSON.stringify(data));
    },
  });
  assert.deepEqual(api.status().data, { linkfox: true, fastmoss: false });
  assert.equal(api.configure({ provider: 'fastmoss', key: 'two words' }).ok, false);
  assert.deepEqual(api.configure({ provider: 'fastmoss', key: 'test-key' }).data, { linkfox: true, fastmoss: true });
  const start = { query: 'desk organizer', market: 'US', limit: 10 };
  const amazon = (await api.search({ ...start, platform: 'amazon' })).data;
  assert.equal(amazon.items[0].price, 9.99);
  assert.equal(calls[0].body.includeSellerSpriteData, false);
  assert.equal(calls[0].auth, 'linkfox-key');
  const tiktok = (await api.search({ ...start, platform: 'tiktok_shop' })).data;
  assert.equal(tiktok.items[0].units_sold, 0);
  assert.equal(tiktok.items[0].id, '1731969778477208162');
  assert.equal(calls[1].auth, 'Bearer test-key');
  assert.equal(calls[1].body.orderby[0].field, 'day7_units_sold');
  const ozon = (await api.search({ ...start, platform: 'ozon', market: 'RU', query: 'органайзер' })).data;
  assert.equal(ozon.items[0].id, '12');
  assert.equal(ozon.items[0].price, undefined);
  assert.deepEqual(calls[2].body, { keyword: 'органайзер' });
  assert.equal(api.configure({ provider: 'fastmoss', clear: true }).data.fastmoss, false);
  assert.equal((await api.search({ ...start, platform: 'tiktok_shop' })).ok, false);
  assert.equal(calls.length, 3);
});

test('权限错误、上游空结果、市场或关键词不匹配可区分', async () => {
  const input = { platform: 'ozon', market: 'RU', query: 'органайзер', limit: 20 };
  let response = new Response('{}', { status: 403 });
  const api = createDirectResearch({ env: { LINKFOX_AGENT_API_KEY: 'key' }, fetcher: async () => response });
  assert.match((await api.search(input)).message, /拒绝访问/);
  assert.equal((await api.search({ ...input, market: 'US' })).ok, false);
  assert.match((await api.search({ ...input, query: '收纳' })).message, /俄语/);
  response = new Response(JSON.stringify({ code: '200', products: [] }));
  assert.deepEqual(await api.search(input), { ok: true, data: null });
});

test('成本账本只在真实请求后触发：本地拒绝不记账，配额错误按 402/429 归类', async () => {
  const observed = [];
  let response = new Response(JSON.stringify({ products: [{ asin: 'B1', title: 'Organizer' }] }));
  const api = createDirectResearch({ env: { LINKFOX_AGENT_API_KEY: 'key' },
    fetcher: async () => response,
    observe: (entry) => observed.push(entry) });
  await api.search({ platform: 'amazon', market: 'US', query: '收纳', limit: 10 });
  assert.equal(observed.length, 1);
  assert.equal(observed[0].provider, 'linkfox');
  assert.equal(observed[0].operation, 'search');
  assert.equal(observed[0].httpStatus, 200);
  response = new Response('{}', { status: 429 });
  await api.search({ platform: 'amazon', market: 'US', query: '收纳', limit: 10 });
  assert.equal(observed[1].httpStatus, 429);
  const badge = classifyOutcome({ ok: false, message: '配额不足或查询过于频繁' }, observed[1].httpStatus);
  assert.equal(badge, 'quota');
  await api.search({ platform: 'amazon', market: 'US', query: '', limit: 10 });
  assert.equal(observed.length, 2);
});

test('账本钩子抛错不影响查询结果', async () => {
  const api = createDirectResearch({ env: { LINKFOX_AGENT_API_KEY: 'key' },
    fetcher: async () => new Response(JSON.stringify({ products: [{ asin: 'B1', title: 'Organizer' }] })),
    observe: () => { throw new Error('ledger down'); } });
  const result = await api.search({ platform: 'amazon', market: 'US', query: '收纳', limit: 10 });
  assert.equal(result.ok, true);
  assert.equal(result.data.items.length, 1);
});

test('账本记录真实耗时：429 与 fetch 失败路径都带 ms', async () => {
  const observed = [];
  const api = createDirectResearch({ env: { LINKFOX_AGENT_API_KEY: 'key' },
    fetcher: async () => { await new Promise((r) => setTimeout(r, 3)); return new Response('{}', { status: 429 }); },
    observe: (entry) => observed.push(entry) });
  await api.search({ platform: 'amazon', market: 'US', query: '收纳', limit: 10 });
  assert.equal(typeof observed[0].ms, 'number');
  assert.ok(observed[0].ms >= 3);

  const failedObserved = [];
  const failing = createDirectResearch({ env: { LINKFOX_AGENT_API_KEY: 'key' },
    fetcher: async () => { throw new Error('断网'); },
    observe: (entry) => failedObserved.push(entry) });
  await failing.search({ platform: 'amazon', market: 'US', query: '收纳', limit: 10 }).catch(() => null);
  assert.equal(failedObserved.length, 1);
  assert.equal(typeof failedObserved[0].ms, 'number');
  assert.ok(failedObserved[0].ms >= 0);
});
