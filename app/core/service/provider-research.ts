import { randomUUID } from 'node:crypto';
import { ok, err } from '../shared/result.ts';
import { localThumbnail, productImageUrl } from '../shared/thumbnail.ts';

const platforms = {
  fastmoss: ['tiktok_shop'],
  linkfox: ['amazon', 'tiktok_shop', 'ozon', 'shopee', 'lazada', 'temu', '1688', 'walmart'],
  taobao_alliance: ['taobao'],
  retail_csv: ['taobao', '1688', 'tmall', 'jd', 'pinduoduo', 'douyin', 'xiaohongshu', 'other_cn'],
  retail_web: ['1688', 'pinduoduo', 'douyin', 'xiaohongshu'],
};
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const number = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const requestId = (value) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value : null;

function productUrl(value) {
  try {
    const url = new URL(clean(value, 1500));
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const params = new URLSearchParams();
    for (const key of ['id', 'goods_id', 'modal_id']) {
      const value = url.searchParams.get(key);
      if (value && /^\d{1,30}$/.test(value)) params.set(key, value);
    }
    return url.origin + url.pathname + (params.size ? `?${params}` : '');
  } catch { return null; }
}

export function providerReportInput(raw) {
  return {
    provider: clean(raw?.provider, 32), platform: clean(raw?.platform, 32),
    market: clean(raw?.market, 32), query: clean(raw?.query, 200),
    tool: clean(raw?.tool, 120), window: clean(raw?.window, 100),
    request_id: requestId(raw?.request_id), coverage: clean(raw?.coverage, 400), caveat: clean(raw?.caveat, 400),
    budget: number(raw?.budget),
    items: Array.isArray(raw?.items) && raw.items.length <= 50 ? raw.items.map((item) => ({
      id: clean(item?.id, 120), title: clean(item?.title, 250), url: productUrl(item?.url),
      title_zh: clean(item?.title_zh, 180), source_url: productUrl(item?.source_url),
      price: number(item?.price), currency: typeof item?.currency === 'string' && /^[A-Z]{3}$/.test(item.currency) ? item.currency : null,
      price_type: clean(item?.price_type, 48), units_sold: number(item?.units_sold),
      sales_basis: clean(item?.sales_basis, 120), sales_is_estimate: typeof item?.sales_is_estimate === 'boolean' ? item.sales_is_estimate : null,
      spec: clean(item?.spec, 200), source: clean(item?.source, 120),
      image_url: productImageUrl(item?.image_url),
      supplier: clean(item?.supplier, 200), minimumOrder: number(item?.minimumOrder), unit: clean(item?.unit, 32), tiers: clean(item?.tiers, 500),
      thumbnail: raw.provider === 'retail_web' ? localThumbnail(item?.thumbnail) : null,
      observed_at: clean(item?.observed_at, 10), note: clean(item?.note, 500),
    })) : null,
  };
}

