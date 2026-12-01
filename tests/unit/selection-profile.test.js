import assert from 'node:assert/strict';
import test from 'node:test';
import { createSelectionProfiles, selectionContext, conflictsWithSelection } from '../../app/core/service/selection-profile.js';
import { createAnalysisService } from '../../app/core/service/analysis.service.js';
import { ok } from '../../app/core/shared/result.js';

function fixture() {
  let values = { analysis_mode: 'agent_assisted' };
  const records = new Map();
  const settings = { get: async () => ok(values), patch: async (patch) => { values = { ...values, ...patch }; return ok(values); } };
  const analysis = { get: async (key) => ok(records.get(key)), set: async (key, value) => { records.set(key, value); return ok(value); } };
  const service = createAnalysisService({ settings, analysis,
    rules: { get: async () => ok({ entry_urls: ['https://s.taobao.com/search?q=example'] }) },
    snapshots: { findByBatch: async () => ok([
      { snapshot_id: 'electric', record_status: 'stored', title: '迷你电动打磨机' },
      { snapshot_id: 'manual', record_status: 'stored', title: '手动打磨器' },
    ]) },
  });
  return { profiles: createSelectionProfiles(settings), service };
}

test('调研生成待确认项，确认默认启用，个人中心拒绝陈旧更新', async () => {
  const { profiles } = fixture();
  assert.equal((await profiles.read()).data.version, 0);
  const pending = (await profiles.update({ action: 'survey', answer: 'samples', expectedVersion: 0 })).data;
  assert.equal(pending.surveyed, true);
  assert.deepEqual(selectionContext(pending).preferences, []);
  const [suggestion] = pending.preferences;
  assert.match(suggestion.evidence, /使用调研/);
  const confirmed = (await profiles.update({ ...suggestion, enabled: undefined, action: 'edit', expectedVersion: 1 })).data;
  assert.equal(confirmed.preferences[0].enabled, true);
  assert.equal((await profiles.update({ action: 'instruction', text: '新策略', expectedVersion: 1 })).code, 'STALE_WRITE');
  const disabled = (await profiles.update({ ...confirmed.preferences[0], action: 'edit', enabled: false, expectedVersion: 2 })).data;
  assert.deepEqual(selectionContext(disabled).preferences, []);
  assert.equal(disabled.preferences[0].id, suggestion.id);
});

test('跨组调研可多选，补充调研不会重复加入已选偏好', async () => {
  const { profiles } = fixture();
  const first = (await profiles.update({ action: 'survey', answers: ['no_electric', 'replacement', 'replacement'], expectedVersion: 0 })).data;
  assert.deepEqual(first.preferences.map(({ kind, status }) => [kind, status]), [['exclude', 'pending'], ['prioritize', 'pending']]);
  const next = (await profiles.update({ action: 'survey', answers: ['no_electric', 'small_stock'], expectedVersion: 1 })).data;
  assert.equal(next.preferences.length, 3);
  assert.equal(next.preferences[0].id, first.preferences[0].id);
  assert.equal((await profiles.update({ action: 'survey', answers: ['unknown', 'replacement'], expectedVersion: 2 })).ok, false);
});

test('本轮覆盖不写回，确认后保留快照，排除条件只标记原始观察', async () => {
  const { profiles, service } = fixture();
  const profile = (await profiles.update({ action: 'add', kind: 'exclude', text: '排除带电产品', expectedVersion: 0 })).data;
  const active = (await profiles.update({ action: 'instruction', text: '优先耗材', expectedVersion: 1 })).data;
  const id = profile.preferences[0].id;
  assert.deepEqual(selectionContext(active, { skipIds: [id], instructionText: '只看本轮配件' }).preferences, []);
  const explicit = selectionContext(active, {}, '本轮只看带电产品');
  assert.deepEqual(explicit.skipped_ids, [id]);
  assert.match(explicit.conflict_note, /本轮明确要求/);
  assert.equal(selectionContext(active).preferences.length, 1);
  assert.ok(!conflictsWithSelection('电池收纳盒', selectionContext(active)));
  assert.ok(conflictsWithSelection('电动打磨机', selectionContext(active)));
  const started = (await service.startAgentResearch({ taskType: 'opportunity_discovery' })).data.session;
  const draft = (await service.applyAgentGuidance({ sessionId: started.session_id, expectedVersion: started.version,
    guidance: { type: 'plan_draft', queries: ['手动打磨器', '电动打磨机'] } })).data;
  assert.deepEqual(draft.draft.queries, ['手动打磨器']);
  await profiles.update({ action: 'remove', id, expectedVersion: 2 });
  const confirmed = (await service.confirmPlan({ sessionId: started.session_id, expectedVersion: draft.session.version })).data.plan;
  assert.equal(confirmed.selection_context.preferences[0].id, id);
  assert.equal(confirmed.selection_context.instruction, '优先耗材');
  const facts = (await service.facts(confirmed.batch_id, { plan: confirmed })).data;
  assert.equal(facts.raw_observation_count, 2);
  assert.deepEqual(facts.selection_exclusions.map((row) => row.id), ['electric']);
});
