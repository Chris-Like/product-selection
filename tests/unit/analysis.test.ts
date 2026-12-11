import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalysisService, guidedRecommendationView, localAssistantGuidance, needsLocalDraftRepair } from '../../app/core/service/analysis.service.ts';
import { deriveControlQuery } from '../../app/core/shared/supply-facts.ts';
import { validateRawFields } from '../../app/core/domain/snapshot/validator.ts';

test('对照词从规则候选中匹配品类后缀', () => {
  assert.equal(deriveControlQuery('薄桌板免打孔理线夹', ['理线夹']), '理线夹');
});

test('未命中规则候选时不派生对照词', () => {
  assert.equal(deriveControlQuery('儿童防晒衣', ['理线夹']), null);
});

test('未配置候选时没有内置对照词', () => {
  assert.equal(deriveControlQuery('薄桌板免打孔理线夹'), null);
});

test('多个品类后缀匹配时优先最长候选', () => {
  assert.equal(deriveControlQuery('电脑笔记本支架', ['笔记本', '支架', '笔记本支架']), '笔记本支架');
  assert.equal(deriveControlQuery('笔记本支架', ['支架', '笔记本支架']), null);
});

test('建议模型去重并拒绝无内容的条目，旧草案优先保留用户手填的具体搜索词', () => {
  const bad = { name: ' ', reason: '用途', check: '规格' };
  const valid = { name: '防滑桌垫 ', reason: '用于办公桌', check: '核对尺寸' };
  const draft = { requirements: '需要一点办公用品', recommendations: [bad, valid, valid] };
  const view = guidedRecommendationView(draft);
  assert.equal(view.recommendation_status, 'ready');
  assert.deepEqual(view.recommendations.map((row) => row.name), ['防滑桌垫']);
  const legacy = guidedRecommendationView({ requirements: '想找好物', recommendations: [bad],
    queries: ['无线鼠标'], local_queries_edited: true });
  assert.equal(legacy.recommendation_status, 'ready');
  assert.equal(legacy.recommendations[0].name, '无线鼠标');
  const unknown = guidedRecommendationView({ requirements: '想找好物', recommendations: [bad], queries: ['好物'] });
  assert.equal(unknown.recommendation_status, 'needs_detail');
  assert.deepEqual(unknown.recommendations, []);
  const changed = guidedRecommendationView({ requirements: '想找好物', queries: ['无线鼠标'], requirements_changed: true });
  assert.equal(changed.recommendation_status, 'needs_detail');
});

test('桌面办公品和解压神器同时给出具体方向，旧的空建议能自修复', async () => {
  const requirements = '我想选 比较有用的 桌面办公品，解压神器';
  const plan = localAssistantGuidance(requirements);
  assert.equal(plan.recommendations.length, 6);
  assert.ok(plan.queries.includes('可重复使用桌面理线夹'));
  assert.ok(plan.queries.includes('静音按压解压硅胶块'));
  const service = make();
  await service.setMode('agent_assisted');
  const started = await service.startAgentResearch({ taskType: 'direction_validation' });
  const sessionId = started.data.session.session_id;
  const staged = await service.applyAgentGuidance({ sessionId, expectedVersion: 1, localFallback: true,
    platformSelection: [{ platform: 'taobao', market: 'CN' }],
    guidance: { type: 'guided_plan', requirements, queries: ['比较有用的 桌面办公品'], recommendations: [] } });
  assert.equal(needsLocalDraftRepair(staged.data.draft), true);
  const result = await service.updateGuidedPlan({ sessionId, expectedVersion: 2, action: 'preview' });
  assert.deepEqual(result.data.draft.recommendations, plan.recommendations);
  assert.deepEqual(result.data.draft.guided_platforms, [{ platform: 'taobao', market: 'CN' }]);
});

test('本机选品草案保留明确预算和商品偏好', () => {
  const requirement = '我想买 20 元以内的文具，优先考虑笔记本和中性笔。';
  const guidance = localAssistantGuidance(requirement);
  assert.deepEqual(guidance.queries, ['笔记本', '中性笔', '文具']);
  assert.equal(guidance.max_price, 20);
  assert.equal(guidance.requirements, requirement);
  assert.equal(localAssistantGuidance('A5 笔记本').max_price, null);
});

