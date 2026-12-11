/**
 * 第三方数据源调用账本（KV 方案 / P1）。边界：
 * - 只记调用次数、结果分类、HTTP 状态、耗时；不记 API Key、查询词全文、返回内容，不产出费用金额。
 * - 连续配额信号只生成「提示」与建议，绝不阻断调用、不自动重试、不自动切换数据源。
 * - 无第三方依赖，写入一次 set 即一次持久化；写操作在内部串行，避免并发读改写互相覆盖。
 */
const MAX_ENTRIES = 200;
const COOLDOWN_THRESHOLD = 3;
const COOLDOWN_MS = 60_000;

const LABELS = Object.freeze({
  linkfox: 'LinkFox',
  fastmoss: 'FastMoss',
  taobao_alliance: '淘宝联盟',
});

const QUOTA = /QUOTA|402|429|配额|额度|频繁/i;
const DENIED = /ACCESS_DENIED|401|403|拒绝访问|凭据|授权|密钥/i;

/** 数据区是否真的取到了东西：null / 空数组 / 空 items 都算空结果。 */
function hasData(data) {
  if (data == null) return false;
  if (Array.isArray(data)) return data.length > 0;
  if (Object.hasOwn(data, 'items')) {
    return Array.isArray(data.items) ? data.items.length > 0 : data.items != null;
  }
  return true;
}

/** 把一次调用结果归为账本分类；只看入参，不产生副作用。 */
export function classifyOutcome(result, httpStatus) {
  if (httpStatus === 402 || httpStatus === 429) return 'quota';
  if (httpStatus === 401 || httpStatus === 403) return 'denied';
  if (!result || result.ok === false) {
    const text = `${String(result?.code || '')} ${String(result?.message || '')}`;
    if (QUOTA.test(text)) return 'quota';
    if (DENIED.test(text)) return 'denied';
    return 'error';
  }
  return hasData(result.data) ? 'ok' : 'empty';
}

/**
 * @param {{get: () => Promise<any>, set: (v: any) => Promise<any>}} kv 复用现有仓储的 KV 适配器
 */
export function createUsageLedger({ get, set }) {
  // 串行写链：把「读 → 追加 → 写」当成一个不可分割的操作，避免并发调用基于同一旧快照追加、互相覆盖。
  let writeChain = Promise.resolve();

  function normalize(raw) {
    return {
      at: new Date().toISOString(),
      provider: typeof raw.provider === 'string' ? raw.provider : 'unknown',
      operation: typeof raw.operation === 'string' ? raw.operation : 'unknown',
      outcome: ['ok', 'empty', 'quota', 'denied', 'error'].includes(raw.outcome)
        ? raw.outcome : classifyOutcome(raw.result, raw.httpStatus),
      http_status: Number.isInteger(raw.httpStatus) ? raw.httpStatus : null,
      duration_ms: Number.isFinite(raw.ms) ? Math.max(0, Math.round(raw.ms)) : null,
    };
  }

  /** 记账：串行追加一条并截断到上限。失败静默吞掉，绝不影响发起查询的主流程。 */
  function observe(raw) {
    const task = writeChain.then(async () => {
      try {
        const entry = normalize(raw);
        const list = await get();
        const current = Array.isArray(list) ? list.filter((e) => e && typeof e === 'object') : [];
        const next = [...current, entry].slice(-MAX_ENTRIES);
        await set(next);
        return entry;
      } catch {
        return null;
      }
    });
    // 无论本条成功失败，链都继续往下走，不能因一次失败堵死后续记账。
    writeChain = task.catch(() => undefined);
    return task;
  }

  async function summary() {
    // 等排队中的写入落定，避免「刚记完就查」读到旧快照。
    await writeChain;
    let list;
    try { list = await get(); }
    catch { list = []; }
    const rows = Array.isArray(list) ? list.filter((e) => e && typeof e === 'object') : [];
    const providers = {};
    const now = Date.now();
    for (const [id, label] of Object.entries(LABELS)) {
      const subset = rows.filter((entry) => entry.provider === id);
      const counts = { total: subset.length, ok: 0, empty: 0, quota: 0, denied: 0, error: 0 };
      for (const entry of subset) if (Object.hasOwn(counts, entry.outcome)) counts[entry.outcome] += 1;
      let streak = 0;
      for (let i = subset.length - 1; i >= 0 && subset[i]?.outcome === 'quota'; i -= 1) streak += 1;
      const last = subset[subset.length - 1] || null;
      const lastMs = last?.at && Number.isFinite(Date.parse(last.at)) ? Date.parse(last.at) : null;
      const untilMs = streak >= COOLDOWN_THRESHOLD && lastMs != null ? lastMs + COOLDOWN_MS : null;
      // 只在建议等待期限内提示；过期后提示与冷却时间一起消失。
      const active = untilMs != null && now < untilMs;
      const coolingUntil = active ? new Date(untilMs).toISOString() : null;
      providers[id] = {
        label,
        ...counts,
        last_at: last?.at || null,
        streak_quota: streak,
        cooldown_until: coolingUntil,
        notice: active
          ? `${label}最近连续 ${streak} 次提示配额或频率不足，建议稍后再试或到服务商核对额度；本工具不会自动重试，也不会切换数据源。`
          : null,
      };
    }
    return {
      ok: true,
      data: {
        source: 'local_kv',
        scope: '只记录最近保留的第三方调用次数与配额信号；服务商未返回费用金额，工具不记录 API Key、查询词或返回内容。',
        thresholds: {
          cooldown_after: COOLDOWN_THRESHOLD,
          cooldown_ms: COOLDOWN_MS,
          keep_last: MAX_ENTRIES,
          note: '示例值，待确认',
        },
        providers,
        recent: rows.slice(-8).map(({ at, provider, operation, outcome, http_status }) =>
          ({ at, provider, operation, outcome, http_status })),
        generated_at: new Date().toISOString(),
      },
    };
  }

  return Object.freeze({ observe, summary });
}
