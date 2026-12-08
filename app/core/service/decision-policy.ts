const ratio = (value) => Number.isFinite(value) && value >= 0 && value <= 1;
const positiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const text = (value) => typeof value === 'string' && value.trim().length > 0;

export function approvedDecisionPolicy(policy) {
  if (policy == null) return null;
  const { thresholds, margin, evidence, level } = policy;
  if (!text(policy.version) || policy.version === 'pending-approval-v1'
    || !text(policy.approvalRef) || !Number.isFinite(Date.parse(policy.approvedAt))
    || !ratio(thresholds?.margin) || !positiveInt(thresholds?.demand)
    || !ratio(thresholds?.monopoly) || !ratio(thresholds?.return)
    || !['listed', 'net'].includes(margin?.priceBasis) || !Array.isArray(margin.costs)
    || !margin.costs.length || new Set(margin.costs).size !== margin.costs.length
    || !margin.costs.every((cost) => /^[a-z][a-z_]{0,39}$/.test(cost) && cost !== 'constructor')
    || !positiveInt(evidence?.maxAgeDays) || !positiveInt(evidence?.minReturnOrders)
    || !['tool_estimate_allowed', 'direct_only'].includes(evidence.searchBasis)
    || !text(evidence.monopolyBasis) || !text(evidence.returnBasis)
    || typeof level?.requireTargetListingForL2 !== 'boolean'
    || typeof level?.requireSamplePlanForL3 !== 'boolean') throw new Error('决策口径配置不完整或无效');
  return structuredClone(policy);
}

export function resolveGate(gate, rows, policy, now, scope) {
  const kinds = { demand: 'monthly_search_volume', margin: 'margin_cost', monopoly: 'market_share', return: 'return_cohort' };
  const relevant = rows.filter(({ kind }) => kind === kinds[gate.id]);
  const candidates = relevant.filter((row) => {
    const age = (Date.parse(now.slice(0, 10)) - Date.parse(row.kind === 'monthly_search_volume'
      ? `${row.month}-01` : row.window_end)) / 86400000;
    return age >= 0 && age <= policy.evidence.maxAgeDays;
  });
  const valueOf = (row) => {
    switch (gate.id) {
      case 'demand':
        return row.keyword === scope.keyword && row.basis === scope.search_basis
          && (!row.is_estimate || policy.evidence.searchBasis === 'tool_estimate_allowed') ? row.value : null;
      case 'margin': {
        if (!scope.sku || row.sku !== scope.sku || row.price_basis !== policy.margin.priceBasis
          || !policy.margin.costs.every((cost) => Object.hasOwn(row.costs, cost))) return null;
        const total = policy.margin.costs.reduce((sum, cost) => sum + row.costs[cost], 0);
        return (row.price - total) / row.price;
      }
      case 'monopoly':
        return row.keyword === scope.keyword && row.basis === policy.evidence.monopolyBasis ? row.numerator / row.denominator : null;
      case 'return':
        return scope.sku && row.sku === scope.sku && row.basis === policy.evidence.returnBasis
          && row.denominator >= policy.evidence.minReturnOrders ? row.numerator / row.denominator : null;
    }
  };
  const usable = candidates.map((row) => ({ row, value: valueOf(row) })).filter(({ value }) => Number.isFinite(value));
  const evidence_ids = relevant.map(({ id }) => id);
  if (!usable.length) return { ...gate, evidence_ids, reason: '缺少符合已批准口径的直接证据。' };
  const window = ({ row }) => row.month || row.window_end;
  const newest = usable.reduce((date, item) => window(item) > date ? window(item) : date, '');
  const latest = usable.filter((item) => window(item) === newest);
  const [{ value }] = latest;
  if (!latest.every((item) => item.value === value
    && item.row.window_start === latest[0].row.window_start
    && item.row.currency === latest[0].row.currency)) return {
    ...gate, evidence_ids, reason: '同一最新统计期的直接证据存在冲突。', gap: '核对来源并撤回误录的材料。',
  };
  const threshold = policy.thresholds[gate.id];
  const fail = ['margin', 'demand'].includes(gate.id) ? value < threshold : value > threshold;
  return { ...gate, evidence_ids, evidence_level: 'strong', value, threshold, verdict: fail ? 'fail' : 'pass',
    reason: fail ? '直接证据触发正式红线。' : '直接证据达到正式要求。', gap: '' };
}