export function createProviderResearch(analysis) {
  async function save(input = {}, { direct = false, id: reportId = randomUUID() } = {}) {
    const { provider, platform } = input;
    const market = clean(input.market, 32);
    const query = clean(input.query, 200);
    const tool = clean(input.tool, 120);
    const window = clean(input.window, 100);
    const hostSupplied = provider === 'fastmoss' || provider === 'linkfox';
    if (!Object.hasOwn(platforms, provider) || !platforms[provider].includes(platform) || !market || !query || !tool || !window) {
      return err('STORAGE_FAILED', '外部数据缺少来源、市场、查询条件或统计时间窗', '按外部数据接入说明填写来源和口径');
    }
    if (!Array.isArray(input.items) || !input.items.length || input.items.length > 50) {
      return err('STORAGE_FAILED', '外部候选应为 1 至 50 条', '只提交工具实际返回的候选');
    }
    const items = [];
    for (const raw of input.items) {
      const id = clean(raw?.id, 120);
      const title = clean(raw?.title, 250);
      const url = productUrl(raw?.url);
      const price = number(raw?.price);
      const currency = /^[A-Z]{3}$/.test(raw?.currency || '') ? raw.currency : null;
      if (!title || !(id || url)) return err('STORAGE_FAILED', '候选缺少标题和可核对的标识', '保留商品 ID 或来源链接');
      const imageUrl = productImageUrl(raw.image_url);
      items.push({ ...(imageUrl && { image_url: imageUrl }), id: id || null, title, url, price: currency ? price : null, currency,
        price_type: clean(raw.price_type, 48) || null, units_sold: number(raw.units_sold),
        ...(hostSupplied && {
          title_zh: clean(raw.title_zh, 180) || null, source_url: productUrl(raw.source_url),
          sales_basis: clean(raw.sales_basis, 120) || null,
          sales_is_estimate: typeof raw.sales_is_estimate === 'boolean' ? raw.sales_is_estimate : null,
        }),
        ...(platform === '1688' && provider === 'linkfox' && { supplier: clean(raw.supplier, 200) || null,
          minimumOrder: number(raw.minimumOrder), unit: clean(raw.unit, 32) || null, tiers: clean(raw.tiers, 500) || null }),
        spec: clean(raw.spec, 200) || null,
        ...(provider === 'retail_web' && { thumbnail: localThumbnail(raw.thumbnail) }),
        ...(provider === 'retail_csv' && {
          source: clean(raw.source, 120) || null, observed_at: clean(raw.observed_at, 10) || null,
          note: clean(raw.note, 500) || null,
        }) });
    }
    const budget = ['taobao_alliance', 'retail_csv'].includes(provider) ? number(input.budget) : null;
    const report = { id: reportId, provider, platform, market, query, tool, window, budget,
      imported_at: new Date().toISOString(), origin: provider === 'retail_web' ? 'web_capture' : direct ? 'direct_api'
        : { taobao_alliance: 'authorized_api', retail_csv: 'csv_import' }[provider] || 'host_supplied',
      ...((hostSupplied || provider === 'retail_web') && { request_id: requestId(input.request_id), coverage: clean(input.coverage, 400) || null, caveat: clean(input.caveat, 400) || null }),
      items };
    await analysis.set(`provider-research:${report.id}`, report);
    return ok(report);
  }

  async function list(provider, platform, requested, selectedId) {
    const records = await analysis.list('provider-research:');
    if (!records.ok) return records;
    return ok((records.data || []).map(({ value }) => value)
      .filter((report) => (!provider || report.provider === provider) && (!platform || report.platform === platform) &&
        (!requested || report.request_id === requested))
      .sort((a, b) => Number(b.id === selectedId) - Number(a.id === selectedId) || b.imported_at.localeCompare(a.imported_at)).slice(0, 30));
  }

  async function addDisplayDetails(reportId, details) {
    if (!requestId(reportId) || !Array.isArray(details) || !details.length || details.length > 50) {
      return err('STORAGE_FAILED', '报告或商品补充信息无效', '提交报告 ID 和对应商品 ID');
    }
    const key = `provider-research:${reportId}`;
    const found = await analysis.get(key);
    const report = found.data;
    if (!report || !['host_supplied', 'direct_api'].includes(report.origin)) {
      return err('STORAGE_FAILED', '找不到宿主回传报告', '核对报告 ID');
    }
    const byId = new Map(details.map((item) => [clean(item?.id, 120), item]));
    const existingIds = new Set(report.items.map((item) => item.id).filter(Boolean));
    if (byId.size !== details.length || [...byId.keys()].some((id) => !existingIds.has(id))) {
      return err('STORAGE_FAILED', '补充信息包含重复或不属于报告的商品', '按原始商品 ID 修改');
    }
    const items = report.items.map((item) => {
      const detail = byId.get(item.id);
      return detail ? {
        ...item,
        title_zh: clean(detail.title_zh, 180) || item.title_zh || null,
        source_url: productUrl(detail.source_url) || item.source_url || null,
      } : item;
    });
    const updated = { ...report, items };
    await analysis.set(key, updated);
    return ok(updated);
  }
  return { save, list, addDisplayDetails };
}
