import { createHash } from 'node:crypto';
import { resolveGate } from './decision-policy.ts';

const gateLabels = { margin: '毛利', demand: '需求', monopoly: '垄断', return: '退货' };
const gaps = {
  margin: '核对同规格目标站售价、供应商报价和单件费用。',
  demand: '补录同一目标市场的月搜索量；没有授权导出时，记录目标站商品与重复反馈。',
  monopoly: '核对目标市场头部份额的统计范围、分母和时间窗。',
  return: '核对同一 SKU 的履约订单数、退货数和完整售后时间窗。',
};

export function decisionScope(record) {
  return JSON.stringify([record.title, record.platform, record.market, record.batch_id || null,
    (record.candidates || []).map(({ batchId, snapshotId }) => [batchId, snapshotId]).sort()]);
}

export function readTargetEvidence(input, record, scopeRevision, id, now) {
  const text = (value, limit = 300) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
  const structured = ['margin_cost', 'market_share', 'return_cohort'];
  if (!record.platform || !record.market || !['listing_display', 'repeat_complaint', 'monthly_search_volume',
    'supply_difference', 'sample_plan', ...structured].includes(input?.kind)) return null;
  const sourceRef = text(input.sourceRef, 1000);
  const date = text(input.observedAt, 10);
  const parsedDate = new Date(date);
  if (!sourceRef || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+parsedDate)
    || parsedDate.toISOString().slice(0, 10) !== date || date > now.slice(0, 10)) return null;
  const common = {
    id, scope_revision: scopeRevision, kind: input.kind, platform: record.platform, market: record.market,
    source: 'user_input', source_ref: sourceRef, observed_at: date, recorded_at: now,
  };
  if (structured.includes(input.kind)) {
    const validDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
    const { windowStart, windowEnd, price, numerator, denominator } = input;
    const sku = text(input.sku);
    const keyword = text(input.keyword);
    const basis = text(input.basis);
    if (input.verified !== true || !validDate(windowStart) || !validDate(windowEnd)
      || windowStart > windowEnd || windowEnd > date) return null;
    const metric = { ...common, window_start: windowStart, window_end: windowEnd, is_estimate: false };
    if (input.kind === 'margin_cost') {
      const costs = input.costs && !Array.isArray(input.costs) && typeof input.costs === 'object' ? Object.entries(input.costs) : [];
      const currency = text(input.currency).toUpperCase();
      if (!sku || !/^[A-Z]{3}$/.test(currency) || !['listed', 'net'].includes(basis)
        || !Number.isFinite(price) || price <= 0 || !costs.length || costs.length > 24
        || !costs.every(([key, value]) => /^[a-z][a-z_]{0,39}$/.test(key) && Number.isFinite(value) && value >= 0)) return null;
      return { ...metric, sku, currency, price, price_basis: basis, costs: Object.fromEntries(costs) };
    }
    if (!basis || (input.kind === 'market_share' ? !keyword : !sku)
      || !Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || numerator < 0
      || denominator <= 0 || numerator > denominator) return null;
    return { ...metric, sku, keyword, basis, numerator, denominator };
  }
  if (input.kind !== 'monthly_search_volume') {
    const note = text(input.note, 1000);
    return note ? { ...common, note, is_estimate: true } : null;
  }
  const tool = text(input.tool);
  const keyword = text(input.keyword);
  const month = text(input.month, 7);
  const basis = text(input.basis);
  if (!tool || !keyword || !basis || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month >= date.slice(0, 7)
    || !Number.isSafeInteger(input.value) || input.value < 0 || input.authorized !== true) return null;
  return { ...common, tool, keyword, month, basis, value: input.value, is_estimate: input.isEstimate !== false };
}

export function directionSignal(gates, level) {
  if (gates.some(({ verdict }) => verdict === 'fail')) return 'drop';
  if (gates.some(({ id, verdict }) => ['margin', 'demand'].includes(id) && verdict === 'pending')) return 'hold';
  return ['L2', 'L3'].includes(level) ? 'proceed_to_verify' : 'undecided';
}

export function decisionRequestSignature(input) {
  const evidence = input.evidence;
  const payload = JSON.stringify([input.id, input.expectedVersion, input.operation, input.evidenceId, input.gateId, input.state,
    input.subject && [input.subject.sku, input.subject.keyword, input.subject.searchBasis],
    evidence && [evidence.kind, evidence.sourceRef, evidence.observedAt, evidence.note, evidence.tool,
      evidence.keyword, evidence.basis, evidence.month, evidence.value, evidence.authorized, evidence.isEstimate,
      evidence.windowStart, evidence.windowEnd, evidence.sku, evidence.currency, evidence.price, evidence.numerator,
      evidence.denominator, evidence.verified, Object.entries(evidence.costs || {}).sort()]]);
  return createHash('sha256').update(payload).digest('hex');
}

export function visibleDecisionTasks(layer) {
  const snapshot = layer.snapshots.at(-1);
  const current = (snapshot?.action_ids || Object.keys(layer.tasks)).map((id) => [id, layer.tasks[id]])
    .filter(([, task]) => task && task.adoption !== 'skipped');
  return current.sort(([, left], [, right]) =>
    Number(left.execution === 'done') - Number(right.execution === 'done')).slice(0, 3);
}

