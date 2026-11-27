import assert from 'node:assert/strict';
import test from 'node:test';
import { createDirectResearch } from '../../app/server/direct-research.js';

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