test('汽车用品的实用与低退货需求生成可核对方向，纠正预算单位错字', () => {
  const requirements = '汽车用品，退货少，实用，50远以内 。';
  const draft = localAssistantGuidance(requirements);
  assert.equal(draft.max_price, 50);
  assert.equal(draft.recommendations.length, 3);
  assert.ok(draft.queries.every((query) => query !== '汽车用品'));
  assert.match(draft.summary, /低退货是待验证目标/);
  assert.match(draft.signal_watch, /未获取实际退货率/);
  const old = { requirements, local_fallback: true, queries: ['汽车用品'], recommendations: [] };
  assert.equal(needsLocalDraftRepair(old), true);
  assert.equal(needsLocalDraftRepair({ ...old, local_queries_edited: true }), false);
});

test('电脑增高支架的本机草案给出具体商品方向和核对项', async () => {
  const requirements = '桌面办公用品 电脑增高支架 质量好 退货少';
  const guidance = localAssistantGuidance(requirements);
  assert.deepEqual(guidance.queries, ['固定式笔记本电脑增高支架', '折叠式笔记本电脑增高支架', '桌面显示器增高架']);
  assert.deepEqual(guidance.recommendations.map(({ name }) => name), guidance.queries);
  assert.match(guidance.recommendations[0].check, /承重/);
  assert.match(guidance.signal_watch, /未获取实际退货率/);
  assert.deepEqual(localAssistantGuidance('显示器增高架，质量好').queries, ['桌面显示器增高架']);

  const service = make();
  await service.setMode('agent_assisted');
  const started = await service.startAgentResearch({ taskType: 'direction_validation' });
  const sessionId = started.data.session.session_id;
  const staged = await service.applyAgentGuidance({ sessionId, expectedVersion: 1, localFallback: true,
    guidance: { type: 'guided_plan', requirements, queries: ['电脑增高支架'], recommendations: [] } });
  assert.equal(needsLocalDraftRepair(staged.data.draft), true);
  const preview = await service.updateGuidedPlan({ sessionId, expectedVersion: 2, action: 'preview' });
  assert.deepEqual(preview.data.draft.recommendations, guidance.recommendations);
  assert.deepEqual(preview.data.draft.queries, guidance.queries);
});

test('识别 30 快钱的原始输入，旧草案可自动识别并修复', () => {
  const requirements = '我选品30快钱以内的文具，要求质量好 学生比较实用且愿意买的 不得不买的文具';
  const guidance = localAssistantGuidance(requirements);
  assert.equal(guidance.requirements, requirements);
  assert.equal(guidance.max_price, 30);
  assert.equal(guidance.recommendations.length, 25);
  assert.deepEqual(guidance.queries.slice(0, 3), ['A5 横线笔记本', '0.5mm 中性笔套装', '学生透明文件袋']);
  assert.equal(needsLocalDraftRepair({ local_fallback: true, queries: ['30快钱以内的文具'] }), true);
});