export function evaluateDecision(record, layer, now, policy = null, draft = null) {
  const scope = decisionScope(record);
  const evidence = layer.evidence.filter((item) => item.scope_revision === layer.scope_revision && !item.withdrawn_at);
  const report = record.report?.scope === 'target_market' ? record.report : null;
  const monthly = evidence.filter(({ kind }) => kind === 'monthly_search_volume');
  const latest = monthly.reduce((month, row) => row.month > month ? row.month : month, '');
  const current = monthly.filter(({ month }) => month === latest);
  const comparable = current.length && current.every((row) => row.keyword === current[0].keyword
    && row.basis === current[0].basis && row.value === current[0].value);
  const subject = layer.subject || {};
  const activePolicy = policy && Date.parse(policy.approvedAt) <= Date.parse(now) ? policy : null;
  const policyVersion = activePolicy?.version || 'pending-approval-v1';
  const previewGates = draft ? Object.keys(gateLabels).map((id) => resolveGate(
    { id, label: gateLabels[id], verdict: 'pending', gap: gaps[id] }, evidence, draft, now,
    comparable && !subject.keyword ? { ...subject, keyword: current[0].keyword, search_basis: current[0].basis } : subject,
  )) : null;
  const previewDemand = previewGates?.find(({ id }) => id === 'demand');
  const demandReady = previewDemand && previewDemand.verdict !== 'pending';
  const baseLevel = evidence.some(({ kind }) => ['listing_display', 'repeat_complaint'].includes(kind)) || report ? 'L1' : 'L0';
  const gates = Object.entries(gateLabels).map(([id, label]) => ({
    id, label, verdict: 'pending', reason: id === 'demand' && current.length && !comparable
      ? '月搜索量的关键词、口径或数值存在差异，请核对适用材料。'
      : id === 'demand' && demandReady ? '已录入符合试算口径的量化材料。'
      : id === 'margin' ? '正式判定尚未启用。' : '缺少可直接核对该指标的材料。',
    gap: id !== 'demand' ? gaps[id] : demandReady ? '正式判定可在设置中确认启用。'
      : current.length && !comparable ? '核对冲突材料，撤回误录或不适用于当前方向的记录。' : gaps.demand,
  })).map((gate) => activePolicy ? resolveGate(gate, evidence, activePolicy, now, subject) : {
    ...gate, evidence_ids: gate.id === 'demand' ? monthly.map(({ id }) => id) : [],
  });
  const has = (kind) => evidence.some((row) => row.kind === kind);
  const verified = gates.every(({ verdict }) => verdict === 'pass');
  const difference = has('supply_difference') && (!activePolicy?.level.requireTargetListingForL2 || has('listing_display') || report);
  const level = activePolicy && verified && (!activePolicy.level.requireSamplePlanForL3 || has('sample_plan')) ? 'L3'
    : activePolicy && gates.find(({ id }) => id === 'demand').verdict === 'pass' && difference ? 'L2' : baseLevel;
  const fingerprint = createHash('sha256').update(JSON.stringify([4, scope, layer.scope_revision, subject, activePolicy, draft,
    evidence.map(({ id }) => id), report?.id, gates, level, previewGates])).digest('hex');
  const previous = layer.snapshots.at(-1);
  if (previous?.fingerprint === fingerprint) return layer;
  const revision = (previous?.revision || 0) + 1;
  const signal = directionSignal(gates, level);
  const actionGates = signal === 'drop' ? [] : gates.filter(({ id, verdict }) => verdict === 'pending' && (activePolicy || id !== 'demand' || !demandReady));
  const actionIds = actionGates.map(({ id }) => id);
  if (signal === 'undecided') actionIds.unshift('difference');
  const tasks = { ...layer.tasks };
  for (const id of actionIds) {
    const text = id === 'difference' ? '记录需要验证的供给差异，并引用对应材料。' : actionGates.find((gate) => gate.id === id).gap;
    tasks[id] = { adoption: 'proposed', execution: 'not_started', effect: 'unreviewed', ...tasks[id], text };
  }
  if (previous?.scope_revision === layer.scope_revision && previous.policy_version === policyVersion
    && (previous.preview_version ?? null) === (draft?.version ?? null)) {
    for (const gate of gates) {
      const task = tasks[gate.id];
      if (task?.adoption !== 'adopted') continue;
      const priorGate = previous.gates.find(({ id }) => id === gate.id);
      if (priorGate?.verdict === gate.verdict
        && JSON.stringify(priorGate?.evidence_ids || []) === JSON.stringify(gate.evidence_ids)) continue;
      const effect = gate.verdict === 'pending' ? 'still_open' : 'closed';
      tasks[gate.id] = { ...task, effect, events: [...(task.events || []), { axis: 'effect', state: effect, at: now, revision }] };
    }
  }
  return {
    ...layer, tasks, snapshots: [...layer.snapshots, {
      revision, scope_revision: layer.scope_revision, subject, fingerprint, evaluated_at: now, policy_version: policyVersion,
      ...(activePolicy && { policy_approval_ref: activePolicy.approvalRef, policy_enabled_at: activePolicy.approvedAt }),
      evidence_ids: evidence.map(({ id }) => id), report_id: report?.id || null, gates, level, signal, action_ids: actionIds,
      preview_gates: previewGates, preview_version: draft?.version ?? null,
    }],
  };
}
