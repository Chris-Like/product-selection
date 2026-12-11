import assert from 'node:assert/strict';
import test from 'node:test';
import { createUsageLedger, classifyOutcome } from '../../app/core/service/usage-ledger.ts';

function makeLedger() {
  const store = { value: null };
  const ledger = createUsageLedger({
    get: async () => store.value,
    set: async (v) => { store.value = v; return v; },
  });
  return { ledger, store };
}

test('结果分类只看入参，不产生副作用', () => {
  assert.equal(classifyOutcome({ ok: true, data: { items: [1] } }, 200), 'ok');
  assert.equal(classifyOutcome({ ok: true, data: null }, 200), 'empty');
  assert.equal(classifyOutcome(null, 402), 'quota');
  assert.equal(classifyOutcome(null, 429), 'quota');
  assert.equal(classifyOutcome(null, 401), 'denied');
  assert.equal(classifyOutcome({ ok: false, code: 'LINKFOX_QUOTA_LIMIT', message: '算力不足' }), 'quota');
  assert.equal(classifyOutcome({ ok: false, code: 'LINKFOX_ACCESS_DENIED', message: '拒绝访问' }), 'denied');
  assert.equal(classifyOutcome({ ok: false, message: '连接失败或超时' }), 'error');
});

test('账本只存元数据，不落 API Key、查询词或返回内容', async () => {
  const { ledger, store } = makeLedger();
  await ledger.observe({ provider: 'linkfox', operation: 'search1688', httpStatus: 200,
    result: { ok: true, data: { items: [{ title: '增高架' }] } }, secret: 'sk-123', query: '电脑增高架' });
  const [entry] = store.value;
  assert.deepEqual(Object.keys(entry).sort(), ['at', 'duration_ms', 'http_status', 'operation', 'outcome', 'provider'].sort());
  assert.equal(entry.outcome, 'ok');
  assert.equal(entry.http_status, 200);
  assert.ok(!JSON.stringify(store.value).includes('sk-123'));
  assert.ok(!JSON.stringify(store.value).includes('电脑增高架'));
});

test('连续配额信号只生成提示与冷却时间，绝不阻断或切源', async () => {
  const { ledger } = makeLedger();
  for (let i = 0; i < 3; i += 1) {
    await ledger.observe({ provider: 'fastmoss', operation: 'search', httpStatus: 429,
      result: { ok: false, message: '配额不足或查询过于频繁' } });
  }
  const data = (await ledger.summary()).data;
  const fm = data.providers.fastmoss;
  assert.equal(fm.quota, 3);
  assert.equal(fm.streak_quota, 3);
  assert.ok(fm.cooldown_until);
  assert.match(fm.notice, /不会自动重试，也不会切换数据源/);
  assert.equal(data.providers.linkfox.notice, null);
  assert.equal(data.thresholds.note, '示例值，待确认');
});

test('成功调用会打断连续配额计数；账本保留最近 200 条', async () => {
  const { ledger, store } = makeLedger();
  for (let i = 0; i < 2; i += 1) await ledger.observe({ provider: 'linkfox', httpStatus: 429, result: { ok: false } });
  await ledger.observe({ provider: 'linkfox', httpStatus: 200, result: { ok: true, data: {} } });
  assert.equal((await ledger.summary()).data.providers.linkfox.streak_quota, 0);
  for (let i = 0; i < 205; i += 1) await ledger.observe({ provider: 'taobao_alliance', httpStatus: 200, result: { ok: true, data: [] } });
  assert.equal(store.value.length, 200);
});

test('记账失败被吞掉，不影响主流程', async () => {
  const ledger = createUsageLedger({ get: async () => { throw new Error('disk error'); }, set: async () => { throw new Error('disk error'); } });
  const entry = await ledger.observe({ provider: 'linkfox', httpStatus: 200, result: { ok: true, data: {} } });
  assert.equal(entry, null);
  const summary = await ledger.summary();
  assert.equal(summary.ok, true);
});

test('并发记账不丢：3 个并发 429 全部落账，连续配额提示可触发', async () => {
  const store = { value: null };
  const ledger = createUsageLedger({
    get: async () => { await new Promise((r) => setTimeout(r, 5)); return store.value; },
    set: async (v) => { await new Promise((r) => setTimeout(r, 5)); store.value = v; return v; },
  });
  const results = await Promise.all([0, 1, 2].map(() => ledger.observe({
    provider: 'fastmoss', httpStatus: 429, result: { ok: false, message: '配额不足' },
  })));
  assert.equal(results.length, 3);
  assert.equal(store.value.length, 3);
  const fm = (await ledger.summary()).data.providers.fastmoss;
  assert.equal(fm.quota, 3);
  assert.equal(fm.streak_quota, 3);
  assert.match(fm.notice, /配额或频率不足/);
});

test('空结果分类统一处理 null、空数组与空 items', () => {
  assert.equal(classifyOutcome({ ok: true, data: null }, 200), 'empty');
  assert.equal(classifyOutcome({ ok: true, data: undefined }, 200), 'empty');
  assert.equal(classifyOutcome({ ok: true, data: [] }, 200), 'empty');
  assert.equal(classifyOutcome({ ok: true, data: { items: [] } }, 200), 'empty');
  assert.equal(classifyOutcome({ ok: true, data: { items: null } }, 200), 'empty');
  assert.equal(classifyOutcome({ ok: true, data: [{ id: 1 }] }, 200), 'ok');
  assert.equal(classifyOutcome({ ok: true, data: { items: [{ id: 1 }] } }, 200), 'ok');
  assert.equal(classifyOutcome({ ok: true, data: {} }, 200), 'ok');
});

test('冷却提示过期后消失，冷却时间归零', async () => {
  const store = { value: null };
  const ledger = createUsageLedger({ get: async () => store.value, set: async (v) => { store.value = v; } });
  const rows = (at) => [0, 1, 2].map(() => ({ at, provider: 'linkfox', operation: 'search',
    outcome: 'quota', http_status: 429, duration_ms: null }));
  store.value = rows(new Date(Date.now() - 120_000).toISOString());
  let lf = (await ledger.summary()).data.providers.linkfox;
  assert.equal(lf.streak_quota, 3);
  assert.equal(lf.notice, null);
  assert.equal(lf.cooldown_until, null);
  store.value = rows(new Date(Date.now() - 1_000).toISOString());
  lf = (await ledger.summary()).data.providers.linkfox;
  assert.match(lf.notice, /配额或频率不足/);
  assert.ok(lf.cooldown_until);
});

test('历史数组含 null 或非法元素时摘要不抛异常', async () => {
  const store = { value: [null, undefined, 'bad', 42,
    { provider: 'linkfox', outcome: 'quota', at: new Date().toISOString() }] };
  const ledger = createUsageLedger({ get: async () => store.value, set: async (v) => { store.value = v; } });
  const result = await ledger.summary();
  assert.equal(result.ok, true);
  assert.equal(result.data.providers.linkfox.total, 1);
  assert.equal(result.data.recent.length, 1);
});

test('耗时写入账本，保留非负整数', async () => {
  const { ledger, store } = makeLedger();
  await ledger.observe({ provider: 'linkfox', httpStatus: 429, ms: 12.7, result: { ok: false, message: '配额不足' } });
  assert.equal(store.value[0].duration_ms, 13);
  await ledger.observe({ provider: 'linkfox', httpStatus: 200, ms: -5, result: { ok: true, data: {} } });
  assert.equal(store.value[1].duration_ms, 0);
});