test('旧本机需求卡可重新整理 30 块钱以内的学生文具', async () => {
  const requirements = '我选品30块钱以内我选品30块钱以内的文具，要求质量好 学生比较实用且愿意买的 不得不买的文具 的文具，要求质量好 学生比较实用且愿意买的 不得不买的文具';
  const guidance = localAssistantGuidance(requirements);
  assert.equal(guidance.max_price, 30);
  assert.equal(guidance.queries.length, 25);
  assert.deepEqual(guidance.queries.slice(0, 3), ['A5 横线笔记本', '0.5mm 中性笔套装', '学生透明文件袋']);
  assert.deepEqual(guidance.recommendations.map(({ name }) => name), guidance.queries);
  assert.match(guidance.recommendations[0].check, /纸张克重/);
  assert.match(guidance.falsifier, /愿意购买需再验证/);
  assert.equal(localAssistantGuidance('我选品３０块钱内的文具，学生用').max_price, 30);

  const service = make();
  await service.setMode('agent_assisted');
  const started = await service.startAgentResearch({ taskType: 'direction_validation' });
  const sessionId = started.data.session.session_id;
  const staged = await service.applyAgentGuidance({ sessionId, expectedVersion: 1, localFallback: true,
    guidance: { type: 'guided_plan', requirements, queries: ['30块钱以内我选品30块钱以内的文具'] } });
  assert.equal(needsLocalDraftRepair(staged.data.draft), true);
  assert.equal(needsLocalDraftRepair({ ...staged.data.draft, local_queries_edited: true }), false);
  await service.updateGuidedPlan({ sessionId, expectedVersion: 2, action: 'preview' });
  const refreshed = await service.updateGuidedPlan({ sessionId, expectedVersion: 3, action: 'refresh_local' });
  assert.equal(refreshed.data.draft.max_price, 30);
  assert.deepEqual(refreshed.data.draft.queries, guidance.queries);
  assert.deepEqual(refreshed.data.draft.recommendations, guidance.recommendations);
  assert.match(refreshed.data.draft.requirements_summary, /^学生实用文具/);
  assert.equal(needsLocalDraftRepair(refreshed.data.draft), false);
  assert.equal(refreshed.data.session.state, 'plan_draft');
  const confirmed = await service.confirmPlan({ sessionId, expectedVersion: refreshed.data.session.version });
  assert.deepEqual(confirmed.data.plan.units.map(({ keyword }) => keyword), guidance.queries);
});

function make(rows = []) {
  const kv = new Map();
  const settings = { value: { analysis_mode: 'local_only' }, get: async () => ({ data: settings.value }), patch: async (p) => { settings.value = { ...settings.value, ...p }; } };
  const analysis = { get: async (k) => ({ ok: true, data: kv.get(k) || null }), set: async (k, v) => { kv.set(k, v); return { ok: true, data: v }; }, list: async (prefix = '') => ({ ok: true, data: [...kv.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })) }) };
  const snapshots = { listAll: async () => ({ data: rows }), findByBatch: async () => ({ data: rows }) };
  const rules = { get: async () => ({ ok: true, data: {
    entry_urls: ['https://s.taobao.com/search?q=%E8%BF%9E%E8%A1%A3%E8%A3%99'], control_query_candidates: ['理线夹'],
  } }) };
  return createAnalysisService({ analysis, settings, snapshots, rules });
}

test('按查询对照预算，缺价与旧观察不会被归入预算内或错误的检索方向', async () => {
  const s = make([
    { record_status: 'stored', query_id: 'q:1', item_id: 'same', price: 50 },
    { record_status: 'stored', query_id: 'q:2', item_id: 'same', price: 65 },
    { record_status: 'stored', query_id: 'q:2', item_id: 'other', price: null },
    { record_status: 'stored', price: 10, field_status: { price: '值异常' } },
    { record_status: 'undone', query_id: 'q:1', price: 1 },
  ]);
  const draft = await s.draftProfessionalPlan({ queries: ['桌面收纳', '床边收纳'], max_price: 50 });
  const { plan } = (await s.confirmProfessionalPlan({ expectedVersion: draft.data.version })).data;
  const { data } = await s.facts('example', { plan, queryResults: [{ query_id: 'q:1', status: 'done' }] });
  assert.deepEqual(data.budget, { max_price: 50, at_or_below: 1, above: 1, unavailable: 2 });
  assert.equal(data.queries[0].status, 'done');
  assert.equal(data.queries[1].budget.unavailable, 1);
  assert.equal(data.unattributed_observations, 1);
  assert.equal(data.conservative_unit_count, 2);
});

