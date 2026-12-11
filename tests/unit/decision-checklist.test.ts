import assert from 'node:assert/strict';
import test from 'node:test';
import { createDecisionChecklist } from '../../app/core/service/decision-checklist.ts';
import { createAnalysisService } from '../../app/core/service/analysis.service.ts';
import { ok } from '../../app/core/shared/result.ts';
import { createProviderResearch, providerReportInput } from '../../app/core/service/provider-research.ts';
import { directionSignal } from '../../app/core/service/decision-layer.ts';

const memory = (initial) => {
  const store = new Map(initial);
  return { get: async (key) => ok(store.get(key)), set: async (key, value) => { store.set(key, value); return ok(value); },
    list: async (prefix) => ok([...store].filter(([key]) => key.startsWith(prefix)).map(([, value]) => ({ value }))) };
};

test('目标站补证仅试算，任务状态、撤回及换市场保留版本与人工决定', async () => {
  const service = createDecisionChecklist(memory([]), { findByBatch: async () => ok([]) }, { find: async () => ok(null) });
  const fields = { title: '理线夹', platform: 'tiktok_shop', market: 'US', decision: 'pause' };
  const initial = (await service.save({ ...fields, expectedVersion: 0 })).data;
  const update = (record, payload) => service.updateDecisionLayer({ id: record.id, expectedVersion: record.version, ...payload });
  const observedAt = new Date().toISOString().slice(0, 10);
  const priorMonth = new Date(`${observedAt.slice(0, 7)}-01T00:00:00Z`);
  priorMonth.setUTCMonth(priorMonth.getUTCMonth() - 1);
  const previewDemand = (snapshot) => snapshot.preview_gates.find(({ id }) => id === 'demand');
  const payload = { operation: 'add', commandId: 'demand-evidence-1', evidence: {
    kind: 'monthly_search_volume', sourceRef: '授权报表 / 对照页', observedAt, month: priorMonth.toISOString().slice(0, 7),
    keyword: 'cable clip', tool: '工具', basis: '精确匹配', value: 0, authorized: true,
  } };
  const added = (await update(initial, payload)).data;
  const first = added.decision_layer.snapshots[0];
  assert.equal(first.signal, 'hold');
  assert.equal(previewDemand(first).verdict, 'fail');
  assert.equal(first.gates.find(({ id }) => id === 'demand').verdict, 'pending');
  assert.equal(added.decision, 'pause');
  assert.equal((await update(initial, payload)).data.version, added.version);
  assert.equal((await update(initial, { operation: 'evaluate' })).ok, false);
  assert.deepEqual(added.decision_tasks.map(([id]) => id), ['margin', 'monopoly', 'return']);
  assert.match(first.gates.find(({ id }) => id === 'demand').gap, /设置中确认启用/);
  assert.equal((await update(added, { operation: 'task', gateId: 'return', state: 'done' })).ok, false);
  const adopted = (await update(added, { operation: 'task', gateId: 'return', state: 'adopted' })).data;
  const done = (await update(adopted, { operation: 'task', gateId: 'return', state: 'done' })).data;
  assert.equal(done.decision_layer.tasks.return.effect, 'unreviewed');
  assert.equal((await update(initial, payload)).data.version, done.version);
  assert.equal((await update(initial, { ...payload, evidence: { ...payload.evidence, value: 1500 } })).ok, false);
  const removed = (await update(done, { operation: 'withdraw', evidenceId: added.decision_layer.evidence[0].id })).data;
  assert.equal(previewDemand(removed.decision_layer.snapshots[0]).value, 0);
  assert.equal(previewDemand(removed.decision_layer.snapshots.at(-1)).verdict, 'pending');
  const changed = (await service.save({ ...fields, id: initial.id, expectedVersion: removed.version, market: 'GB' })).data;
  assert.equal(changed.decision_layer.scope_revision, 2);
  assert.equal(changed.decision_layer.task_history[0].tasks.return.execution, 'done');
  assert.deepEqual(changed.decision_layer.snapshots.at(-1).evidence_ids, []);
});

