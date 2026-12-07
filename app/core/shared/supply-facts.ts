const salesLabels = ['<50', '50–499', '500–1999', '2000+', 'unparsed'] as const;
const priceLabels = ['≤20', '>20–50', '>50–100', '>100–200', '>200'];

export function salesBandLevel(input: unknown): typeof salesLabels[number] {
  if (typeof input !== 'string') return 'unparsed';
  // 仅「人付款」经 B0 实测，其余后缀为容错兼容。
  // 输出始终是页面展示值分档，非真实成交。
  const match = input.normalize('NFKC').trim().match(/^(?:已售\s*)?(\d+(?:\.\d+)?)\s*([万千kKwW]?)\s*\+?\s*(?:人付款|人购买|人已买|件|单|sold)?$/iu);
  if (!match) return 'unparsed';
  const units: Record<string, number> = { 万: 10000, w: 10000, 千: 1000, k: 1000 };
  const threshold = Number(match[1]) * (units[match[2].toLowerCase()] ?? 1);
  if (!Number.isFinite(threshold)) return 'unparsed';
  return threshold < 50 ? '<50' : threshold < 500 ? '50–499' : threshold < 2000 ? '500–1999' : '2000+';
}

export function tokenize(title: string): string[] {
  return Array.from(wordSegmenter.segment(title.normalize('NFKC').toLowerCase()))
    .filter(({ isWordLike, segment }) => isWordLike && /\p{L}/u.test(segment))
    .map(({ segment }) => segment);
}

const wordSegmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const fields = ['title', 'shop', 'price', 'price_type', 'sales_display_band', 'review_count', 'spec'] as const;
type Observation = Partial<Record<typeof fields[number], unknown>>;
const available = (value: unknown) => value != null && (typeof value !== 'string' || Boolean(value.trim()) && value.trim() !== '未获取');

export function supplyFacts<T extends Observation>(rows: T[], displayPrice: (row: T) => number | null) {
  const shops = new Map<string, number>();
  const words = new Map<string, number>();
  const priceCounts = priceLabels.map(() => 0);
  const salesCounts = salesLabels.map(() => 0);
  let unattributed = 0;
  const increment = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) || 0) + 1);
  const top = (counts: Map<string, number>) => [...counts].sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1)).slice(0, 10);
  for (const row of rows) {
    if (typeof row.shop === 'string' && available(row.shop)) increment(shops, row.shop.trim());
    else unattributed += 1;
    if (typeof row.title === 'string' && available(row.title)) {
      for (const word of new Set(tokenize(row.title))) increment(words, word);
    }
    const price = displayPrice(row);
    if (price !== null && Number.isFinite(price)) priceCounts[price <= 20 ? 0 : price <= 50 ? 1 : price <= 100 ? 2 : price <= 200 ? 3 : 4] += 1;
    salesCounts[salesLabels.indexOf(salesBandLevel(row.sales_display_band))] += 1;
  }
  const field_availability = fields.map((field) => {
    const count = field === 'price'
      ? priceCounts.reduce((total, count) => total + count, 0)
      : rows.filter((row) => available(row[field])).length;
    return { field, count, total: rows.length, rate: rows.length ? count / rows.length : null };
  });
  return {
    shop_concentration: { top: top(shops).map(([shop, count]) => ({ shop, count, share: count / rows.length })), unattributed },
    title_token_frequency: top(words).map(([token, count]) => ({ token, count })),
    price_bands: priceLabels.map((band, i) => ({ band, count: priceCounts[i] })),
    sales_band_distribution: salesLabels.map((band, i) => ({ band, count: salesCounts[i] })),
    field_availability,
    missing_fields: field_availability.filter(({ count, total }) => count < total).map(({ field }) => field),
  };
}

// 仅在已知品类词有明确前缀时尝试去掉限定词。
export function deriveControlQuery(query: string, candidates: readonly string[] = []): string | null {
  if (!candidates.length) return null;
  const text = query.normalize('NFKC').trim();
  const core = candidates.map((candidate) => candidate.normalize('NFKC').trim())
    .filter(Boolean).sort((a, b) => b.length - a.length).find((candidate) => text.endsWith(candidate));
  if (!core || text === core) return null;
  const prefix = text.slice(0, -core.length);
  return [...wordSegmenter.segment(prefix)].some(({ isWordLike }) => isWordLike) ? core : null;
}
