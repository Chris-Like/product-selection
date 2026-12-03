const markets = {
  taobao: ['CN'],
  '1688': ['CN'],
  pinduoduo: ['CN'],
  douyin: ['CN'],
  xiaohongshu: ['CN'],
  amazon: ['US', 'GB', 'DE', 'JP'],
  tiktok_shop: ['US', 'GB', 'DE', 'FR', 'IT', 'ES', 'JP', 'TH', 'ID', 'MY', 'SG', 'PH', 'VN', 'MX', 'BR'],
  ozon: ['RU'],
} as const;

export type AssistantPlatform = keyof typeof markets;
export type PlatformSelection = {
  [Platform in AssistantPlatform]: { platform: Platform; market: (typeof markets)[Platform][number] }
}[AssistantPlatform];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

function isPlatformSelection(value: unknown): value is PlatformSelection {
  if (!isObject(value) || typeof value.platform !== 'string' || typeof value.market !== 'string') return false;
  if (!Object.hasOwn(markets, value.platform)) return false;
  return (markets[value.platform as AssistantPlatform] as readonly string[]).includes(value.market);
}

export function parsePlatformSelection(value: unknown): PlatformSelection[] | null {
  if (!Array.isArray(value) || !value.length || value.length > Object.keys(markets).length || !value.every(isPlatformSelection)) return null;
  if (new Set(value.map(({ platform }) => platform)).size !== value.length) return null;
  return value;
}

export interface Recommendation {
  name: string;
  reason: string;
  check: string;
}

export type RecommendationStatus = 'ready' | 'needs_detail';

export function normalizeRecommendations(
  input: unknown,
  limit: number,
  conflicts: (name: string) => boolean,
): Recommendation[] {
  if (!Array.isArray(input) || limit < 1) return [];
  const rows: Recommendation[] = [];
  const seen = new Set<string>();
  for (const row of input) {
    if (!isObject(row) || !isText(row.name) || !isText(row.reason) || !isText(row.check)) continue;
    const name = row.name.trim().slice(0, 80);
    if (seen.has(name) || conflicts(name)) continue;
    seen.add(name);
    rows.push({ name, reason: row.reason.trim().slice(0, 200), check: row.check.trim().slice(0, 200) });
    if (rows.length === limit) break;
  }
  return rows;
}
