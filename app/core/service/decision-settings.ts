import { approvedDecisionPolicy } from './decision-policy.ts';
import { ok, err } from '../shared/result.ts';

export const marginFormulas = {
  simplified: { priceBasis: 'listed', costs: ['purchase', 'freight'] },
  full: { priceBasis: 'listed', costs: ['purchase', 'freight', 'commission', 'advertising', 'return_loss'] },
  net: { priceBasis: 'net', costs: ['purchase', 'freight', 'packaging', 'commission', 'advertising', 'return_loss', 'other'] },
};

export const defaultDecisionSettings = {
  revision: 1, version: 'v1.0-default', enabledAt: null, formula: 'simplified',
  thresholds: { margin: 0.30, demand: 1000, monopoly: 0.80, return: 0.15 },
  evidence: { maxAgeDays: 90, minReturnOrders: 100, searchBasis: 'tool_estimate_allowed',
    monopolyBasis: 'orders', returnBasis: 'fulfilled' },
  level: { requireTargetListingForL2: true, requireSamplePlanForL3: true },
};

export function policyForSettings(settings) {
  return {
    version: settings.version, approvedAt: settings.enabledAt, approvalRef: settings.enabledAt ? 'settings:user_activation' : null,
    thresholds: settings.thresholds, margin: marginFormulas[settings.formula], evidence: settings.evidence, level: settings.level,
  };
}

export async function createDecisionSettings(repository) {
  async function read() {
    const result = await repository.get();
    return result.ok ? ok(result.data.decisionPolicy || defaultDecisionSettings) : result;
  }

  const initial = await repository.get();
  if (!initial.ok) throw new Error('无法读取方向判定设置');
  if (!initial.data.decisionPolicy) {
    const written = await repository.patch({ decisionPolicy: structuredClone(defaultDecisionSettings) });
    if (!written.ok) throw new Error('无法初始化方向判定设置');
  }

  async function update(input) {
    const previous = (await read()).data;
    if (!previous || input.expectedVersion !== previous.version) return err('STALE_WRITE', '判定口径已变化', '刷新设置后重试');
    let next;
    if (input.operation === 'enable' && input.confirm === true) {
      if (previous.enabledAt) return ok(previous);
      next = { ...previous, enabledAt: new Date().toISOString() };
    } else if (input.operation === 'disable') {
      if (!previous.enabledAt) return ok(previous);
      next = { ...previous, enabledAt: null };
    } else if (input.operation === 'save') {
      const { formula, thresholds, evidence, level } = input.config || {};
      if (!Object.hasOwn(marginFormulas, formula)) return err('STORAGE_FAILED', '请选择预置毛利公式', '检查计算口径');
      const draft = {
        formula, thresholds: { margin: thresholds?.margin, demand: thresholds?.demand,
          monopoly: thresholds?.monopoly, return: thresholds?.return },
        evidence: { maxAgeDays: evidence?.maxAgeDays, minReturnOrders: evidence?.minReturnOrders,
          searchBasis: evidence?.searchBasis, monopolyBasis: evidence?.monopolyBasis, returnBasis: evidence?.returnBasis },
        level: { requireTargetListingForL2: level?.requireTargetListingForL2, requireSamplePlanForL3: level?.requireSamplePlanForL3 },
      };
      try {
        approvedDecisionPolicy(policyForSettings({ ...draft, version: previous.version, enabledAt: '2000-01-01' }));
      } catch {
        return err('STORAGE_FAILED', '阈值或证据口径无效', '比率填 0–100%，搜索量、天数和订单数填正整数');
      }
      if (JSON.stringify(draft) === JSON.stringify(Object.fromEntries(Object.keys(draft).map((key) => [key, previous[key]])))) return ok(previous);
      next = { ...draft, revision: previous.revision + 1, version: `v1.${previous.revision}`, enabledAt: null };
    } else return err('STORAGE_FAILED', '口径操作无效', '请通过设置中的按钮提交');
    const written = await repository.patch({ decisionPolicy: next });
    return written.ok ? ok(next) : written;
  }
  return { read, update };
}
