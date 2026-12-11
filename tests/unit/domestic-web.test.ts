import test from 'node:test';
import assert from 'node:assert/strict';
import { captureDomesticWeb, webProductLink } from '../../app/collector/domestic-web.ts';

test('仅接受平台商品页面，丢弃分享追踪参数和小红书笔记链接', () => {
  assert.deepEqual(webProductLink('pinduoduo', 'https://mobile.yangkeduo.com/goods.html?goods_id=123456&token=secret'), {
    id: '123456', url: 'https://mobile.yangkeduo.com/goods.html?goods_id=123456',
  });
  assert.equal(webProductLink('douyin', 'https://haohuo.jinritemai.com/views/product/item2?id=123456').id, '123456');
  assert.equal(webProductLink('xiaohongshu', 'https://www.xiaohongshu.com/explore/601a87f50000000001000a07'), null);
  assert.equal(webProductLink('1688', 'https://detail.1688.com/offer/123456.html').id, '123456');
  assert.equal(webProductLink('1688', 'https://detail.1688.com.example.org/offer/123456.html'), null);
});

test('网页登录态只用于本平台，并从本次落地页保存可核验商品', async () => {
  let target = '';
  let closed = false;
  let blocked = false;
  let loginRequired = false;
  const marks: string[] = [];
  const auth = { requireValid: async (site: string) => {
    assert.equal(site, 'pinduoduo');
    return { ok: true, data: { path: '/local/auth.json' } };
  }, mark: async (site: string, status: string) => { assert.equal(site, 'pinduoduo'); marks.push(status); } };
  const browser = async () => ({ chromium: { launch: async () => ({
    newContext: async ({ storageState }: { storageState: string }) => {
      assert.equal(storageState, '/local/auth.json');
      return { newPage: async () => ({
        goto: async (url: string) => { target = url; },
        waitForSelector: async () => null,
        url: () => loginRequired ? 'https://mobile.yangkeduo.com/login' : target,
        evaluate: async () => ({ text: blocked ? '验证码拦截' : '支架搜索结果', links: [
          { href: 'https://mobile.yangkeduo.com/goods.html?goods_id=123456', title: '桌面电脑支架' },
          { href: 'https://mobile.yangkeduo.com/goods.html?goods_id=123456', title: '重复商品' },
        ] }),
      }) };
    },
    close: async () => { closed = true; },
  }) } });
  const result = await captureDomesticWeb('pinduoduo', '电脑支架', auth, browser);
  assert.equal(result.ok, true);
  assert.equal(result.data.items.length, 1);
  assert.equal(Object.hasOwn(result.data.items[0], 'price'), false);
  assert.equal(closed, true);
  blocked = true;
  assert.equal((await captureDomesticWeb('pinduoduo', '电脑支架', auth, browser)).code, 'CAPTCHA_BLOCKED');
  blocked = false;
  loginRequired = true;
  assert.equal((await captureDomesticWeb('pinduoduo', '电脑支架', auth, browser)).code, 'AUTH_EXPIRED');
  // 拆分后：验证拦截是采集态，不写登录态；只有真过期才 mark 登录态。
  assert.deepEqual(marks, ['expired']);
});