test('页面采到的零元不进入价格分箱和可用价格统计，零条评价仍可用', async () => {
  const rule = { field_selector_map: { 'PG-2': { price: '.price' } } };
  const missing = validateRawFields({ price: null }, rule, 'PG-2');
  const zero = validateRawFields({ price: '0' }, rule, 'PG-2');
  assert.equal(missing.fields.price, null);
  assert.equal(zero.fields.price, 0);
  const s = make([
    { ...zero.fields, field_status: zero.fieldStatus, record_status: 'stored', review_count: 0 },
    { price: '0.00', record_status: 'stored' },
    { price: 20, record_status: 'stored' },
  ]);
  const { data } = await s.facts('zero-price');
  assert.equal(data.raw_observation_count, 3);
  assert.deepEqual(data.price, { min: 20, max: 20, count: 1 });
  assert.deepEqual(data.price_bands.map(({ count }) => count), [1, 0, 0, 0, 0]);
  assert.equal(data.field_availability.find(({ field }) => field === 'price').count, 1);
  assert.equal(data.field_availability.find(({ field }) => field === 'review_count').count, 1);
});

test('需求卡先预览再确认，修改后的搜索词成为执行计划', async () => {
  const s = make();
  await s.setMode('agent_assisted');
  const { data: { session } } = await s.startAgentResearch({ taskType: 'opportunity_discovery' });
  const sessionId = session.session_id;
  const staged = await s.applyAgentGuidance({ sessionId, expectedVersion: 1,
    guidance: { type: 'guided_plan', requirements: '找宿舍能用的收纳用品', queries: ['床边收纳'], max_price: 50 } });
  assert.equal(staged.data.session.state, 'requirements_ready');
  assert.equal((await s.confirmPlan({ sessionId, expectedVersion: 2 })).ok, false);
  const preview = await s.updateGuidedPlan({ sessionId, expectedVersion: 2, action: 'preview' });
  assert.equal(preview.data.session.state, 'plan_draft');
  const edit = await s.updateGuidedPlan({ sessionId, expectedVersion: 3, action: 'edit', queries: ['床边挂篮，免打孔'] });
  assert.equal(edit.data.session.version, 4);
  assert.equal((await s.confirmPlan({ sessionId, expectedVersion: 3 })).ok, false);
  const confirmed = await s.confirmPlan({ sessionId, expectedVersion: 4 });
  assert.equal(confirmed.data.plan.max_price, 50);
  const entryUrl = confirmed.data.plan.units[0].entry_url;
  assert.equal(new URL(entryUrl).searchParams.get('q'), '床边挂篮，免打孔');
  assert.equal(entryUrl.includes('+'), false, '空格必须编码为 %20，避免淘宝把 + 再编码成字面加号');
  assert.equal(decodeURIComponent(entryUrl.split('q=')[1]), '床边挂篮，免打孔');
});

test('Codex 可在同一草案回写建议，保留预算、平台、目的和本轮偏好', async () => {
  const s = make();
  await s.setMode('agent_assisted');
  const { data: { session } } = await s.startAgentResearch({ taskType: 'opportunity_discovery' });
  const sessionId = session.session_id;
  const guidance = { type: 'guided_plan', requirements: '原始需求', queries: ['桌面理线'], max_price: 30 };
  await s.applyAgentGuidance({ sessionId, expectedVersion: 1, guidance, localFallback: true, purpose: 'sell',
    platformSelection: [{ platform: '1688', market: 'CN' }] });
  const before = (await s.updateGuidedPlan({ sessionId, expectedVersion: 2, action: 'preview' })).data;
  const replaced = await s.applyAgentGuidance({ sessionId, expectedVersion: before.session.version,
    guidance: { ...guidance, requirements: '改写的需求', max_price: 99, queries: ['桌下理线盒'],
      recommendations: [{ name: '桌下理线盒', reason: '适合整理电线', check: '观察桌下净空' }] } });
  assert.equal(replaced.ok, true);
  const { data: after } = await s.updateGuidedPlan({ sessionId, expectedVersion: replaced.data.session.version, action: 'preview' });
  assert.equal(after.session.session_id, sessionId);
  assert.deepEqual(after.session.selection_context, before.session.selection_context);
  assert.deepEqual(after.draft.guided_platforms, before.draft.guided_platforms);
  assert.equal(after.draft.requirements, '原始需求');
  assert.equal(after.draft.max_price, 30);
  assert.equal(after.draft.purpose, 'sell');
  assert.equal(after.draft.source, 'host_llm');
  assert.equal(after.draft.local_fallback, undefined);
  assert.equal(after.draft.recommendations[0].name, '桌下理线盒');
  assert.equal(after.plan, null);
});

