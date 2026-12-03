import { randomUUID } from 'node:crypto';
import { ok, err } from '../shared/result.ts';

const initial = { version: 0, preferences: [], instruction: { text: '', enabled: true }, surveyed: false };
const clean = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const invalid = (message) => err('STORAGE_FAILED', message, '检查个人中心中的选品设置后重试');

const excludesElectric = (p) => p.kind === 'exclude' && /^(?:排除|不做|避开)?\s*带电(?:商品|产品)?[。！!]?$/u.test(p.text);

export function selectionContext(profile = initial, overrides = {}, requirement = '') {
  overrides ||= {};
  const skipped = Array.isArray(overrides.skipIds) ? new Set(overrides.skipIds) : new Set();
  const instruction = profile.instruction || initial.instruction;
  const conflictOverrides = /(?:本轮|这次)\s*(?:只看|只找|只做|必须是)\s*带电/u.test(requirement)
    ? profile.preferences.filter((p) => p.status === 'confirmed' && p.enabled && excludesElectric(p) && !skipped.has(p.id)) : [];
  for (const preference of conflictOverrides) skipped.add(preference.id);
  return {
    profile_version: profile.version,
    preferences: profile.preferences.filter((p) => p.status === 'confirmed' && p.enabled && !skipped.has(p.id))
      .map(({ id, kind, text }) => ({ id, kind, text })),
    skipped_ids: profile.preferences.filter((p) => p.status === 'confirmed' && p.enabled && skipped.has(p.id)).map(({ id }) => id),
    instruction: overrides.instructionEnabled === false ? '' : typeof overrides.instructionText === 'string'
      ? clean(overrides.instructionText, 2000) : instruction.enabled ? instruction.text : '',
    instruction_overridden: typeof overrides.instructionText === 'string' || overrides.instructionEnabled === false,
    ...(conflictOverrides.length && { conflict_note: '本轮明确要求只看带电商品，已跳过长期带电排除偏好。' }),
  };
}

export function conflictsWithSelection(text, context) {
  if (/无电池|不带电|不含电池|非电动|无电款|battery-free|non-electric/i.test(text)) return false;
  return Boolean(/带电|电动|电池供电|插电|可充电|battery-powered|rechargeable|\belectric\b/i.test(text) &&
    context?.preferences?.some(excludesElectric));
}

const surveyOptions = {
  video: ['prioritize', '优先研究能通过短视频展示效果的商品'],
  samples: ['prioritize', '优先研究可少量打样、能验证或调整规格的商品'],
  small_stock: ['prioritize', '优先研究可小批量试卖的商品'],
  bundle: ['prioritize', '优先研究可通过配件或组合区分的商品'],
  no_electric: ['exclude', '排除带电产品'],
  easy_shipping: ['prioritize', '优先研究轻小、耐运输的商品'],
  simple_returns: ['prioritize', '优先研究规格清晰、售后容易处理的商品'],
  avoid_price_war: ['prioritize', '优先研究无需依赖低价同款竞争的商品'],
  replacement: ['prioritize', '优先研究维修替换件、补充耗材和适配配件'],
  underserved: ['prioritize', '优先研究特定人群有明确需求、通用款覆盖不足的商品'],
  underserved_by_brands: ['prioritize', '优先研究大品牌覆盖较少的细分规格'],
};

export function createSelectionProfiles(settings) {
  async function read() {
    const result = await settings.get();
    return result.ok ? ok(result.data.selection_profile || initial) : result;
  }

  async function update(command) {
    const current = await read();
    if (!current.ok) return current;
    const profile = current.data;
    if (command.expectedVersion !== profile.version) {
      return err('STALE_WRITE', '个人偏好已更新', '刷新设置后重新操作');
    }
    const pending = command.action === 'suggest';
    const next = { ...profile, version: profile.version + 1 };
    if (command.action === 'instruction') {
      next.instruction = { text: clean(command.text, 2000), enabled: command.enabled !== false };
    } else if (command.action === 'survey') {
      const selected = [...new Set(Array.isArray(command.answers) ? command.answers : [command.answer])];
      if (!selected.length || (selected.includes('unknown') && selected.length !== 1) ||
        selected.some((answer) => answer !== 'unknown' && !Object.hasOwn(surveyOptions, answer))) return invalid('未知的调研选项');
      const existing = new Set(profile.preferences.map(({ text }) => text));
      const suggestions = selected.filter((answer) => answer !== 'unknown')
        .map((answer) => surveyOptions[answer]).filter(([, text]) => !existing.has(text));
      if (profile.preferences.length + suggestions.length > 25) return invalid('最多保留 25 条选品偏好');
      next.preferences = [...profile.preferences, ...suggestions.map(([kind, text]) => ({
        id: randomUUID(), text, kind, enabled: false, status: 'pending', evidence: '使用调研：用户选择的选品取舍',
      }))];
      next.surveyed = true;
    } else if (['add', 'suggest', 'edit', 'remove'].includes(command.action)) {
      const existing = profile.preferences.find((p) => p.id === command.id);
      if (['edit', 'remove'].includes(command.action) && !existing) return invalid('找不到这条选品偏好');
      const text = clean(command.text, 200);
      if (command.action === 'remove') {
        next.preferences = profile.preferences.filter((p) => p.id !== command.id);
      } else {
        if (!text) return invalid('请输入偏好内容');
        if (!existing && profile.preferences.some((p) => p.text === text)) return ok(profile);
        if (!existing && profile.preferences.length >= 25) return invalid('最多保留 25 条选品偏好');
        const preference = {
          id: existing?.id || randomUUID(), text, kind: command.kind === 'exclude' ? 'exclude' : 'prioritize',
          enabled: !pending && command.enabled !== false, status: pending ? 'pending' : 'confirmed',
          evidence: existing?.evidence || (command.action === 'suggest' ? clean(command.evidence, 200) : '本人添加'),
        };
        if (command.action === 'suggest' && !preference.evidence) return invalid('AI 建议缺少明确依据');
        next.preferences = existing
          ? profile.preferences.map((p) => p.id === existing.id ? preference : p)
          : [...profile.preferences, preference];
      }
    } else return invalid('未知的偏好操作');
    const saved = await settings.patch({ selection_profile: next });
    return saved.ok ? ok(next) : saved;
  }
  return { read, update };
}
