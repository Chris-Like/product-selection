import assert from 'node:assert/strict';
import test from 'node:test';
import { createTaobaoAlliance } from '../../app/server/taobao-alliance.ts';

const env = {
  AUTO_PICK_TBK_APP_KEY: 'key',
  AUTO_PICK_TBK_APP_SECRET: 'secret',
  AUTO_PICK_TBK_SESSION: 'session',
  AUTO_PICK_TBK_ADZONE_ID: '123456',
};

const payload = {
  tbk_sc_material_optional_upgrade_response: {
    result_list: {
      map_data: [{
        item_id: '123456',
        item_basic_info: { title: '桌面收纳盒' },
        price_promotion_info: { final_promotion_price: '19.9' },
        publish_info: { click_url: '//item.taobao.com/item.htm?id=123456' },
      }],
    },
  },
};

test('淘宝联盟账本记录真实耗时：成功与失败都带 ms', async () => {
  const observed = [];
  const api = createTaobaoAlliance(env, async () => {
    await new Promise((resolve) => setTimeout(resolve, 3));
    return new Response(JSON.stringify(payload));
  }, (entry) => observed.push(entry));
  const rows = await api.search('收纳盒');
  assert.equal(rows.length, 1);
  assert.equal(observed.length, 1);
  assert.equal(observed[0].provider, 'taobao_alliance');
  assert.equal(typeof observed[0].ms, 'number');
  assert.ok(observed[0].ms >= 3);

  const failing = createTaobaoAlliance(env,
    async () => new Response('{}', { status: 500 }),
    (entry) => observed.push(entry));
  await assert.rejects(() => failing.search('收纳盒'), /未完成/);
  assert.equal(observed.length, 2);
  assert.equal(typeof observed[1].ms, 'number');
  assert.ok(observed[1].ms >= 0);
});

test('未配置或无 observe 钩子时不记账，行为不变', async () => {
  const observed = [];
  const empty = createTaobaoAlliance({}, async () => {
    throw new Error('不应发起请求');
  }, (entry) => observed.push(entry));
  assert.equal(empty.configured, false);
  await assert.rejects(() => empty.search('收纳盒'), /尚未配置/);
  assert.equal(observed.length, 0);

  const noHook = createTaobaoAlliance(env, async () => new Response(JSON.stringify(payload)));
  assert.equal((await noHook.search('收纳盒')).length, 1);
});