test('找机会的对照词可清空，重新读取草案和确认时均不会补回', async () => {
  const s = make();
  await s.setMode('agent_assisted');
  const { data: { session } } = await s.startAgentResearch({ taskType: 'opportunity_discovery' });
  const sessionId = session.session_id;
  await s.applyAgentGuidance({ sessionId, expectedVersion: 1,
    guidance: { type: 'guided_plan', requirements: '找薄桌板免打孔理线夹的选品机会', queries: ['薄桌板免打孔理线夹'] } });
  const preview = await s.updateGuidedPlan({ sessionId, expectedVersion: 2, action: 'preview' });
  assert.equal(preview.data.draft.control_query, '理线夹');
  const edited = await s.updateGuidedPlan({ sessionId, expectedVersion: 3, action: 'edit',
    queries: ['薄桌板免打孔理线夹'], controlQuery: '' });
  assert.equal(edited.data.draft.control_query, null);
  assert.equal((await s.getResearch(sessionId)).data.draft.control_query, null);
  const confirmed = await s.confirmPlan({ sessionId, expectedVersion: 4 });
  assert.equal(confirmed.data.plan.units.length, 1);
  assert.equal(confirmed.data.plan.coverage_mode, 'single_query_exploration');
});

test('白名单外可手填对照词，修改主词后仍作为独立查询执行', async () => {
  const s = make();
  await s.setMode('agent_assisted');
  const { data: { session } } = await s.startAgentResearch({ taskType: 'opportunity_discovery' });
  const sessionId = session.session_id;
  await s.applyAgentGuidance({ sessionId, expectedVersion: 1,
    guidance: { type: 'guided_plan', requirements: '验证桌面无线', queries: ['桌下理线槽'] } });
  const preview = await s.updateGuidedPlan({ sessionId, expectedVersion: 2, action: 'preview' });
  assert.equal(preview.data.draft.control_query, null);
  const edited = await s.updateGuidedPlan({ sessionId, expectedVersion: 3, action: 'edit',
    queries: ['桌下理线槽', '桌下线槽', '桌底收纳'], controlQuery: '理线夹' });
  assert.equal(edited.data.draft.control_query, '理线夹');
  const resaved = await s.updateGuidedPlan({ sessionId, expectedVersion: 4, action: 'edit',
    queries: ['加长桌下理线槽', '桌下线槽', '桌底收纳'] });
  assert.equal(resaved.data.draft.control_query, '理线夹');
  const confirmed = await s.confirmPlan({ sessionId, expectedVersion: 5 });
  const units = confirmed.data.plan.units;
  assert.deepEqual(units.map(({ keyword }) => keyword), ['加长桌下理线槽', '桌下线槽', '桌底收纳', '理线夹']);
  assert.equal(units[3].role, 'control');
  assert.equal(units[3].derived_from, undefined);
  assert.equal(new URL(units[3].entry_url).searchParams.get('q'), '理线夹');
});

test('只修改主搜索词时会重算自动对照词，预览结果不会保存成手填词', async () => {
  const s = make();
  await s.setMode('agent_assisted');
  const { data: { session } } = await s.startAgentResearch({ taskType: 'opportunity_discovery' });
  const sessionId = session.session_id;
  await s.applyAgentGuidance({ sessionId, expectedVersion: 1,
    guidance: { type: 'guided_plan', requirements: '桌下理线', queries: ['薄桌板免打孔理线夹'] } });
  const preview = await s.updateGuidedPlan({ sessionId, expectedVersion: 2, action: 'preview' });
  assert.equal(preview.data.draft.control_query, '理线夹');
  const scope = await s.updateInterviewScope({ sessionId, expectedVersion: 3, targetSite: 'taobao', queries: ['桌下理线槽'] });
  assert.equal(scope.data.draft.control_query, null);
  const confirmed = await s.confirmPlan({ sessionId, expectedVersion: 4 });
  assert.deepEqual(confirmed.data.plan.units.map(({ keyword }) => keyword), ['桌下理线槽']);
});