test('首次保存决定即留痕：重复保存不新增，改判定或依据才追加，无决定不建层', async () => {
  const analysis = memory([]);
  const service = createDecisionChecklist(analysis, { findByBatch: async () => ok([]) }, { find: async () => ok(null) });
  const base = { title: '薄桌板免打孔理线夹', platform: 'tiktok_shop', market: 'US' };

  // 无决定值：只存方向与字段，不建 decision_layer，时间线为空。
  const directionOnly = (await service.save({ ...base, expectedVersion: 0 })).data;
  assert.equal(directionOnly.decision, null);
  assert.equal(directionOnly.decision_layer, undefined);

  // 首次保存决定：即便没有既有层，也要建层并落第一条事件。
  const first = (await service.save({ ...base, id: directionOnly.id, expectedVersion: 1,
    decision: 'investigate', fields: { decision_reason: '先核对同规格报价' } })).data;
  assert.equal(first.decision_layer?.decisions?.length, 1);
  assert.equal(first.decision_layer.decisions[0].value, 'investigate');
  assert.equal(first.decision_layer.decisions[0].reason, '先核对同规格报价');
  assert.equal(first.decision_layer.scope_revision, 1);

  // 重复保存同一决定与依据：版本递增，但事件仍 1 条。
  const repeat = (await service.save({ ...base, id: first.id, expectedVersion: first.version,
    decision: 'investigate', fields: { decision_reason: '先核对同规格报价' } })).data;
  assert.equal(repeat.decision_layer.decisions.length, 1);

  // 改判定：追加第二条，不覆盖。
  const changedDecision = (await service.save({ ...base, id: repeat.id, expectedVersion: repeat.version,
    decision: 'pause', fields: { decision_reason: '先核对同规格报价' } })).data;
  assert.equal(changedDecision.decision_layer.decisions.length, 2);
  assert.equal(changedDecision.decision_layer.decisions[1].value, 'pause');
  assert.equal(changedDecision.decision_layer.decisions[0].value, 'investigate');

  // 只改依据（理由）：也追加一条。
  const changedReason = (await service.save({ ...base, id: changedDecision.id, expectedVersion: changedDecision.version,
    decision: 'pause', fields: { decision_reason: '报价高于目标价，暂缓' } })).data;
  assert.equal(changedReason.decision_layer.decisions.length, 3);
  assert.equal(changedReason.decision_layer.decisions[2].reason, '报价高于目标价，暂缓');

  // 从存储重载仍保留完整事件链（追加式持久化）。
  const reloaded = (await service.list()).data.find((row) => row.id === first.id);
  assert.equal(reloaded.decision_layer.decisions.length, 3);
});

test('历史清单已有 decision 但无 decision_layer，再保存时补登首条留痕', async () => {
  const analysis = memory([]);
  const service = createDecisionChecklist(analysis, { findByBatch: async () => ok([]) }, { find: async () => ok(null) });
  // 模拟改动前落下的清单：有 decision，但没有 decision_layer。
  const legacyId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await analysis.set(`decision-checklist:${legacyId}`, {
    id: legacyId, version: 1, title: '旧清单', platform: '', market: '', decision: 'abandon',
    fields: { decision_reason: '旧理由' }, updated_at: new Date().toISOString(),
  });
  const relisted = (await service.save({ id: legacyId, title: '旧清单', platform: '', expectedVersion: 1,
    decision: 'abandon', fields: { decision_reason: '旧理由' } })).data;
  assert.equal(relisted.decision_layer?.decisions?.length, 1);
  assert.equal(relisted.decision_layer.decisions[0].value, 'abandon');
});

test('正式方向信号按触线、关键缺口、证据层级依次裁决', () => {
  const gates = [{ id: 'margin', verdict: 'pending' }, { id: 'demand', verdict: 'pass' }];
  assert.equal(directionSignal(gates, 'L2'), 'hold');
  assert.equal(directionSignal([...gates, { id: 'return', verdict: 'fail' }], 'L2'), 'drop');
  gates[0].verdict = 'pass';
  assert.equal(directionSignal(gates, 'L2'), 'proceed_to_verify');
  assert.equal(directionSignal(gates, 'L1'), 'undecided');
});

