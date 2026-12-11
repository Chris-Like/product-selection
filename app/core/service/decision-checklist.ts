import { randomUUID } from 'node:crypto';
import { ok, err } from '../shared/result.ts';
import { decisionRequestSignature, decisionScope, evaluateDecision, readTargetEvidence, visibleDecisionTasks } from './decision-layer.ts';
import { approvedDecisionPolicy } from './decision-policy.ts';
import { defaultDecisionSettings, policyForSettings } from './decision-settings.ts';

const clean = (value, cap) => typeof value === 'string' ? value.trim().slice(0, cap) : '';
const unknown = (text) => err('STORAGE_FAILED', text, '检查核对清单后重试');
const costFields = ['quote', 'minimum_order', 'sample_fee', 'lead_time', 'shipping', 'packaging', 'platform_fee', 'return_loss', 'sample_outlay'];
const recordFields = ['buyer', 'trigger', 'alternative', 'gap', 'next_action', 'stop_condition',
  'target_price', 'sample_budget', 'first_order_limit', 'decision_reason', ...costFields];

const candidateFields = ['spec', 'retail_price', 'supplier_url', 'supplier_quote', 'minimum_order', 'sample_fee', 'shipping', 'sample_result', 'stop_condition'];
const planFields = ['retail', 'inquiry', 'sample', 'stop', 'buyer', 'trigger', 'alternative', 'gap'];

function localPlan(source) {
  const stand = /支架|增高架/u.test(source.keyword || source.title || '');
  const specs = stand ? '底座尺寸、适配范围、承重、防滑结构和配件' : '尺寸、材质、套装内容和实际适配范围';
  return {
    buyer: stand ? '用笔记本办公、桌面较浅或需要外接键盘的用户。'
      : `正在寻找「${clean(source.keyword || source.title, 60)}」来解决日常使用问题的用户。优先访谈近期实际选购过这类商品的人。`,
    trigger: stand ? '换到较浅的办公桌，或者开始长时间使用笔记本、需要把屏幕抬高时。'
      : '现有商品损坏、使用条件变化，或反复遇到同一不便时。可询问最近一次实际购买的具体触发事件。',
    alternative: stand ? '用书本临时垫高、使用现有通用支架，或接外置显示器。'
      : '继续使用现有物品、临时替代方案，或购买同类通用款。先核对用户实际选过哪一种。',
    gap: stand ? '浅桌面下，常见款可能占地大或不稳。可对比底座深度、防滑及适配实测。'
      : '通用款可能难以同时满足适配、使用和维护要求。先找重复反馈，再核对现有替代款有没有解决。',
    retail: `在商品原页选中实际销售 SKU，记录${specs}及该选项售价。`,
    inquiry: `你好，请提供对应 SKU 的${specs}，以及样品价、阶梯单价、起订量、发货地和送达运费。`,
    sample: stand ? '放在目标桌面测试适配，分别验证承重、防滑及晃动；有铰链时反复调节并检查锁止。'
      : '核对样品与对应 SKU 的尺寸、材质和包装，按预期使用场景实测并记录异常。',
    stop: stand ? '实际 SKU 不适配、承重无依据、样品明显晃动或锁止失效时，暂停该候选。'
      : '关键规格无法确认、报价对应不同 SKU，或样品无法完成核心用途时，暂停该候选。',
  };
}