test('返回需求卡可以修改需求与预算，更新后仍要确认搜索词', async () => {
  const s = make();
  await s.setMode('agent_assisted');
  const started = await s.startAgentResearch({ taskType: 'opportunity_discovery' });
  const sessionId = started.data.session.session_id;
  await s.applyAgentGuidance({ sessionId, expectedVersion: 1, guidance: {
    type: 'guided_plan', requirements: '宿舍收纳', queries: ['床边挂篮'], signal_watch: '挂篮尺寸', max_price: 50,
  } });
  await s.updateGuidedPlan({ sessionId, expectedVersion: 2, action: 'preview' });
  const updated = await s.updateGuidedPlan({ sessionId, expectedVersion: 3, action: 'requirements',
    requirements: '厨房收纳', max_price: 80 });
  assert.equal(updated.data.draft.requirements, '厨房收纳');
  assert.equal(updated.data.draft.requirements_changed, true);
  assert.equal(updated.data.draft.signal_watch, null);
  assert.deepEqual(updated.data.draft.queries, ['床边挂篮']);
  assert.equal((await s.confirmPlan({ sessionId, expectedVersion: 3 })).ok, false);
  const confirmed = await s.confirmPlan({ sessionId, expectedVersion: 4 });
  assert.equal(confirmed.data.plan.max_price, 80);
});

test('冷启动模板如实标注无本地事实，纯本机不创建 Agent 请求', async () => {
  const s = make();
  const guide = await s.guide();
  assert.match(guide.data.candidates[0].basis, /暂无本地事实依据/);
  const req = await s.createRequest({ kind: 'guide' });
  assert.equal(req.ok, false);
  assert.equal(req.code, 'PERMISSION_DENIED');
});

test('intent → 确定性 plan；Agent 模式才允许创建待处理请求', async () => {
  const s = make();
  const intent = await s.setIntent({ batchId: 'b1', keywords: ['通勤外套'] });
  const plan = await s.compile({ batchId: 'b1' });
  assert.equal(intent.ok, true);
  assert.equal(plan.data.units[0].keyword, '通勤外套');
  await s.setMode('agent_assisted');
  const req = await s.createRequest({ kind: 'guide', batchId: 'b1' });
  assert.equal(req.ok, true);
  assert.equal(req.data.state, 'agent_pending');
});

test('一句话意图会整理为可编辑检索词，并写入实际搜索 URL', async () => {
  const s = make();
  const intent = await s.setIntent({ batchId: 'b2', user_message: '我想找小个子秋冬通勤连衣裙，预算 200 元以内' });
  const plan = await s.compile({ batchId: 'b2' });
  assert.deepEqual(intent.data.keywords, ['小个子秋冬通勤连衣裙']);
  assert.equal(new URL(plan.data.units[0].entry_url).searchParams.get('q'), '小个子秋冬通勤连衣裙');
});

test('本机任务访谈一次一问，确认计划后才生成可执行 plan', async () => {
  const s = make();
  const started = await s.startResearch({ taskType: 'direction_validation' });
  assert.equal(started.ok, true);
  assert.match(started.data.question.question, /验证什么商品/);
  const first = await s.answerResearch({ sessionId: started.data.session.session_id, expectedVersion: 1, answer: '小个子秋冬通勤连衣裙' });
  assert.equal(first.data.session.state, 'questioning');
  assert.match(first.data.question.question, /最想先验证/);
  const second = await s.answerResearch({ sessionId: started.data.session.session_id, expectedVersion: 2, answer: '哪些样本不符合这个方向' });
  assert.equal(second.data.session.state, 'plan_draft');
  assert.deepEqual(second.data.draft.queries, ['小个子秋冬通勤连衣裙']);
  const confirmed = await s.confirmPlan({ sessionId: started.data.session.session_id, expectedVersion: 3 });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.data.session.state, 'plan_confirmed');
  assert.equal(new URL(confirmed.data.plan.units[0].entry_url).searchParams.get('q'), '小个子秋冬通勤连衣裙');
});