test('候选按需保存，来源取自真实观察，观察删除后可继续编辑人工核对项', async () => {
  const row = { snapshot_id: 'a', title: '固定式支架', price: 25, record_status: 'stored' };
  const service = createDecisionChecklist(memory([]),
    { findByBatch: async (batch) => ok(batch === 'b' ? [row] : []) },
    { find: async () => ok(null) });
  const input = { title: '支架对照', platform: '', expectedVersion: 0 };
  const candidate = { batchId: 'b', snapshotId: 'a', observation: { title: '伪造标题' }, fields: { supplier_quote: '10 CNY / 件' } };
  assert.equal((await service.save({ ...input, candidates: [{ ...candidate, batchId: 'foreign' }] })).ok, false);
  assert.equal((await service.save({ ...input, candidates: [candidate, candidate] })).ok, false);
  const saved = (await service.save({ ...input, candidates: [candidate] })).data;
  assert.equal(saved.candidates[0].observation.title, row.title);
  const draft = (await service.suggestAudit({ candidates: [candidate] }, async () => { throw new Error('offline'); })).data[0].plan;
  assert.equal(draft.source, 'local');
  assert.match(draft.sample, /晃动/);
  assert.equal((await service.list()).data[0].candidates[0].auditPlan.stop, draft.stop);
  row.record_status = 'undone';
  const [loaded] = (await service.list()).data;
  assert.equal(loaded.candidates[0].observation, null);
  assert.equal(loaded.candidates[0].fields.supplier_quote, '10 CNY / 件');
  const removed = (await service.save({ ...input, id: saved.id, expectedVersion: 1, candidates: [] })).data;
  assert.deepEqual(removed.candidates, []);
});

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

test('商品图随报告保存，加入清单后从来源回读', async () => {
  const analysis = memory([]);
  const reports = createProviderResearch(analysis);
  const service = createDecisionChecklist(analysis, { findByBatch: async () => ok([]) }, { find: async () => ok(null) });
  for (const [provider, platform] of [['linkfox', '1688'], ['linkfox', 'amazon'], ['linkfox', 'ozon'],
    ['fastmoss', 'tiktok_shop'], ['retail_web', 'douyin']]) {
    const image = 'https://cdn.example.com/product.jpg';
    const report = await reports.save(providerReportInput({
      provider, platform, market: 'CN', query: '支架', tool: '测试来源', window: '2026-12-10',
      items: [{ title: '支架', url: 'https://example.com/product/1', image_url: image }],
    }));
    assert.equal(report.ok, true);
    assert.equal(report.data.items[0].image_url, image);
    const saved = await service.save({ title: '支架', platform: '', expectedVersion: 0,
      candidates: [{ batchId: `provider-report:${report.data.id}`, snapshotId: 'item:1' }] });
    assert.equal(saved.ok, true);
    assert.equal(saved.data.candidates[0].observation.image_url, image);
  }
});

test('从助手进入的核对清单保存轮次关联，编辑时保留', async () => {
  const sessionId = 'session:fixture';
  const analysis = memory([[`session:${sessionId}`, { session_id: sessionId }]]);
  const service = createDecisionChecklist(analysis, { findByBatch: async () => ok([]) }, { find: async () => ok(null) });
  const saved = await service.save({ title: '支架', platform: '', expectedVersion: 0, assistantSessionId: sessionId });
  assert.equal(saved.data.assistant_session_id, sessionId);
  const updated = await service.save({ id: saved.data.id, title: '修订支架', platform: '', expectedVersion: 1 });
  assert.equal(updated.data.assistant_session_id, sessionId);
});

test('删除清单校验版本，删除后隐藏且拒绝继续编辑', async () => {
  const service = createDecisionChecklist(memory([]), { findByBatch: async () => ok([]) }, { find: async () => ok(null) });
  const { data: saved } = await service.save({ title: '已保存商品', platform: '', expectedVersion: 0 });
  assert.equal((await service.remove({ id: saved.id, expectedVersion: 0 })).ok, false);
  assert.equal((await service.remove({ id: saved.id, expectedVersion: 1 })).ok, true);
  assert.equal((await service.list()).data.length, 0);
  assert.equal((await service.save({ id: saved.id, title: '已删除商品', platform: '', expectedVersion: 2 })).ok, false);
});
