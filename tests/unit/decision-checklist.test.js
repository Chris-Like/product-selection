import assert from 'node:assert/strict';
import test from 'node:test';
import { createDecisionChecklist } from '../../app/core/service/decision-checklist.js';
import { createAnalysisService } from '../../app/core/service/analysis.service.js';
import { ok } from '../../app/core/shared/result.js';

const memory = (initial) => {
  const store = new Map(initial);
  return { get: async (key) => ok(store.get(key)), set: async (key, value) => { store.set(key, value); return ok(value); } };
};

test('淘宝关联报告是找货参考，同站报告仍只提供线索，费用缺失保持空值', async () => {
  const service = createDecisionChecklist(memory([
    ['provider-research:tb', { id: 'tb', platform: 'taobao', market: 'CN', tool: '淘宝', window: '本轮' }],
    ['provider-research:tk', { id: 'tk', platform: 'tiktok_shop', market: 'US', tool: 'FastMoss', window: '近 7 天' }],
  ]));
  const draft = { title: '薄桌板理线夹', platform: 'tiktok_shop', market: 'US', fields: { quote: '10 CNY/件' } };
  const saved = (await service.save({ ...draft, reportId: 'tb', expectedVersion: 0 })).data;
  assert.equal(saved.report.scope, 'reference');
  assert.equal(saved.demand, 'pending');
  assert.equal(saved.fields.platform_fee, '');
  assert.equal((await service.save({ ...draft, id: saved.id, reportId: 'tk', expectedVersion: 0 })).code, 'STALE_WRITE');
  const updated = (await service.save({ ...draft, id: saved.id, reportId: 'tk', expectedVersion: 1 })).data;
  assert.equal(updated.demand, 'target_market_signal');
  assert.equal(Boolean(updated.report.sales_signal), false);
  assert.equal(updated.decision, null);
  assert.equal(updated.profit, undefined);
});

test('反例只接受本轮条件和样本引用，证据不足不要求虚构引用', async () => {
  const analysis = memory([
    ['plan:batch-a', { plan_id: 'plan-a', falsifier: { id: 'f-a', text: '已有大量低价同规格' } }],
    ['plan:batch-b', { plan_id: 'plan-b' }],
  ]);
  const service = createAnalysisService({ analysis, snapshots: { findByBatch: async () =>
    ok([{ snapshot_id: 'sample-a', title: '样本', record_status: 'stored' }]) } });
  const input = { batchId: 'batch-a', expectedVersion: 0, falsifierId: 'f-a', status: 'supported', explanation: '已有同规格样本' };
  assert.equal((await service.saveCounterexample({ ...input, observationIds: ['another-round'] })).ok, false);
  assert.equal((await service.saveCounterexample({ ...input, falsifierId: 'another-condition', observationIds: ['sample-a'] })).ok, false);
  assert.equal((await service.saveCounterexample({ ...input, observationIds: ['sample-a'] })).ok, true);
  assert.equal((await service.saveCounterexample({ ...input, status: 'insufficient' })).code, 'STALE_WRITE');
  assert.equal((await service.saveCounterexample({ ...input, expectedVersion: 1, status: 'insufficient' })).ok, true);
  assert.equal((await service.saveCounterexample({ batchId: 'batch-b', expectedVersion: 0, falsifierId: null, status: 'no_falsifier' })).ok, true);
});