test('本机访谈的跳过不会阻断草案，旧版本回答会被拒绝', async () => {
  const s = make();
  const started = await s.startResearch({ taskType: 'opportunity_discovery' });
  const stale = await s.answerResearch({ sessionId: started.data.session.session_id, expectedVersion: 9, answer: '已有类目或使用场景' });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'STALE_WRITE');
  const first = await s.answerResearch({ sessionId: started.data.session.session_id, expectedVersion: 1, skip: true });
  assert.equal(first.ok, true);
  assert.equal(first.data.session.state, 'plan_draft');
  assert.equal(first.data.draft.queries.length, 0);
  assert.equal((await s.confirmPlan({ sessionId: started.data.session.session_id, expectedVersion: 2 })).ok, false);
});

test('宿主同一任务最多三问，目标站点和搜索词补齐后才确认', async () => {
  const s = make();
  await s.setMode('agent_assisted');
  let { session } = (await s.startAgentResearch({ taskType: 'direction_validation', targetSiteRequired: true })).data;
  for (let n = 0; n < 3; n += 1) {
    const asked = await s.applyAgentGuidance({ sessionId: session.session_id, expectedVersion: session.version,
      guidance: { type: 'question', field: n ? `field_${n}` : 'direction_text', question: '补充一个会改变检索的问题' } });
    assert.equal(asked.data.session.state, 'questioning');
    const answer = await s.acceptAgentAnswer({ sessionId: session.session_id, expectedVersion: asked.data.session.version, answer: '薄桌板理线夹' });
    session = answer.data.session;
  }
  assert.equal(session.state, 'plan_draft');
  assert.equal((await s.applyAgentGuidance({ sessionId: session.session_id, expectedVersion: session.version, guidance: { type: 'question' } })).ok, false);
  assert.equal((await s.confirmPlan({ sessionId: session.session_id, expectedVersion: session.version })).ok, false);
  const updated = await s.updateInterviewScope({ sessionId: session.session_id, expectedVersion: session.version, targetSite: 'taobao', queries: ['薄桌板理线夹'] });
  assert.equal(updated.data.draft.unknown.includes('目标站点待核对'), false);
  assert.equal((await s.confirmPlan({ sessionId: session.session_id, expectedVersion: updated.data.session.version })).ok, true);
});

