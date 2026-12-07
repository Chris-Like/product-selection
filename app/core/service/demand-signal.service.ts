import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { err, ok } from '../shared/result.ts';

const WEAK_SIGNAL_THRESHOLD = 3;
const MAX_CLUES = 30;
const grades = new Set(['secondhand_relay', 'firsthand_unverified']);
const privateText = /[\w.+-]+@[\w.-]+\.[\p{L}]{2,}|(?:\+?86[\s-]*)?1[3-9](?:[\s-]*\d){9}|(?:用户名|微信号|手机号|联系电话|住址|身份证号)\s*[:：]|(?<!\w)@[\p{L}\p{N}_.-]+/iu;

function shortText(value: unknown, max: number) {
  if (typeof value !== 'string') return null;
  const text = value.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  return text && text.length <= max && !privateText.test(text) ? text : null;
}

function publicSource(value: unknown) {
  if (typeof value !== 'string' || value.length > 1500) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/u, '');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
      !host.includes('.') || isIP(host) || /\.(?:local|internal|localhost|test|invalid|onion)$/u.test(host)) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_.+|spm|fbclid|gclid)$/iu.test(key)) url.searchParams.delete(key);
      else if (/(?:email|phone|mobile|token|session|cookie|password|user(?:id|name)?|openid|account)/iu.test(key)) return null;
    }
    if (privateText.test(decodeURIComponent(url.pathname + url.search))) return null;
    url.searchParams.sort();
    return url.href;
  } catch {
    return null;
  }
}

function date(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T[\d:.+-]+Z?)?$/u.test(value) || !Number.isFinite(Date.parse(value))) return null;
  return value;
}

const invalid = (message: string) => err('STORAGE_FAILED', message, '核对公开来源、搜索词和去标识化说明后再提交');

export function createDemandSignalService(analysis) {
  async function save(input = {}) {
    const query = shortText(input.query, 160);
    const asOf = date(input.as_of);
    const searches = Array.isArray(input.search_queries) ? input.search_queries.map((entry) => shortText(entry, 160)) : [];
    const promptVersion = shortText(input.prompt_version, 80);
    const modelTag = shortText(input.model_tag, 80);
    if (!query || !asOf || !promptVersion || !modelTag || searches.length < 2 || searches.length > 3 ||
      searches.some((entry) => !entry) || new Set(searches).size !== searches.length) {
      return invalid('请填写研究方向、检索日期、2 至 3 组不同的搜索词及宿主标记');
    }
    const excluded = input.excluded_count ?? 0;
    if (!Number.isSafeInteger(excluded) || excluded < 0 || !Array.isArray(input.clues) || input.clues.length > MAX_CLUES) {
      return invalid('线索或导购排除数量无效');
    }
    const clues = [];
    const seenSources = new Set();
    const seenTexts = new Set();
    let excludedCount = excluded;
    let secondhandCount = 0;
    for (const clue of input.clues) {
      if (clue?.evidence_grade === 'advertorial') { excludedCount += 1; continue; }
      if (!grades.has(clue?.evidence_grade)) return invalid('线索的证据等级无效');
      const text = shortText(clue.text, 180);
      const sourceUrl = publicSource(clue.source_url);
      const relayNote = shortText(clue.relay_note, 120);
      const observedAt = clue.as_of === undefined ? asOf : date(clue.as_of);
      if (!text || !sourceUrl || !relayNote || !observedAt) return invalid('线索缺少可引用的公开来源，或含有需移除的个人信息');
      if (clue.evidence_grade === 'secondhand_relay') {
        const sourceKey = sourceUrl.replace(/^https?:\/\/(?:www\.)?/iu, '').replace(/\/$/u, '');
        const textKey = text.toLowerCase().replace(/[\p{P}\s]/gu, '');
        if (seenSources.has(sourceKey) || seenTexts.has(textKey)) continue;
        seenSources.add(sourceKey);
        seenTexts.add(textKey);
        secondhandCount += 1;
      }
      clues.push({ text, source_url: sourceUrl, relay_note: relayNote, evidence_grade: clue.evidence_grade, as_of: observedAt });
    }
    if (!Number.isSafeInteger(excludedCount)) return invalid('导购排除数量无效');
    const id = randomUUID();
    const record = {
      id, query, as_of: asOf, search_queries: searches, source: 'public_web_search', is_estimate: true,
      clues, excluded_count: excludedCount, prompt_version: promptVersion, model_tag: modelTag,
      verdict: secondhandCount >= WEAK_SIGNAL_THRESHOLD ? 'weak_signal' : secondhandCount ? 'insufficient' : 'none',
    };
    const saved = await analysis.set(`demand-signal:${id}`, record);
    return saved.ok ? ok(record) : saved;
  }

  async function list() {
    const result = await analysis.list('demand-signal:');
    return result.ok ? ok(result.data.map(({ value }) => value).sort((a, b) => Date.parse(b.as_of) - Date.parse(a.as_of))) : result;
  }

  return { save, list };
}