export function createDecisionChecklist(analysis, snapshots, runs, counterexample?, decisionPolicy?, readDecisionSettings?) {
  const policy = approvedDecisionPolicy(decisionPolicy);
  async function policies() {
    if (policy) return { formal: policy, draft: null };
    const result = readDecisionSettings ? await readDecisionSettings() : ok(defaultDecisionSettings);
    if (!result.ok) throw new Error('无法读取判定口径');
    const draft = policyForSettings(result.data);
    return { formal: result.data.enabledAt ? approvedDecisionPolicy(draft) : null, draft };
  }
  function persistChecklist(record, expectedVersion) {
    return analysis.saveChecklist
      ? analysis.saveChecklist(record.id, expectedVersion, record)
      : analysis.set(`decision-checklist:${record.id}`, record);
  }
  async function falsification(batchId) {
    if (!counterexample || /^(retail-import|provider-report):/u.test(batchId) || (await runs.find(batchId)).data?.deleted_at) return null;
    const result = await counterexample(batchId);
    if (!result.ok) return null;
    const { falsifier, assessment, observations } = result.data;
    const status = !falsifier ? 'no_falsifier' : assessment?.status === 'supported' ? 'supported' : 'insufficient';
    const evidence = status === 'supported' ? observations.filter(({ id }) => assessment.observation_ids.includes(id)) : [];
    return { batchId, status, falsifier, evidence, stop_draft: status === 'supported'
      ? { text: falsifier.text, source: 'local_template', is_estimate: true } : null };
  }
  async function observation(ref) {
    const reportRef = /^(retail-import|provider-report):(.+)$/u.exec(ref.batchId);
    if (reportRef) {
      const [, kind, reportId] = reportRef;
      const report = (await analysis.get(`provider-research:${reportId}`)).data;
      const allowed = kind === 'retail-import' ? report?.provider === 'retail_csv'
        : ['linkfox', 'fastmoss', 'retail_web', 'taobao_alliance'].includes(report?.provider);
      if (!allowed || !/^item:[1-9]\d*$/u.test(ref.snapshotId)) return null;
      const item = report.items[Number(ref.snapshotId.slice(5)) - 1];
      if (!item?.url) return null;
      return { title: item.title, keyword: report.query, url: item.url, site: report.platform,
        thumbnail: item.thumbnail, image_url: item.image_url,
        price: item.price, currency: item.currency, priceType: item.price_type, spec: item.spec,
        observedAt: item.observed_at || report.window, source: report.tool,
        ...(kind === 'provider-report' && { shop: item.supplier, minimumOrder: item.minimumOrder, unit: item.unit, tiers: item.tiers }) };
    }
    const run = (await runs.find(ref.batchId)).data;
    if (run?.deleted_at) return null;
    const rows = (await snapshots.findByBatch(ref.batchId)).data || [];
    const row = rows.find((item) => item.snapshot_id === ref.snapshotId && item.record_status === 'stored');
    if (!row) return null;
    const keyword = run?.plan_units?.find((unit) => unit.query_id === row.query_id)?.keyword;
    return { title: row.title, keyword, url: row.source_url, shop: row.shop_name || row.shop, site: row.site_id || row.channel || row.platform,
      thumbnail: row.thumbnail, image_url: row.image_url,
      price: row.price, priceType: row.price_type, pageKind: row.page_kind, spec: row.spec, observedAt: row.as_of };
  }

  async function withEvidence(record) {
    const batches = [...new Set([record.batch_id, ...(record.candidates || []).map(({ batchId }) => batchId)].filter(Boolean))];
    const { formal, draft } = await policies();
    const config = draft || formal;
    const latest = record.decision_layer?.snapshots.at(-1);
    const stale = latest && (latest.policy_version !== (formal?.version || 'pending-approval-v1')
      || (latest.preview_version ?? null) !== (draft?.version ?? null)
      || (latest.policy_enabled_at ?? null) !== (formal?.approvedAt ?? null));
    return { ...record, decision_stale: Boolean(stale),
      decision_tasks: record.decision_layer && !stale ? visibleDecisionTasks(record.decision_layer) : [],
      ...(config && { decision_policy: { version: config.version, margin: config.margin, evidence: config.evidence, enabled: Boolean(formal) } }),
      falsifications: (await Promise.all(batches.map(falsification))).filter(Boolean),
      candidates: await Promise.all((record.candidates || []).map(async (item) => {
      const source = await observation(item);
      return { ...item, observation: source, sourcing: source ? (await analysis.get(sourcingKey(item))).data : null,
        auditPlan: source ? (await analysis.get(auditKey(item))).data : null };
    })) };
  }

  function sourcingKey({ batchId, snapshotId }) {
    return `sourcing:1688:${JSON.stringify([batchId, snapshotId])}`;
  }
  function auditKey({ batchId, snapshotId }) {
    return `checklist-audit:${JSON.stringify([batchId, snapshotId])}`;
  }

  async function suggestAudit(input, generate) {
    const submitted = input?.candidates;
    const title = clean(input?.title, 160);
    if (!Array.isArray(submitted) || submitted.length > 3 || (!submitted.length && !title)) return unknown('请选择候选商品或填写商品方向');
    const refs = submitted.map((row) => ({ batchId: clean(row?.batchId, 180), snapshotId: clean(row?.snapshotId, 180) }));
    if (refs.some((ref) => !ref.batchId || !ref.snapshotId) || new Set(refs.map((ref) => ref.snapshotId)).size !== refs.length) {
      return unknown('候选商品无效或重复');
    }
    const sources = (await Promise.all(refs.map(async (ref) => ({
      ...ref, observation: await observation(ref), sourcing: (await analysis.get(sourcingKey(ref))).data,
    })))).filter((row) => row.observation);
    if (!sources.length && !refs.length) sources.push({ snapshotId: 'direction', observation: { title } });
    if (!sources.length) return unknown('没有可核对的候选观察');
    let generated;
    let reason = '当前未启用 Codex 核验';
    if (generate) {
      try {
        generated = await generate(sources.map(({ snapshotId, observation, sourcing }) => ({
          snapshotId, observation, sourcing: sourcing && { queriedAt: sourcing.queriedAt, keyword: sourcing.keyword, count: sourcing.items.length },
        })));
        reason = 'AI 返回的建议不完整';
      } catch {
        reason = 'Codex 本轮未返回建议';
      }
    }
    const results = [];
    for (const source of sources) {
      const match = Array.isArray(generated?.plans) && generated.plans.find((row) => row?.snapshotId === source.snapshotId);
      const fields = match && Object.fromEntries(planFields.map((key) => [key, clean(match[key], 360)]));
      const ai = fields && planFields.every((key) => fields[key]);
      const plan = { ...(ai ? fields : localPlan(source.observation)), source: ai ? 'codex' : 'local',
        reason: ai ? null : reason, generatedAt: new Date().toISOString() };
      if (source.batchId) await analysis.set(auditKey(source), plan);
      results.push({ snapshotId: source.snapshotId, plan });
    }
    return ok(results);
  }

  const inFlight = new Map();
  async function auditRetail(input, fetchDetail?) {
    const ref = { batchId: clean(input.batchId, 180), snapshotId: clean(input.snapshotId, 180) };
    if (!ref.batchId || !ref.snapshotId) return unknown('请选择可查看的商品观察');
    const source = await observation(ref);
    if (!source) return unknown('原观察不可见，请从商品明细重新选择');
    const searchCard = source.site === 'taobao' && source.pageKind === 'PG-2';
    let detail;
    if (input.fetchDetail === true && fetchDetail && ['taobao', 'tmall'].includes(source.site) && source.url) {
      try { detail = await fetchDetail(source.url); }
      catch { detail = { message: '商品原页暂不可读取，已保留现有字段。' }; }
    }
    return ok({ source, detail, priceBasis: searchCard ? '淘宝搜索页展示价（整数部分）' : source.priceType || '采集展示价',
      pending: [...(!source.spec ? ['实际商品规格'] : []), '同规格零售价'] });
  }

  async function source1688(input, search, detail) {
    const ref = { batchId: clean(input.batchId, 180), snapshotId: clean(input.snapshotId, 180) };
    if (!ref.batchId || !ref.snapshotId) return unknown('请选择可查看的商品观察');
    const source = await observation(ref);
    if (!source) return unknown('原观察不可见，请从商品明细重新选择');
    const base = source.keyword || source.title || '';
    const spec = clean(input.verifiedSpec, 24) || clean(source.spec, 24);
    const keyword = [clean(base, spec ? 49 - spec.length : 50), spec].filter(Boolean).join(' ');
    if (!keyword) return unknown('商品缺少可用于找货的检索词');
    const key = sourcingKey(ref);
    if (inFlight.has(key)) return inFlight.get(key);
    const work = (async () => {
      const result = await search(keyword);
      if (!result.ok) return result;
      const data = result.data;
      const lead = input.includeDetail === true && detail && data.items.find((item) => /^[1-9]\d{0,49}$/u.test(item.id || ''));
      if (lead) {
        const found = await detail(lead.id);
        if (found.ok) data.detail = found.data;
        else data.detailError = found.message;
      }
      await analysis.set(key, data);
      return ok(data);
    })().finally(() => inFlight.delete(key));
    inFlight.set(key, work);
    return work;
  }

  async function list() {
    const result = await analysis.list('decision-checklist:');
    if (!result.ok) return result;
    const records = result.data.map(({ value }) => value).filter((record) => !record.deleted_at).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return ok(await Promise.all(records.map(withEvidence)));
  }

  async function remove(input = {}) {
    const id = clean(input.id, 64);
    const key = `decision-checklist:${id}`;
    const record = (await analysis.get(key)).data;
    if (!record || record.deleted_at || record.version !== input.expectedVersion) {
      return err('STALE_WRITE', '清单已变化或已删除', '刷新后查看最新记录');
    }
    return persistChecklist({ ...record, version: record.version + 1, deleted_at: new Date().toISOString() }, record.version);
  }

  async function save(input = {}) {
    const title = clean(input.title, 160);
    if (!title || !['', 'tiktok_shop', 'amazon', 'ozon', 'taobao'].includes(input.platform)) return unknown('请填写方向并核对目标平台');
    const id = input.id || randomUUID();
    if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return unknown('清单标识无效');
    const key = `decision-checklist:${id}`;
    const existing = (await analysis.get(key)).data;
    if (existing?.deleted_at || (existing?.version || 0) !== input.expectedVersion || (input.id && !existing)) {
      return err('STALE_WRITE', '清单已变化', '刷新后查看最新记录');
    }
    const market = clean(input.market, 32).toUpperCase();
    const reportId = clean(input.reportId, 64);
    const report = reportId ? (await analysis.get(`provider-research:${reportId}`)).data : null;
    if (reportId && !report) return unknown('找不到所选调研报告');
    const matches = report && market && report.platform === input.platform && clean(report.market, 32).toUpperCase() === market;
    const submitted = input.candidates ?? existing?.candidates ?? [];
    if (!Array.isArray(submitted) || submitted.length > 3) return unknown('每份清单最多对照 3 个候选');
    const ids = new Set();
    const candidates = [];
    for (const item of submitted) {
      const batchId = clean(item?.batchId, 180);
      const snapshotId = clean(item?.snapshotId, 180);
      if (!batchId || !snapshotId || ids.has(snapshotId)) return unknown('候选商品无效或重复');
      ids.add(snapshotId);
      const ref = { batchId, snapshotId };
      const known = existing?.candidates?.some((row) => row.batchId === batchId && row.snapshotId === snapshotId);
      if (!known && !(await observation(ref))) return unknown('有候选商品已无法查看，请返回商品明细重新选择');
      candidates.push({ ...ref, fields: Object.fromEntries(candidateFields.map((key) => [key, clean(item.fields?.[key], 500)])) });
    }
    const batchId = clean(input.batchId ?? existing?.batch_id, 180);
    if (batchId && batchId !== existing?.batch_id && !(await falsification(batchId))) return unknown('找不到可关联的采集计划');
    const evidenceBatches = new Set([batchId, ...candidates.map((candidate) => candidate.batchId)].filter(Boolean));
    const dismissed = input.dismissedStopDrafts ?? existing?.dismissed_stop_drafts;
    if (dismissed != null && !Array.isArray(dismissed)) return unknown('停止条件草稿状态无效');
    const dismissedStopDrafts = [...new Set((dismissed || []).filter((id) => evidenceBatches.has(id)))];
    const requestedSession = clean(input.assistantSessionId, 180);
    const assistantSessionId = existing?.assistant_session_id || (!existing && requestedSession &&
      (await analysis.get(`session:${requestedSession}`)).data?.session_id === requestedSession ? requestedSession : undefined);
    const decision = ['investigate', 'sample', 'pause', 'abandon'].includes(input.decision) ? input.decision : null;
    const record = {
      ...(assistantSessionId && { assistant_session_id: assistantSessionId }),
      id, version: (existing?.version || 0) + 1, title, platform: input.platform, market,
      ...(batchId && { batch_id: batchId }),
      ...(dismissedStopDrafts.length && { dismissed_stop_drafts: dismissedStopDrafts }),
      fields: Object.fromEntries(recordFields.map((field) => [field, clean(input.fields?.[field], 500)])),
      source_note: clean(input.sourceNote, 1000), candidates,
      report: report ? { id: report.id, platform: report.platform, market: report.market, tool: report.tool, window: report.window,
        sales_signal: report.items?.some((item) => Number.isFinite(item.units_sold) && item.units_sold > 0 && item.sales_basis),
        scope: matches ? 'target_market' : 'reference' } : null,
      demand: matches ? 'target_market_signal' : 'pending',
      decision,
      updated_at: new Date().toISOString(),
    };
    // B 方案：首次保存决定即建层留痕；无决定值（只存方向/字段）不建层，避免空时间线。
    // 首次建层只写决定事件——门禁快照是方向评估的产物，留到 updateDecisionLayer 再生成，不在此处伪造。
    // 已有层沿用原语义：仅判定或依据（理由/下一步/放弃条件）变化才追加，重复保存不新增。
    if (!existing?.decision_layer) {
      if (decision) record.decision_layer = {
        scope_revision: 1, evidence: [], snapshots: [], tasks: {},
        decisions: [{ value: record.decision, recorded_at: record.updated_at, scope_revision: 1, gate_revision: null,
          reason: record.fields.decision_reason, next_action: record.fields.next_action, stop_condition: record.fields.stop_condition }],
      };
    } else {
      const layer = existing.decision_layer;
      const scopeChanged = decisionScope(existing) !== decisionScope(record);
      const scoped = scopeChanged ? { ...layer, scope_revision: layer.scope_revision + 1, tasks: {},
        task_history: [...(layer.task_history || []), { scope_revision: layer.scope_revision, tasks: layer.tasks }] } : layer;
      const decisionEvents = layer.decisions || [];
      const decisionChanged = existing.decision !== record.decision
        || ['decision_reason', 'next_action', 'stop_condition'].some((field) => existing.fields?.[field] !== record.fields[field]);
      const { formal, draft } = await policies();
      record.decision_layer = evaluateDecision(record, {
        ...scoped, decisions: decisionChanged ? [...decisionEvents, {
          value: record.decision, recorded_at: record.updated_at, scope_revision: scoped.scope_revision,
          gate_revision: scopeChanged ? null : layer.snapshots.at(-1)?.revision ?? null,
          reason: record.fields.decision_reason, next_action: record.fields.next_action, stop_condition: record.fields.stop_condition,
        }] : decisionEvents,
      }, record.updated_at, formal, draft);
    }
    const written = await persistChecklist(record, input.expectedVersion);
    if (!written.ok) return written;
    return ok(await withEvidence(record));
  }

  async function updateDecisionLayer(input) {
    if (typeof input.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(input.id)) return unknown('清单标识无效');
    const key = `decision-checklist:${input.id}`;
    const record = (await analysis.get(key)).data;
    if (record?.deleted_at) return err('STALE_WRITE', '清单已删除', '刷新后查看最新记录');
    const requestId = input.requestId || input.commandId;
    if (requestId != null && (typeof requestId !== 'string' || requestId.length > 160)) return unknown('请求标识无效');
    const signature = decisionRequestSignature(input);
    const processed = record?.decision_layer?.processed_commands || [];
    const replay = requestId && processed.find(({ id }) => id === requestId);
    if (replay) return replay.signature === signature ? ok(await withEvidence(record)) : unknown('同一个请求标识对应了不同的操作');
    if (!record || record.version !== input.expectedVersion) return err('STALE_WRITE', '清单已变化', '刷新后查看最新记录');
    const now = new Date().toISOString();
    const base = record.decision_layer || { scope_revision: 1, evidence: [], snapshots: [], decisions: [], tasks: {} };
    let layer = base;
    if (input.operation === 'set_scope') {
      if (!record.platform || !record.market) return unknown('请先保存目标平台与市场');
      const subject = { sku: clean(input.subject?.sku, 300), keyword: clean(input.subject?.keyword, 300),
        search_basis: clean(input.subject?.searchBasis, 300) };
      if (!subject.keyword || !subject.search_basis) return unknown('请填写代表关键词和搜索口径');
      if (JSON.stringify(subject) !== JSON.stringify(layer.subject)) {
        layer = { ...layer, subject };
        if (base.subject || base.evidence.length) layer = { ...layer, scope_revision: layer.scope_revision + 1, tasks: {},
          task_history: [...(layer.task_history || []), { scope_revision: base.scope_revision, tasks: base.tasks }] };
      }
    } else if (input.operation === 'add') {
      const evidence = readTargetEvidence(input.evidence, record, layer.scope_revision, randomUUID(), now);
      if (!evidence) return unknown('证据未保存，请核对来源、日期、评估对象和必填指标；月搜索量须来自完整月份的授权导出');
      layer = { ...layer, evidence: [...layer.evidence, evidence] };
    } else if (input.operation === 'withdraw') {
      const row = layer.evidence.find(({ id }) => id === input.evidenceId);
      if (!row || row.withdrawn_at || row.scope_revision !== layer.scope_revision) return unknown('找不到当前范围内的有效证据');
      layer = { ...layer, evidence: layer.evidence.map((item) => item === row ? { ...row, withdrawn_at: now } : item) };
    } else if (input.operation === 'task') {
      const previous = Object.hasOwn(layer.tasks, input.gateId) && layer.tasks[input.gateId];
      if (!previous || !visibleDecisionTasks(layer).some(([id]) => id === input.gateId)) return unknown('找不到当前验证任务');
      const events = previous.events || [];
      if (['adopted', 'skipped'].includes(input.state) && previous.adoption === 'proposed') {
        layer = { ...layer, tasks: { ...layer.tasks, [input.gateId]: { ...previous, adoption: input.state,
          events: [...events, { axis: 'adoption', state: input.state, at: now }] } } };
      } else if (previous.adoption === 'adopted' && previous.execution !== 'done' && input.state !== previous.execution
        && ['in_progress', 'done', 'blocked'].includes(input.state)) {
        layer = { ...layer, tasks: { ...layer.tasks, [input.gateId]: { ...previous, execution: input.state,
          events: [...events, { axis: 'execution', state: input.state, at: now }] } } };
      } else return unknown('任务状态已变化');
    } else if (input.operation !== 'evaluate') return unknown('评估操作无效');
    const { formal, draft } = await policies();
    const evaluated = evaluateDecision(record, layer, now, formal, draft);
    if (evaluated === base) return ok(await withEvidence(record));
    const updated = { ...record, decision_layer: { ...evaluated, processed_commands: requestId
      ? [...processed, { id: requestId, signature }].slice(-128) : processed },
      version: record.version + 1, updated_at: now };
    const written = await persistChecklist(updated, input.expectedVersion);
    if (!written.ok) return written;
    return ok(await withEvidence(updated));
  }
  return { list, save, remove, updateDecisionLayer, source1688, auditRetail, suggestAudit, falsification };
}