test('第 3 问结束后宿主 guided_plan 可覆盖本机草案，用户手工保存后不可覆盖', async () => {
  const s = make();
  await s.setMode('agent_assisted');
  const started = await s.startAgentResearch({ taskType: 'direction_validation' });
  const sessionId = started.data.session.session_id;
  let session = started.data.session;
  for (let n = 0; n < 3; n += 1) {
    const asked = await s.applyAgentGuidance({ sessionId, expectedVersion: session.version,
      guidance: { type: 'question', field: n ? `field_${n}` : 'direction_text', question: '一个会改变检索的问题' } });
    assert.equal(asked.ok, true);
    const answer = await s.acceptAgentAnswer({ sessionId, expectedVersion: asked.data.session.version, answer: '办公室桌面摆件' });
    session = answer.data.session;
  }
  assert.equal(session.state, 'plan_draft');
  const before = await s.getResearch(sessionId);
  assert.equal(before.data.draft.interview_stopped, true);
  assert.equal(before.data.draft.requirements, undefined);

  const staged = await s.applyAgentGuidance({ sessionId, expectedVersion: session.version,
    guidance: { type: 'guided_plan', requirements: '工位情绪装饰，验证细分需求',
      queries: ['办公室桌面摆件 治愈系', '工位绿植摆件 免打孔'] } });
  assert.equal(staged.ok, true);
  assert.equal(staged.data.session.state, 'requirements_ready');
  assert.equal(staged.data.draft.requirements, '工位情绪装饰，验证细分需求');
  assert.deepEqual(staged.data.draft.queries, ['办公室桌面摆件 治愈系', '工位绿植摆件 免打孔']);

  const other = make();
  await other.setMode('agent_assisted');
  const started2 = await other.startAgentResearch({ taskType: 'direction_validation' });
  const sid2 = started2.data.session.session_id;
  let session2 = started2.data.session;
  for (let n = 0; n < 3; n += 1) {
    const asked = await other.applyAgentGuidance({ sessionId: sid2, expectedVersion: session2.version,
      guidance: { type: 'question', field: n ? `field_${n}` : 'direction_text', question: '一个问题' } });
    session2 = (await other.acceptAgentAnswer({ sessionId: sid2, expectedVersion: asked.data.session.version, answer: '连衣裙' })).data.session;
  }
  const scoped = await other.updateInterviewScope({ sessionId: sid2, expectedVersion: session2.version,
    targetSite: 'taobao', queries: ['小个子通勤连衣裙'] });
  assert.equal(scoped.data.draft.scope_edited, true);
  const rejected = await other.applyAgentGuidance({ sessionId: sid2, expectedVersion: scoped.data.session.version,
    guidance: { type: 'guided_plan', requirements: '覆盖用户改动', queries: ['另一个方向'] } });
  assert.equal(rejected.ok, false);
  assert.deepEqual((await other.getResearch(sid2)).data.draft.queries, ['小个子通勤连衣裙']);
});

test('宿主 AI 桥接只能领取待处理任务，并在用户确认前不生成采集计划', async () => {
  const s = make();
  await s.setMode('agent_assisted');
  const started = await s.startAgentResearch({ taskType: 'direction_validation' });
  const picked = await s.nextAgentSession();
  assert.equal(picked.data.session.session_id, started.data.session.session_id);
  const asked = await s.applyAgentGuidance({ sessionId: started.data.session.session_id, expectedVersion: 1, guidance: { type: 'question', field: 'direction_text', question: '这次想验证哪个方向？' } });
  assert.equal(asked.data.session.state, 'questioning');
  const answered = await s.acceptAgentAnswer({ sessionId: started.data.session.session_id, expectedVersion: 2, answer: '小个子通勤连衣裙' });
  assert.equal(answered.data.session.state, 'agent_pending');
  const draft = await s.applyAgentGuidance({ sessionId: started.data.session.session_id, expectedVersion: 3, guidance: { type: 'plan_draft', queries: ['小个子通勤连衣裙'], falsifier: '检查是否混入礼服或睡裙' } });
  assert.equal(draft.data.session.state, 'plan_draft');
  const confirmed = await s.confirmPlan({ sessionId: started.data.session.session_id, expectedVersion: 4 });
  assert.equal(confirmed.data.plan.units[0].keyword, '小个子通勤连衣裙');
  const active = await s.activeResearch();
  assert.equal(active.data.session.state, 'plan_confirmed');
  assert.equal(active.data.plan.plan_id, confirmed.data.plan.plan_id);
});

test('专业工作台可以编辑多检索词草案，但确认前没有可执行计划', async () => {
  const s = make();
  const drafted = await s.draftProfessionalPlan({
    queries: ['宿舍收纳', '桌面收纳'], focus_scene: '大学生宿舍',
    signal_watch: '价格展示是否集中', falsifier: '检查是否混入大件家具', coverage_mode: 'compared_queries',
  });
  assert.equal(drafted.ok, true);
  assert.deepEqual(drafted.data.queries, ['宿舍收纳', '桌面收纳']);
  const before = await s.getProfessionalPlan();
  assert.equal(before.data.plan, null);
  const confirmed = await s.confirmProfessionalPlan({ expectedVersion: drafted.data.version });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.data.plan.units.length, 2);
  const after = await s.getProfessionalPlan();
  assert.equal(after.data.plan.plan_id, confirmed.data.plan.plan_id);
});
