import { randomUUID } from 'node:crypto';
import { ok, err } from '../shared/result.js';

const clean = (value, cap) => typeof value === 'string' ? value.trim().slice(0, cap) : '';
const unknown = (text) => err('STORAGE_FAILED', text, '检查核对清单后重试');
const costFields = ['quote', 'minimum_order', 'sample_fee', 'lead_time', 'shipping', 'packaging', 'platform_fee', 'return_loss', 'sample_outlay'];
const recordFields = ['buyer', 'trigger', 'alternative', 'gap', 'next_action', 'stop_condition',
  'target_price', 'sample_budget', 'first_order_limit', 'decision_reason', ...costFields];

export function createDecisionChecklist(analysis) {
  async function list() {
    const result = await analysis.list('decision-checklist:');
    return result.ok ? ok(result.data.map(({ value }) => value).sort((a, b) => b.updated_at.localeCompare(a.updated_at))) : result;
  }

  async function save(input = {}) {
    const title = clean(input.title, 160);
    if (!title || !['', 'tiktok_shop', 'amazon', 'ozon', 'taobao'].includes(input.platform)) return unknown('请填写方向并核对目标平台');
    const id = input.id || randomUUID();
    if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return unknown('清单标识无效');
    const key = `decision-checklist:${id}`;
    const existing = (await analysis.get(key)).data;
    if ((existing?.version || 0) !== input.expectedVersion || (input.id && !existing)) {
      return err('STALE_WRITE', '清单已变化', '刷新后查看最新记录');
    }
    const market = clean(input.market, 32).toUpperCase();
    const reportId = clean(input.reportId, 64);
    const report = reportId ? (await analysis.get(`provider-research:${reportId}`)).data : null;
    if (reportId && !report) return unknown('找不到所选调研报告');
    const matches = report && market && report.platform === input.platform && clean(report.market, 32).toUpperCase() === market;
    const record = {
      id, version: (existing?.version || 0) + 1, title, platform: input.platform, market,
      fields: Object.fromEntries(recordFields.map((field) => [field, clean(input.fields?.[field], 500)])),
      source_note: clean(input.sourceNote, 1000),
      report: report ? { id: report.id, platform: report.platform, market: report.market, tool: report.tool, window: report.window,
        sales_signal: report.items?.some((item) => Number.isFinite(item.units_sold) && item.units_sold > 0 && item.sales_basis),
        scope: matches ? 'target_market' : 'reference' } : null,
      demand: matches ? 'target_market_signal' : 'pending',
      decision: ['investigate', 'sample', 'pause', 'abandon'].includes(input.decision) ? input.decision : null,
      updated_at: new Date().toISOString(),
    };
    await analysis.set(key, record);
    return ok(record);
  }
  return { list, save };
}
