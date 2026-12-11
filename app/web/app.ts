/**
 * 页面逻辑：零构建、零依赖；动态文本一律走 lib/render.js 的 el / renderCell。
 * 工作台按任务、结果、数据源和配置切换视图。轮次和助手需求卡可直接打开。
 */
import { el, renderCell, clearNode, renderSupplyFacts, productThumbnail, priceTiers } from './lib/render.js';
import { renderDecisionSettings } from './lib/decision-settings.js';
import { createResultChart } from './lib/result-chart.js';
import { renderSelectionProfile } from './lib/selection-profile.js';
import { renderSavedChecklists, renderChecklists, counterexampleEditor } from './lib/checklists.js';
import { confirmRemoval } from './lib/confirm-removal.js';

const $ = (id) => document.getElementById(id);
/** 从 :root 读取设计 token，供 ECharts 图色使用（fallback 为规范色值）。 */
const cssVar = (name, fallback) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
let counterView = false;
// W1 核对判断屏：视图切换与本地筛选（都不改后端数据，只切显示）
let resultView: 'cards' | 'table' = 'cards';
let gapOnly = false;
let focusBatchId: string | null = null;
let focusRequest = 0; // W1 修复：关注点请求序号，切视图/切轮次时作废旧响应，防竞态
let pollTimer = null;
let badgeTimer = null;
let currentScope = 'latest';
// D：按轮次保存查看状态（筛选/勾选/视图/页码），切走再回来时还原。只影响显示，不动数据。
const scopeViewState = new Map();
let runsCache = [];
let resultRuns = [];
let authStatesCache = {};
let authPollTimer = null;
let sessionToken = '';
let analysisMode = 'agent_assisted';
let activePlan = null;
let pendingDraft = null;
let savedProfessionalDraft = null;
let savedProfessionalPlanId = null;
let draftEdited = false;
let captureSubmitting = false;
let captureRunning = false;
let displayedTask = '';
let factsRequest = 0;
let resultRequest = 0;
let evidenceFilter = null;
let resultRows = [];
// B：钉住对照——冻结某一轮的只读快照；facts 缓存供钉住时取方向分布，均为已加载的真实数据。
const PIN_STORAGE_KEY = 'auto-pick-pinned-round';
/** 刷新后自动恢复：钉住态落本地；展开态只在内存，刷新后默认收起（同轮时主区就是它，默认即最优）。 */
function savePinnedState() {
  try {
    if (pinnedSnapshot) localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(pinnedSnapshot));
    else localStorage.removeItem(PIN_STORAGE_KEY);
  } catch { /* 本地存储不可用时退化为内存态，不阻断对照 */ }
}
function restorePinnedState() {
  try {
    const p = JSON.parse(localStorage.getItem(PIN_STORAGE_KEY) || 'null');
    if (!p || typeof p.batch !== 'string' || typeof p.total !== 'number') return null;
    // 兼容旧快照（无 asOf / 无 items）：留空即可，卡上据有无决定是否显示，不阻断恢复。
    return { ...p, asOf: typeof p.asOf === 'string' ? p.asOf : null,
      queries: Array.isArray(p.queries) ? p.queries : [],
      items: Array.isArray(p.items) ? p.items : [] };
  } catch { return null; }
}
let pinnedSnapshot = restorePinnedState();
// 对照只有两个状态：钉住哪一轮（pinnedSnapshot，落 localStorage）+ 当前查看范围（currentScope）。
// 轮次切换统一走顶部历史轮次下拉；对照表折叠是纯 UI 态（#compare-view.dataset.compareOpen），刷新默认展开。
let factsCache = null;
let factsCacheBatch = null;
let resultPage = 1;
let resultPageSize = 20;
let resultFilterKey = '';
const updateResultChart = createResultChart($('result-chart'));
const updateProductChart = createResultChart($('product-chart'));
const returnSession = new URLSearchParams(location.search).get('assistant');
let effectivePlanLoaded = false;
let effectivePlanRequest = 0;
let researchSession = null;
const domesticPlatforms = { taobao: '淘宝', '1688': '1688', pinduoduo: '拼多多', douyin: '抖音', xiaohongshu: '小红书' };
const crossBorderPlatforms = { amazon: '亚马逊', tiktok_shop: 'TikTok Shop', ozon: 'Ozon' };
const workspaceTitles = { tasks: '选品任务', results: '商品结果', profile: '个人中心', checklists: '选品核对清单', 'saved-checklists': '已保存的核对清单', todos: '待办列表', 'retail-research': '国内导入记录',
  'fastmoss-research': 'FastMoss 趋势', 'linkfox-research': '全部 LinkFox 报告', config: '基础配置',
  ...domesticPlatforms, ...crossBorderPlatforms };
const reportRequests = new Map();
let workspaceView = 'tasks';
let workbookPreview = null;

function resetWorkbookPreview() {
  workbookPreview = null;
  $('retail-preview').hidden = true;
  clearNode($('retail-preview-errors'));
  $('retail-feedback').textContent = '';
}
const POLL_MS = 1000; // 示例值，待确认
const AUTH_POLL_MAX = 60; // 示例值，待确认：登录窗口状态轮询最多 60 次

async function api(path, options = {}) {
  const headers = { 'content-type': 'application/json', ...(options.headers || {}) };
  if (['POST', 'PATCH', 'DELETE'].includes(options.method || 'GET')) headers['x-auto-pick-token'] = sessionToken;
  const init = { ...options, headers };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  const r = await fetch(path, init);
  return r.json();
}
const post = (p, body = {}) => api(p, { method: 'POST', body });

async function projectData(path, body) {
  const result = body ? await post(path, body) : await api(path);
  if (!result.ok) throw new Error([result.message, result.hint].filter(Boolean).join('。'));
  return result.data;
}

let toastTimer;
function purgeCollection(opener, { opId, description }, complete) {
  confirmRemoval('确认永久删除？', description, opener, async () => {
    await projectData('/api/collection/purge', { opId, confirm: true });
    return complete();
  });
}

async function loadDeletedCollections() {
  const list = $('deleted-collection-list');
  try {
    const entries = await projectData('/api/collection/deleted');
    list.replaceChildren(...entries.map(({ opId, kind, title, deletedAt }) => {
      const label = kind === 'run' ? '采集轮次' : '商品明细';
      const name = title || label;
      return el('div', { class: 'row' }, [
        el('span', { class: 'grow', text: `${label} · ${name} · ${new Date(deletedAt).toLocaleString('zh-CN')}` }),
        el('button', { type: 'button', class: 'ghost danger', text: '永久删除', 'aria-label': `永久删除：${name}`,
          onclick: (event) => purgeCollection(event.currentTarget, {
            opId, description: kind === 'run' ? '这轮采集及其商品明细将永久删除，无法恢复。' : '这条商品明细将永久删除，无法恢复。',
          }, async () => {
            await loadDeletedCollections();
            toast('已永久删除。');
            return $('deleted-collections').querySelector('summary');
          }),
        }),
      ]);
    }));
    if (!entries.length) list.textContent = '没有已删除的采集记录。';
  } catch (error) {
    list.textContent = error.message;
  }
}

function toast(text, { error = false, restore, purge } = {}) {
  const n = $('toast');
  $('toast-status').textContent = '';
  $('toast-error').textContent = '';
  n.classList.add('show');
  $(error ? 'toast-error' : 'toast-status').textContent = String(text || '');
  clearTimeout(toastTimer);
  const undo = $('toast-restore');
  undo.hidden = !restore;
  undo.onclick = restore ? async () => {
    undo.disabled = true;
    try { await restore(); toast('已恢复。'); }
    catch (cause) { toast(cause.message, { error: true, restore, purge }); }
    finally { undo.disabled = false; }
  } : null;
  const permanent = $('toast-purge');
  permanent.hidden = !purge;
  permanent.onclick = purge ? () => purgeCollection(permanent, purge, () => {
    if ($('deleted-collections').open) void loadDeletedCollections();
    toast('已永久删除。');
    return n.querySelector('button:not([hidden])');
  }) : null;
  if (!error && !restore && String(text || '').length < 80) toastTimer = setTimeout(() => {
    if (!n.contains(document.activeElement)) n.classList.remove('show');
  }, 5000);
}
function report(r, okText) {
  if (!r) return;
  if (r.ok === false) toast([r.message || '这一步没走通', r.hint].filter(Boolean).join(' · '), { error: true });
  else if (okText) toast(okText);
  else if (r.message) toast(r.message);
}
function tag(text, kind = '') {
  return el('span', { class: `tag ${kind}`, text });
}
function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleTimeString('zh-CN', { hour12: false });
}
function showBadge(text) {
  const b = $('tab-badge');
  b.textContent = text;
  b.classList.remove('hidden');
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => b.classList.add('hidden'), 5000);
}

function renderAnalysisMode() {
  const local = $('mode-local');
  const agent = $('mode-agent');
  if (!local || !agent) return;
  local.checked = analysisMode === 'local_only';
  agent.checked = analysisMode === 'agent_assisted';
  $('analysis-mode-note').textContent = analysisMode === 'agent_assisted'
    ? 'Agent 协作已启用：请直接在 Codex 或 WorkBuddy 对话中开始选品任务。'
    : '当前为纯本机模式：网页只负责采集与结果，不提供 AI 对话。';
}

async function loadEffectivePlan() {
  const requestId = ++effectivePlanRequest;
  const r = await api('/api/effective-plan');
  if (!r.ok || requestId !== effectivePlanRequest) return;
  const unchanged = effectivePlanLoaded && activePlan?.plan_id === r.data?.plan?.plan_id;
  activePlan = r.data?.plan ?? null;
  effectivePlanLoaded = true;
  $('btn-capture').disabled = !activePlan || captureSubmitting || captureRunning;
  if (unchanged) return;
  const box = $('plan-summary');
  clearNode(box);
  renderNextStep();
  if (activePlan?.units?.length) {
    box.append(el('strong', { text: activePlan.units.map((unit) => unit.keyword || '默认入口').join(' / ') }),
      el('div', { class: 'footnote', text: `已确认 · 来源：${r.data.source === 'assistant' ? '智能选品助手' : '专业工作台'}` }));
    if (activePlan.max_price != null) {
      box.append(el('div', { class: 'footnote', text: `预算上限 ${activePlan.max_price} 元 · 采后统计` }));
    }
    const details = el('details', {}, [el('summary', { text: '查看采集范围' })]);
    for (const unit of activePlan.units) {
      details.append(el('div', { text: `${unit.site_id} · 第 ${unit.page} 页` }), el('code', { text: unit.entry_url }));
    }
    box.append(details);
  } else {
    box.textContent = '暂无已确认的计划。编辑并确认一份计划，即可开始采集。';
  }
}

function taskLabel(type) {
  return type === 'opportunity_discovery' ? '找机会' : type === 'candidate_follow_up' ? '跟踪候选' : '验证方向';
}

async function loadResearchStatus() {
  const r = await api(returnSession ? `/api/assistant-guide/${encodeURIComponent(returnSession)}` : '/api/research/latest');
  const payload = r.ok ? r.data : null;
  researchSession = payload?.session || null;
  const localDraft = localStorage.getItem('auto-pick-assistant-draft:new');
  const assistant = returnSession || (!localDraft && payload?.draft?.requirements ? researchSession?.session_id : null);
  const returnLink = $('return-to-assistant');
  returnLink.href = assistant ? `/assistant.html?session=${encodeURIComponent(assistant)}` : '/assistant.html';
  const taskCard = $('linked-task');
  taskCard.hidden = !returnSession || !payload?.draft?.requirements;
  if (!taskCard.hidden) {
    $('linked-task-title').textContent = payload.draft.requirements_summary || payload.draft.requirements;
    let picked = [];
    try { picked = Object.keys(JSON.parse(localStorage.getItem(`auto-pick-assistant-selection:${returnSession}`) || '{}')); }
    catch { /* 旧卡片没有勾选记录 */ }
    const count = payload.draft.recommendations?.length;
    $('linked-task-meta').textContent = [payload.draft.max_price == null ? '预算不限' : `预算上限 ¥${payload.draft.max_price}`,
      count ? `已选 ${payload.run?.plan_units?.length ?? payload.draft.recommendations.filter(({ name }) => picked.includes(name)).length} / ${count} 项` : null,
      payload.run ? STATE_TEXT[payload.run.state] || payload.run.state : '待采集'].filter(Boolean).join(' · ');
    const actions = $('linked-task-actions');
    const batch = payload.run?.batch_id;
    const action = batch ? resultUrl(batch) : returnLink.href;
    if (actions.firstElementChild?.getAttribute('href') !== action) {
      clearNode(actions);
      actions.append(el('a', { href: action, class: 'host-launch', text: batch ? '查看本轮结果' : '继续助手任务' }));
    }
  }
  const state = $('agent-task-state');
  const detail = $('agent-task-detail');
  if (!researchSession) {
    state.textContent = '暂无进行中的 AI 选品任务'; detail.textContent = ''; return;
  }
  const label = taskLabel(researchSession.task_type);
  const text = {
    agent_pending: '等待宿主 AI 在对话中继续引导',
    questioning: '等待你在宿主对话中回答',
    requirements_ready: '需求已整理，等待预览搜索词',
    plan_draft: '计划草案等待你在对话中确认',
    plan_confirmed: '计划已在对话中确认',
  }[researchSession.state] || researchSession.state;
  state.textContent = `当前任务：${label} · ${text}`;
  detail.textContent = researchSession.current_turn?.question ? `当前问题：${researchSession.current_turn.question}` : '';
}

function fillProfessionalDraft(draft) {
  if (!draft) return;
  $('pro-queries').value = (draft.queries || []).join('\n');
  $('pro-focus-scene').value = draft.focus_scene || '';
  $('pro-max-price').value = draft.max_price ?? '';
  $('pro-signal-watch').value = draft.signal_watch || '';
  $('pro-falsifier').value = draft.falsifier || '';
  $('pro-coverage-mode').value = draft.coverage_mode || 'single_query_exploration';
}

async function loadProfessionalPlan() {
  const r = await api('/api/professional-plan');
  if (!r.ok) return;
  const { draft, confirmed } = r.data || {};
  savedProfessionalDraft = draft;
  savedProfessionalPlanId = confirmed?.plan_id ?? null;
  pendingDraft = draft && draft.draft_id !== confirmed?.draft_id ? draft : null;
  if (pendingDraft || !activePlan) fillProfessionalDraft(draft);
  $('btn-pro-plan-confirm').disabled = !pendingDraft;
  $('pro-plan-state').textContent = pendingDraft ? '草案未生效，等待确认' : '修改后可生成新的草案';
}

async function draftProfessionalPlan() {
  const queries = $('pro-queries').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const r = await post('/api/professional-plan/draft', {
    queries, focus_scene: $('pro-focus-scene').value, signal_watch: $('pro-signal-watch').value,
    max_price: $('pro-max-price').valueAsNumber || null,
    falsifier: $('pro-falsifier').value, coverage_mode: $('pro-coverage-mode').value,
  });
  if (!r.ok) { report(r); return; }
  pendingDraft = r.data;
  savedProfessionalDraft = r.data;
  draftEdited = false;
  fillProfessionalDraft(pendingDraft);
  $('btn-pro-plan-confirm').disabled = false;
  $('pro-plan-state').textContent = '草案未生效，请检查后确认';
}

async function confirmProfessionalPlan() {
  if (!pendingDraft || draftEdited) return;
  const r = await post('/api/professional-plan/confirm', { expectedVersion: pendingDraft.version, siteId: 'taobao' });
  if (!r.ok) { report(r); return; }
  pendingDraft = null;
  savedProfessionalPlanId = r.data.plan.plan_id;
  $('btn-pro-plan-confirm').disabled = true;
  $('pro-plan-state').textContent = '专业计划已生效';
  await loadEffectivePlan();
}

/**
 * Focus Flow 四格观察卡：只把 facts 里已有事实重组为「观察 / 依据 / 反例 / 缺口」四类。
 * 硬约束：不生成综合分、不排名、不预测；反例为空时明确写"无足够证据核对"，不写"无"；
 * 缺口列固定为待核对方向，不编造数字或结论。
 */
function renderObservationGrid(facts) {
  const grid = $('observation-grid');
  if (!grid) return;
  const count = facts?.raw_observation_count || 0;
  const queries = facts?.queries || [];
  const queryCount = queries.length;
  if (!count && !queryCount) { grid.hidden = true; return; }
  const hasPrice = Boolean(facts?.price && facts.price.count);
  const priceText = hasPrice ? `展示价 ${facts.price.min} ~ ${facts.price.max} 元（${facts.price.count} 条）` : '未取得可比展示价';
  const exclusions = facts?.selection_exclusions || [];
  const completed = queries.filter(({ status }) => status === 'done').length;
  $('obs-observe').textContent = `本轮入库 ${count} 条观察，完成 ${completed}/${queryCount} 项检索。`;
  $('obs-basis').textContent = count ? `来源为本轮页面样本。${priceText}。` : '本轮没有可供核对的商品记录。';
  $('obs-against').textContent = exclusions.length
    ? `有 ${exclusions.length} 条标题命中排除条件。反例证据可在本轮的反例核对区查看。`
    : '反例是否成立，以本轮反例核对记录为准。';
  $('obs-gap').textContent = '可结合目标市场、供应商报价和到手成本继续核对。';
  grid.hidden = false;
}

/**
 * W1 关注点透镜：读取 GET /api/intent 的 focus_scene / falsifier，只读展示。
 * 硬约束：只作判断口径，不隐藏任何样本；缺失字段留空显示"本轮未设置"，不编造。
 */
async function loadFocusLens(batchId) {
  const lens = $('focus-lens');
  const goals = $('focus-tags');
  clearNode(goals);
  // 每次调用先递增序号：切到「全部」或另一轮时，任何在途旧请求回来都会被丢弃。
  const request = ++focusRequest;
  if (!batchId || batchId === 'all') { lens.hidden = true; return; }
  focusBatchId = batchId;
  let intent = null;
  try {
    const r = await api(`/api/intent?batchId=${encodeURIComponent(batchId)}`);
    if (r.ok) intent = r.data;
  } catch { /* 读取失败时降级为不显示透镜，不影响结果表 */ }
  if (request !== focusRequest) return;
  const focus = (intent?.focus_scene || '').trim();
  const falsifier = (intent?.falsifier || '').trim();
  if (!focus && !falsifier) { lens.hidden = true; return; }
  $('focus-goal').textContent = focus || '本轮未设置关注场景，以下口径来自反例设置。';
  if (focus) goals.append(el('span', { class: 'focus-tag', text: `关注 · ${focus.length > 32 ? focus.slice(0, 32) + '…' : focus}`, title: focus }));
  if (falsifier) goals.append(el('span', { class: 'focus-tag', dataset: { kind: 'exclude' },
    text: `反例 · ${falsifier.length > 32 ? falsifier.slice(0, 32) + '…' : falsifier}`, title: falsifier }));
  lens.hidden = false;
}

/**
 * W1 可信度四格：按当前接口返回的 resultRows 计算「当前结果可用率」，带分母与单位。
 * 口径：「只看有缺口」是显示层筛选，不改结果集与分母；「只看非领先」与检索词/预算筛选走服务端，
 * 会改变结果集与分母；字段缺失计为不可用但不删除行；不生成综合分。
 */
// 字段可用判定：有 field_status 时按状态（"值异常"不计可用），仅旧记录缺状态时回退按有值。
function fieldUsable(snapshot, key) {
  const status = snapshot?.field_status?.[key];
  if (status != null && status !== '') return status === '正常';
  return snapshot?.[key] != null && snapshot?.[key] !== '';
}
/** 从任意 rows 计算可信度，供本轮四格与钉住卡共用同一口径，避免两处漂移。 */
function trustMetrics(rows) {
  return {
    total: rows.length,
    titleOk: rows.filter((r) => fieldUsable(r.snapshot, 'title')).length,
    specOk: rows.filter((r) => fieldUsable(r.snapshot, 'spec')).length,
    priceOk: rows.filter((r) => fieldUsable(r.snapshot, 'price')).length,
  };
}
function renderTrustStrip() {
  const strip = $('trust-strip');
  const decl = $('trust-declaration');
  const { total, titleOk, specOk, priceOk } = trustMetrics(resultRows);
  if (!total) { strip.hidden = true; decl.hidden = true; return; }
  const pct = (n) => `${Math.round((n / total) * 100)}%`;
  $('trust-sample').replaceChildren(document.createTextNode(String(total)), el('small', { text: ' 条原页记录' }));
  $('trust-title').replaceChildren(document.createTextNode(`${titleOk}/${total}`), el('small', { text: ` ${pct(titleOk)}` }));
  $('trust-spec').replaceChildren(document.createTextNode(`${specOk}/${total}`), el('small', { text: ` ${pct(specOk)}` }));
  $('trust-price').replaceChildren(document.createTextNode(`${priceOk}/${total}`), el('small', { text: ` ${pct(priceOk)}` }));
  strip.hidden = false;
  decl.hidden = false;
}

/** B：钉住当前轮做只读对照。快照来自已加载的 resultRows / facts，不新发请求、不改数据。 */
function pinCurrentRound() {
  const metrics = trustMetrics(resultRows);
  if (!metrics.total) { toast('本轮没有可对照的商品，先切换有数据的轮次。', { error: true }); return; }
  const scopeWas = currentScope;
  const label = scopeLabel();
  const realBatch = scopeWas === 'latest' ? latestBatchId() : scopeWas;
  const queries = factsCacheBatch === realBatch
    ? (factsCache?.queries || []).map((q) => ({ keyword: q.keyword || '默认入口', count: q.raw_observation_count || 0, role: q.role }))
    : [];
  // 商品级对照明细：从已加载的 resultRows 精简，不新发请求、不编造字段。
  // 指纹是 item_id|标题归一化 的确定性哈希，跨轮稳定可比；无指纹行带 nofp: 前缀，只在本轮内部唯一，不会误配到别的轮。
  const items = resultRows.map((r) => {
    const s = r.snapshot || {};
    return {
      fp: r.fingerprintId || `nofp:${s.snapshot_id}`,
      title: s.title || '',
      price: s.price ?? null,
      spec: s.spec ?? null,
      specUsable: fieldUsable(s, 'spec'),
      shop: s.shop_name || s.shop || '',
      site: snapshotSite(s) || '',
    };
  });
  // 记真实 batchId：切回同一真实轮（无论用 latest 还是历史项进入）都应视作同一轮、隐藏对照卡。
  pinnedSnapshot = { label, scope: scopeWas, batch: realBatch, ...metrics, queries, items, asOf: new Date().toISOString() };
  savePinnedState();
  renderPinnedCard();
  syncPinButton();
  toast('已钉住本轮。用上方「历史轮次」切到别的轮次，即可同屏对照；刷新后也会自动恢复。');
}
/** "本轮"对应的真实 batchId，用于判断 factsCache 是否属于当前本轮。 */
function latestBatchId() {
  return runsCache[runsCache.length - 1]?.batch_id || null;
}
function syncPinButton() {
  $('btn-pin').textContent = pinnedSnapshot ? '取消钉住' : '钉住本轮对照';
  $('btn-pin').setAttribute('aria-pressed', String(Boolean(pinnedSnapshot)));
}
function unpinRound() {
  pinnedSnapshot = null;
  savePinnedState();
  renderPinnedCard();
  syncPinButton();
}
/**
 * 商品级对照：把钉住轮的精简明细与当前 row 按指纹对齐，产出四类差异。
 * 纯前端计算，不新发请求、不评分、不隐藏行；差异优先排序只作查看顺序，不代表重要性。
 * 对齐键 fp 为 item_id|标题归一化 哈希；nofp: 前缀是快照内唯一键，跨轮不会误配，只落「仅某轮」。
 */
function buildCompare(pinnedItems, currentRows) {
  const keyOf = (r) => r.fingerprintId || `nofp:${r.snapshot?.snapshot_id}`;
  const a = new Map();
  for (const it of pinnedItems || []) if (it && it.fp) a.set(it.fp, it);
  const b = new Map();
  for (const r of currentRows || []) {
    const k = keyOf(r); const s = r.snapshot || {};
    b.set(k, { fp: k, title: s.title || '', price: s.price ?? null, spec: s.spec ?? null,
      specUsable: fieldUsable(s, 'spec'), shop: s.shop_name || s.shop || '', site: snapshotSite(s) || '' });
  }
  const priceText = (v) => (v == null || v === '' ? null : String(v));
  const rows = [];
  for (const [k, ai] of a) {
    const bi = b.get(k);
    if (!bi) rows.push({ key: k, a: ai, b: null, kind: 'onlyA' });
    else {
      const pa = priceText(ai.price), pb = priceText(bi.price);
      rows.push({ key: k, a: ai, b: bi, kind: (pa !== pb) ? 'price' : 'same' });
    }
  }
  for (const [k, bi] of b) if (!a.has(k)) rows.push({ key: k, a: null, b: bi, kind: 'onlyB' });
  const rank = { onlyA: 0, onlyB: 1, price: 2, same: 3 };
  rows.sort((x, y) => (rank[x.kind] - rank[y.kind])
    || String((x.a || x.b).title).localeCompare(String((y.a || y.b).title), 'zh-CN'));
  return rows;
}

/**
 * 独立商品对照视图（对齐设计示例 07 的结构）：标题栏 + 口径条 + 两张轮次来源卡 + 差异筛选 + 四列表 + 图例。
 * 数据全部来自已加载的真实样本与快照；差异标签带真实轮次编号；保留「展示价不同」第五类（真实差异，不删）。
 * 不评分、不隐藏行、缺口显示「—」不填 0、筛选只改查看范围。
 * 折叠用原生 details：只有标题一个开合入口，不再有「收起/展开/取消钉住」多个按钮。
 */
function renderCompareView(p) {
  const view = $('compare-view');
  // 空轮（0 条，如降级轮）：对照照常显示，当前轮那列如实显示「此轮无此品」，不整体隐藏——
  // 否则点「本轮」会让对照莫名消失、用户卡在真空态。仅当钉住轮自身无明细时才不渲染。
  if (!Array.isArray(p.items) || !p.items.length) { view.hidden = true; clearNode(view); return; }
  const currentEmpty = resultRows.length === 0;
  const cmp = buildCompare(p.items, resultRows);
  const counts = { all: cmp.length, onlyA: 0, onlyB: 0, price: 0, same: 0 };
  for (const r of cmp) counts[r.kind] += 1;
  const filter = view.dataset.compareFilter || 'all';
  const KIND_LABEL = { onlyA: `仅${p.label}`, onlyB: `仅${scopeLabel()}`, price: '展示价不同', same: '两轮都有' };
  const KIND_CLS = { onlyA: 'a', onlyB: 'b', price: 'price', same: 'both' };
  const KIND_NOTE = { onlyA: '钉住轮独有', onlyB: '当前轮独有', price: '', same: '价格一致' };

  // 原生 details 折叠：整块对照表只有标题一个开合入口；「取消钉住」统一在顶部按钮，这里不再重复。
  const wasOpen = view.dataset.compareOpen !== '0';
  const fold = el('details', { class: 'cv-fold', open: wasOpen });
  fold.addEventListener('toggle', () => { view.dataset.compareOpen = fold.open ? '1' : '0'; });
  const head = el('summary', { class: 'cv-fold-summary' }, [
    el('span', { class: 'cv-title' }, [
      '对照视图 ', el('span', { class: 'cv-vs', text: '·' }), ` ${p.label} `,
      el('span', { class: 'cv-vs', text: '↔' }), ` ${scopeLabel()}`,
    ]),
  ]);
  const notice = el('p', { class: 'cv-notice' }, [
    el('b', { text: '仅作两轮差异观察，不描述趋势。' }),
    currentEmpty
      ? `当前轮暂无商品（0 条），下方全部是钉住轮的商品、当前轮那一列显示「—」；这是采集结果，不代表商品下架。展示价是页面展示价，不是报价或到手成本。`
      : `展示价是页面展示价，不是报价或到手成本。全部 ${counts.all} 个指纹都列在下方，未隐藏任何行；缺失字段显示「—」，不填 0。`,
  ]);

  // 两张并排轮次来源卡：钉住轮（快照时刻 + 检索词）、当前轮（检索词）。未知则留空，不编造。
  // 两张卡都是纯展示，不再可点、不再跳转；看某一轮统一走顶部「历史轮次」下拉。
  const qText = (qs) => (qs && qs.length ? qs.map((q) => q.keyword || '默认入口').join(' / ') : '检索词未获取');
  const rounds = el('div', { class: 'cv-rounds' }, [
    el('div', { class: 'cv-round pin' }, [
      el('div', { class: 'cv-rt' }, [el('span', { class: 'cv-tag', text: '钉住' }), ` ${p.label} `, el('span', { class: 'num', text: `${p.total} 条` })]),
      el('div', { class: 'cv-meta', text: `${p.asOf ? `快照于 ${fmtTime(p.asOf)} · ` : ''}检索词：${qText(p.queries)}` }),
    ]),
    el('div', { class: 'cv-round now' }, [
      el('div', { class: 'cv-rt' }, [el('span', { class: 'cv-tag', text: '当前' }), ` ${scopeLabel()} `, el('span', { class: 'num', text: `${resultRows.length} 条` })]),
      el('div', { class: 'cv-meta', text: `检索词：${qText(factsCacheBatch === (currentScope === 'latest' ? latestBatchId() : currentScope) ? factsCache?.queries : [])} · 按采集时间` }),
    ]),
  ]);

  const chips = el('div', { class: 'cv-diffbar', role: 'group', 'aria-label': '差异筛选' });
  for (const [key, label] of [['all', '全部'], ['onlyA', `仅${p.label}`], ['onlyB', `仅${scopeLabel()}`], ['price', '展示价不同'], ['same', '两轮都有']]) {
    chips.append(el('button', { type: 'button', class: 'cv-dchip' + (filter === key ? ' on' : ''),
      'aria-pressed': String(filter === key),
      onclick: () => { view.dataset.compareFilter = key; delete view.dataset.compareAll; renderPinnedCard(); } },
    [label, el('span', { class: 'n num', text: String(counts[key]) })]));
  }
  chips.append(el('span', { class: 'cv-hint', text: '筛选只改查看范围，不删数据' }));

  const matched = filter === 'all' ? cmp : cmp.filter((r) => r.kind === filter);
  const showAll = view.dataset.compareAll === '1';
  const visible = showAll ? matched : matched.slice(0, 20);
  const cellPrice = (it) => {
    if (!it) return el('div', { class: 'cv-cellprice none' }, [
      el('span', { text: '—' }), el('div', { class: 'cv-dnote', text: '此轮无此品' }),
    ]);
    if (it.price == null || it.price === '') return el('div', { class: 'cv-cellprice none' }, [
      el('span', { text: '—' }), el('div', { class: 'cv-dnote', text: '展示价未获取' }),
    ]);
    return el('div', { class: 'cv-cellprice' }, [el('span', { class: 'num', text: `¥${it.price}` })]);
  };
  const cellGoods = (it) => it
    ? el('div', { class: 'cv-goods' }, [
        el('div', { class: 'cv-t', text: it.title || '未取得商品标题' }),
        el('div', { class: 'cv-gmeta', text: [it.spec ? `规格：${it.spec}` : '', it.site].filter(Boolean).join(' · ') || '来源未获取' }),
        it.specUsable === false ? el('span', { class: 'cv-badge', text: '规格缺' }) : null,
      ])
    : el('span', { class: 'cv-none', text: '此轮无此品' });

  const body = el('tbody', {});
  const notePrice = (v) => (v == null || v === '' ? '—' : String(v));
  for (const r of visible) {
    const priceNote = r.kind === 'price' ? el('div', { class: 'cv-dnote num', text: `${notePrice(r.a?.price)} → ${notePrice(r.b?.price)}` }) : null;
    body.append(el('tr', { dataset: { kind: r.kind } }, [
      el('td', { class: 'cv-goods-cell' }, [cellGoods(r.a || r.b)]),
      el('td', { dataset: { label: `钉住 ${p.label}` } }, [cellPrice(r.a)]),
      el('td', { dataset: { label: `当前 ${scopeLabel()}` } }, [cellPrice(r.b)]),
      el('td', { dataset: { label: '差异' } }, [
        el('span', { class: `cv-delta ${KIND_CLS[r.kind]}`, text: KIND_LABEL[r.kind] }),
        priceNote || (KIND_NOTE[r.kind] ? el('div', { class: 'cv-dnote', text: KIND_NOTE[r.kind] }) : null),
      ]),
    ]));
  }
  const table = el('table', { class: 'cv-table' }, [
    el('thead', {}, [el('tr', {}, [
      el('th', {}, ['商品']), el('th', {}, [`钉住 · ${p.label}`]), el('th', {}, [`当前 · ${scopeLabel()}`]), el('th', {}, ['差异']),
    ])]),
    body,
  ]);
  const empty = visible.length ? null : el('p', { class: 'cv-empty', text: '这一类没有商品。' });
  const expandBtn = matched.length <= 20 ? null : el('button', { type: 'button', class: 'cv-expand',
    onclick: () => { view.dataset.compareAll = showAll ? '0' : '1'; renderPinnedCard(); } },
  [showAll ? '收起，只看前 20 条' : `展开全部 ${matched.length} 条`]);
  const legend = el('div', { class: 'cv-legend' }, [
    el('span', {}, [el('i', { class: 'dot a' }), '仅钉住轮']),
    el('span', {}, [el('i', { class: 'dot b' }), '仅当前轮']),
    el('span', {}, [el('i', { class: 'dot both' }), '两轮都有']),
    el('span', {}, [el('i', { class: 'dot price' }), '展示价不同']),
  ]);

  fold.append(head, notice, rounds, chips, el('div', { class: 'cv-tbl-wrap' }, [table, empty]), expandBtn, legend);
  view.hidden = false;
  clearNode(view);
  view.append(fold);
}

function renderPinnedCard() {
  const card = $('pinned-card');
  if (!pinnedSnapshot) {
    card.hidden = true; clearNode(card);
    $('compare-view').hidden = true; clearNode($('compare-view'));
    return;
  }
  const currentBatch = currentScope === 'latest' ? latestBatchId()
    : currentScope === 'all' ? null : currentScope;
  const sameRound = Boolean(currentBatch && currentBatch === pinnedSnapshot.batch);
  card.hidden = false;
  clearNode(card);
  // 同轮（自己和自己比无意义）：只留一句提示，切轮统一走顶部「历史轮次」下拉；不再有第二套选轮控件。
  if (sameRound) {
    $('compare-view').hidden = true;
    clearNode($('compare-view'));
  }
  const p = pinnedSnapshot;
  const pct = (n) => `${Math.round((n / p.total) * 100)}%`;
  const head = el('div', { class: 'pin-head' }, [
    el('span', { class: 'pin-title', text: `钉住对照 · ${p.label}（${p.total} 条）` }),
    p.asOf ? el('span', { class: 'pin-snap-at', text: `快照于 ${fmtTime(p.asOf)} · 非实时` }) : null,
  ]);
  const metrics = el('div', { class: 'pin-metrics' }, [
    el('span', {}, [el('b', { text: '标题可用 ' }), `${p.titleOk}/${p.total} ${pct(p.titleOk)}`]),
    el('span', {}, [el('b', { text: '规格可用 ' }), `${p.specOk}/${p.total} ${pct(p.specOk)}`]),
    el('span', {}, [el('b', { text: '展示价可用 ' }), `${p.priceOk}/${p.total} ${pct(p.priceOk)}`]),
  ]);
  card.append(head, metrics);
  if (p.queries.length) {
    const dirs = el('div', { class: 'pin-dirs' });
    dirs.append(el('span', { class: 'pin-dirs-label', text: '按检索词方向：' }));
    for (const q of p.queries) dirs.append(el('span', { class: 'pin-dir' }, [
      `${q.keyword} ${q.count} 条`, q.role === 'control' ? el('em', { text: ' 对照词' }) : null,
    ]));
    card.append(dirs);
  }
  card.append(el('p', { class: 'pin-note', text: sameRound
    ? '当前查看的就是钉住的这一轮。用上方「历史轮次」切到别的轮次，即可同屏看品差。'
    : '只做本轮与钉住轮的差异观察，不描述趋势；展示价不是报价或到手成本。' }));
  // 不同轮：渲染独立对照视图；钉住卡只承载「钉住的是哪一轮」，不再有按钮和跳转。
  if (!sameRound) renderCompareView(p);
}

async function loadFacts(batchId) {
  const request = ++factsRequest;
  const box = $('facts-content');
  clearNode(box);
  renderObservationGrid(null);
  if (!batchId) {
    showProductChart([]);
    const entries = currentScope === 'all' ? resultRuns.slice(-8).reverse().map((run) => ({
      label: batchLabel(run.batch_id), value: run.stored || 0, batch: run.batch_id,
    })) : [];
    showResultChart('各轮采集条数', '最近 8 轮以内的入库观察。点击条形查看对应轮次。', entries, (entry) => setScope(entry.batch));
    return;
  }
  const r = await api(`/api/facts?batchId=${encodeURIComponent(batchId)}`);
  if (request !== factsRequest) return;
  const facts = r.data;
  factsCache = facts;
  factsCacheBatch = batchId;
  renderObservationGrid(facts);
  box.append(counterexampleEditor(batchId, projectData, projectData));
  if (!facts?.raw_observation_count && !facts?.queries?.length) {
    showResultChart('', '', []);
    showProductChart([]);
    return;
  }
  const price = facts.price ? `价格展示值：${facts.price.min} ~ ${facts.price.max}（${facts.price.count} 条）` : '价格展示值：未获取';
  box.append(el('p', { class: 'hint', text: `共 ${facts.raw_observation_count} 条观察 · ${price}` }));
  const supply = renderSupplyFacts(facts);
  if (supply) box.append(supply);
  const control = facts.queries?.find(({ role }) => role === 'control');
  if (control || facts.coverage_declaration?.control_note) {
    const primaryDone = facts.queries?.some(({ role, status }) => role !== 'control' && status === 'done');
    box.append(el('p', { class: 'hint', text: facts.coverage_declaration?.control_note || (control.status !== 'done'
      ? '对照词未成功采集，本轮无法比较供给密度。' : primaryDone
        ? '对照词已完成采集，可查看各组搜索样本。' : '对照词已完成，但主词未成功采集，本轮无法比较供给密度。') }));
  }
  if (facts.queries?.length) {
    const title = facts.queries[0].keyword || '本轮采集';
    box.append(el('a', {
      href: `/?${new URLSearchParams({ checklistBatch: batchId, direction: title, platform: 'taobao' })}#checklists`,
      text: '用本轮证据创建核对清单',
      onclick: (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        showWorkspace('checklists', true, { title, batch_id: batchId, platform: 'taobao' });
      },
    }));
  }
  async function selectEvidence(query = null, budgetGroup = null, budgetLabel = '') {
    evidenceFilter = query || budgetGroup ? { batchId, queryId: query?.query_id, keyword: query?.keyword, budgetGroup, budgetLabel } : null;
    if (counterView) {
      counterView = false;
      $('btn-counter').textContent = '只看非领先';
      $('btn-counter').setAttribute('aria-pressed', 'false');
    }
    await loadResults();
    if (evidenceFilter) $('btn-clear-evidence').focus({ preventScroll: true });
  }
  function detailButton(text, query = null, budgetGroup = null, budgetLabel = '') {
    return el('button', { type: 'button', class: 'ghost', text, onclick: () => selectEvidence(query, budgetGroup, budgetLabel) });
  }
  function budgetButtons(budget, query = null) {
    const groups = [
      ['at_or_below', `${budget.max_price} 元及以内`],
      ['above', '超预算'],
      ['unavailable', '无可比价格'],
    ];
    const controls = el('div', { class: 'evidence-options' });
    for (const [group, label] of groups) {
      controls.append(detailButton(`${label} ${budget[group]} 条`, query, group, label));
    }
    return controls;
  }
  const queries = facts.queries || [];
  showProductChart(queries, (query) => selectEvidence(query));
  if (facts.budget && facts.raw_observation_count) {
    const groups = [
      { key: 'at_or_below', label: '预算内', color: cssVar('--color-primary-600', '#4153B0') },
      { key: 'above', label: '超预算', color: cssVar('--color-primary-400', '#7B8AD3') },
      { key: 'unavailable', label: '无可比价格', color: cssVar('--border-control', '#8F8F87') },
    ].map((group) => ({ ...group, value: facts.budget[group.key] }));
    showResultChart('预算分布', `本轮预算上限 ¥${facts.budget.max_price}。按页面展示价统计观察条数。`, groups,
      ({ key, label }) => selectEvidence(null, key, label));
  } else {
    showResultChart('', '', []);
  }
  for (const query of queries) {
    box.append(el('div', { class: 'row' }, [
      el('strong', { class: 'grow', text: `${query.role === 'control' ? '对照词 · ' : ''}${query.keyword} · ${query.raw_observation_count} 条观察` }),
      detailButton('查看明细', query),
      query.budget ? budgetButtons(query.budget, query) : el('span', { class: 'footnote', text: query.price
        ? `展示价 ${query.price.min}–${query.price.max} 元` : '暂无可比价格' }),
    ]));
  }
  if (facts.unattributed_observations && facts.queries?.length) {
    box.append(el('div', { class: 'footnote', text: `${facts.unattributed_observations} 条旧观察缺少查询归属，计入本轮合计。` }));
  }
  box.append(el('p', { class: 'hint', text: facts.declaration }));
}

function showProductChart(queries, select) {
  const panel = $('product-chart-panel');
  const picker = $('product-chart-select');
  panel.hidden = !queries.length;
  const entries = queries.map((query) => ({ label: query.keyword || '默认入口', value: query.raw_observation_count || 0, query }));
  clearNode(picker);
  picker.append(el('option', { value: '', text: '全部商品方向' }));
  for (const { label, value, query } of entries) {
    const status = ['done', 'unknown'].includes(query.status) ? '' : ` · ${STATE_TEXT[query.status] || '未完成'}`;
    picker.append(el('option', { value: query.query_id, text: `${label} · ${value} 条${status}` }));
  }
  picker.value = evidenceFilter?.queryId || '';
  picker.onchange = () => select?.(queries.find((query) => query.query_id === picker.value) || null);
  updateProductChart(entries, ({ query }) => select(query));
}

function showResultChart(title, note, entries, select) {
  $('result-chart-panel').hidden = !entries.length;
  $('result-chart-title').textContent = title;
  $('result-chart-note').textContent = note;
  const filters = $('result-chart-filters');
  clearNode(filters);
  for (const entry of entries) {
    filters.append(el('button', { type: 'button', class: 'ghost', text: `${entry.label} ${entry.value} 条`, onclick: () => select(entry) }));
  }
  updateResultChart(entries, select);
}

function resultUrl(batch) {
  const url = new URL(location.href);
  url.searchParams.delete('view');
  if (batch === 'latest') url.searchParams.delete('batch');
  else url.searchParams.set('batch', batch);
  url.hash = 'results';
  return `${url.pathname}${url.search}${url.hash}`;
}

const demandVerdictLabels = {
  weak_signal: '需求侧有弱线索（均为二手转述）',
  insufficient: '线索不足，样本太少',
  none: '未发现公开抱怨线索',
};

function renderDemandBrief(records) {
  const brief = $('demand-brief');
  const [record] = records;
  brief.hidden = !record;
  if (!record) {
    brief.replaceChildren();
    return;
  }
  brief.replaceChildren(
    el('h2', { text: '需求侧线索 · 最新一轮' }),
    el('p', { text: `${record.query} · ${demandVerdictLabels[record.verdict]}` }),
    el('p', { class: 'footnote', text: `检索日期 ${record.as_of.slice(0, 10)} · 二手转述，非一手证据` }),
    el('a', { href: '?demandSignal=latest#results', text: '查看全部线索' }),
  );
}

let demandSignalsRequest = 0;
async function loadDemandSignals() {
  const request = ++demandSignalsRequest;
  const selected = new URLSearchParams(location.search).get('demandSignal');
  const panel = $('demand-signals');
  const content = $('demand-signals-content');
  const response = await api('/api/demand-signals', { signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (request !== demandSignalsRequest) return;
  const records = response?.ok ? response.data || [] : [];
  renderDemandBrief(records);
  panel.hidden = !records.length && !selected;
  if (panel.hidden) return;
  content.replaceChildren(el('p', { class: 'hint', text: '公开网页二手转述，非一手证据。' }),
    ...records.map((record) => {
      const group = (grade, label) => {
        const clues = record.clues.filter((clue) => clue.evidence_grade === grade);
        return clues.length ? el('details', { open: true }, [el('summary', { text: label }),
          el('ul', {}, clues.map((clue) => el('li', {}, [
            el('p', { text: clue.text }),
            el('p', { class: 'hint', text: clue.relay_note }),
            el('a', { text: '查看公开来源', href: clue.source_url, target: '_blank', rel: 'noopener noreferrer' }),
          ])))]) : null;
      };
      return el('article', { class: 'checklist-task-card', id: `demand-signal-${record.id}`, tabindex: '-1' }, [
        el('h4', { text: record.query }),
        el('p', { text: `观察 · ${demandVerdictLabels[record.verdict]}` }),
        el('p', { class: 'hint', text: `检索日期 ${record.as_of.slice(0, 10)} · 已排除 ${record.excluded_count} 条导购` }),
        group('secondhand_relay', '二手转述与公开来源'), group('firsthand_unverified', '未核验一手（不计入线索判定）'),
        el('p', { class: 'hint', text: '缺口 · 仍需核对原始反馈和实际使用场景。' }),
      ]);
    }));
  if (selected && workspaceView === 'results') {
    panel.open = true;
    const record = selected === 'latest' ? content.querySelector('article') : $(`demand-signal-${selected}`);
    if (record) record.focus();
    else content.append(el('p', { role: 'status', text: !response?.ok ? '暂时无法读取线索。'
      : selected === 'latest' ? '暂无需求侧线索记录。' : '找不到这份需求侧线索记录。' }));
  }
}

let mountedChecklistSeed: string | null = null;
/**
 * 配置页分组切换：常用 / 数据源 / 高级与危险。
 * 只切 DOM 显隐与导航高亮，不改 hash（# 已被 workspace 路由占用）、不新增 tab。
 */
function showConfigGroup(groupId) {
  const nav = $('config-nav');
  if (!nav) return;
  const valid = [...nav.querySelectorAll('[data-config-goto]')].map((button) => button.dataset.configGoto);
  const target = valid.includes(groupId) ? groupId : 'config-common';
  for (const group of document.querySelectorAll('[data-config-group]')) {
    group.hidden = group.id !== target;
  }
  for (const button of nav.querySelectorAll('[data-config-goto]')) {
    const active = button.dataset.configGoto === target;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

function showWorkspace(view, updateUrl = true, checklistSeed) {
  const isConfig = view === 'config';
  if (isConfig) {
    showConfigGroup($('config-nav')?.querySelector('[aria-current="true"]')?.dataset.configGoto || 'config-common');
    void checkLinkFoxConnection();
    void loadSites();
  }
  const previous = workspaceView;
  workspaceView = view;
  if (updateUrl) {
    const url = new URL(view === 'results' ? resultUrl(currentScope) : location.href, location.href);
    url.searchParams.delete('view');
    url.hash = view;
    if (url.href !== location.href) history.pushState(null, '', url);
  }
  $('workspace-title').textContent = workspaceTitles[view];
  if (view === 'results' || view === 'tasks') void loadDemandSignals();
  if (view === 'todos') void loadTodos();
  if (view === 'saved-checklists') void renderSavedChecklists($('saved-checklists'), projectData, projectData, returnSession);
  if (view === 'checklists') {
    const params = new URLSearchParams(location.search);
    const seed = { id: params.get('checklist') || undefined, title: params.get('direction') || '', platform: params.get('platform') || '', batch_id: params.get('checklistBatch') || undefined,
      market: params.get('market') || '', fields: { gap: params.get('gap') || '', next_action: params.get('next') || '' } };
    const urlSeed = seed.title || seed.id ? JSON.stringify(seed) : null;
    const container = $('decision-checklists');
    if (checklistSeed || (urlSeed && urlSeed !== mountedChecklistSeed) || !container.querySelector('.checklist-editor, [data-checklists-loading]')) {
      mountedChecklistSeed = urlSeed;
      void renderChecklists(container, projectData, projectData, { ...(checklistSeed || seed),
        assistantSessionId: returnSession || undefined });
    }
  }
  if (view === 'profile') {
    const profileRequest = async (command) => {
      const result = command ? await post('/api/selection-profile', command) : await api('/api/selection-profile');
      if (!result.ok) throw new Error(result.message);
      return result.data;
    };
    void renderSelectionProfile($('selection-profile'), profileRequest, profileRequest);
  }
  const isProfile = view === 'profile';
  const isWorkbenchView = !isConfig && !isProfile;
  $('panel-config').hidden = !isConfig;
  $('panel-workbench').hidden = isConfig;
  // config / profile 视图隐藏整列侧栏（配合 CSS :has 单列化）
  document.querySelector('.workspace-nav').hidden = isConfig || isProfile;

  // L0 四项互斥：全页 .tabs [aria-current='page'] 恰好 1 个。
  // 个人中心由 profile-nav 承载 page-current（视觉弱化）；工作台 tab 保留 .active 表示所在面板。
  // #return-to-assistant 是跨页链接，始终不设 page-current。
  $('tab-workbench').classList.toggle('active', !isConfig);
  if (isWorkbenchView) $('tab-workbench').setAttribute('aria-current', 'page');
  else $('tab-workbench').removeAttribute('aria-current');
  $('tab-config').classList.toggle('active', isConfig);
  if (isConfig) $('tab-config').setAttribute('aria-current', 'page');
  else $('tab-config').removeAttribute('aria-current');
  const profileLink = document.querySelector('.profile-nav[data-workspace-link="profile"]');
  if (isProfile) profileLink?.setAttribute('aria-current', 'page');
  else profileLink?.removeAttribute('aria-current');

  const isDomestic = Object.hasOwn(domesticPlatforms, view);
  const showWebCapture = isDomestic && view !== 'taobao';
  const isCrossBorder = Object.hasOwn(crossBorderPlatforms, view);
  const showTaobaoSearch = view === 'taobao' || view === 'retail-research';
  for (const section of document.querySelectorAll('[data-workspace-view]')) {
    const panel = section.dataset.workspaceView;
    section.hidden = !(panel === view ||
      (isDomestic && panel === 'retail-research') ||
      (view === 'taobao' && panel === 'tasks') ||
      (isCrossBorder && panel === 'platform-research') ||
      ((isCrossBorder || view === '1688') && panel === 'linkfox-research') ||
      (view === 'tiktok_shop' && panel === 'fastmoss-research'));
  }
  $('retail-search').hidden = !showTaobaoSearch;
  $('retail-web').hidden = !showWebCapture;
  if (showWebCapture) {
    $('retail-web-config').href = `/?view=config&site=${encodeURIComponent(view)}`;
    void loadProviderReports('retail_web');
  }
  document.querySelector('[data-reports="taobao_alliance"]').hidden = !showTaobaoSearch;
  $('retail-platform-field').hidden = isDomestic;
  $('retail-import-form').elements.platform.disabled = isDomestic;
  if (previous !== view) resetWorkbookPreview();
  $('linkfox-report-title').textContent = isCrossBorder ? `${workspaceTitles[view]} · LinkFox 报告` : 'LinkFox 选品与货源报告';
  // L1 侧栏：仅工作台视图设置，语义降为 location，与 L0 的 page 区分
  for (const link of document.querySelectorAll('.workspace-nav [data-workspace-link]')) {
    if (isWorkbenchView && link.dataset.workspaceLink === view) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
  if (view === 'retail-research' || isDomestic) void loadRetailView(showTaobaoSearch);
  if (view === 'fastmoss-research' || view === 'tiktok_shop') void loadProviderReports('fastmoss');
  if (view === 'linkfox-research' || view === '1688' || isCrossBorder) void loadProviderReports('linkfox');
  if (isCrossBorder) configureResearchForm(view);
  if (view === 'tiktok_shop' || isConfig) void loadFastMossConnection();
  if (view === 'amazon' || view === 'ozon') void checkLinkFoxConnection();
  if (isConfig) void loadConnectionStatus();
  if (previous !== view && updateUrl) window.scrollTo(0, 0);
}

async function checkLinkFoxConnection() {
  const status = $('linkfox-connection');
  status.textContent = '正在检查本机连接…';
  try {
    const connection = await projectData('/api/direct-research/connection');
    if (workspaceView === 'amazon' || workspaceView === 'ozon') {
      $('platform-research-form').querySelector('button[type=submit]').disabled = !connection.linkfox;
      $('research-host-status').textContent = connection.linkfox ? 'LinkFox 已配置，可查询商品。' : '请在第三方连接应用 LinkFox API Key。';
    }
    status.textContent = connection.linkfox
      ? '本机已配置 LinkFox 凭据。1688 商品搜索权限以实际查询为准。'
      : '本机未配置 LinkFox 连接，1688 自动查询暂不可用。';
  } catch {
    status.textContent = '暂时无法读取 LinkFox 连接状态。';
  }
}

function switchTab(name) {
  showWorkspace(name === 'config' ? 'config' : 'tasks');
}

function restoreWorkspace() {
  const params = new URLSearchParams(location.search);
  const hash = location.hash.slice(1);
  const view = params.get('view') === 'config' ? 'config'
    : Object.hasOwn(workspaceTitles, hash) ? hash
      : params.has('batch') ? 'results' : params.has('report') || hash === 'external-research' ? 'retail-research' : 'tasks';
  const scope = params.get('batch') || 'latest';
  if (scope !== currentScope) evidenceFilter = null;
  currentScope = scope;
  showWorkspace(view, false);
  if (view === '1688' && params.has('webQuery')) {
    const field = $('retail-web-form').elements.namedItem('query');
    field.value = params.get('webQuery').slice(0, 80);
    field.focus();
  }
  if (params.get('fallback') === 'import' && (view === 'retail-research' || Object.hasOwn(domesticPlatforms, view))) {
    $('retail-import-heading').focus();
    $('retail-import-heading').scrollIntoView({ block: 'center' });
  }
}

const AUTH_LABEL = {
  valid: '已保存登录态', logging_in: '登录中', expired: '登录已过期',
  unknown: '未登录', captcha_blocked: '需人工验证',
};

async function loadSites() {
  const result = await api('/api/sites');
  const box = $('site-list');
  clearNode(box);
  if (!result.ok) { report(result); return; }
  for (const [siteId, name] of Object.entries(domesticPlatforms)) {
    const site = result.data.find(({ site_id }) => site_id === siteId);
    box.append(renderLoginRow(siteId, name, site));
  }
}

function renderLoginRow(siteId, name, site) {
  const status = site?.auth_status || 'unknown';
  const code = site?.auth_code || (status === 'unknown' ? 'AUTH_REQUIRED' : null);
  const loggingIn = status === 'logging_in';
  const terms = el('input', { type: 'checkbox' });
  const login = el('button', { type: 'button', text: status === 'unknown' ? `登录${name}` : `重新登录${name}` });
  login.disabled = !site?.terms_checked;
  terms.onchange = () => { login.disabled = !terms.checked; };
  async function authorize(suffix, payload, message, button) {
    button.disabled = true;
    try {
      const out = await post(`/api/sites/${siteId}/auth${suffix}`, payload);
      report(out, message);
      if (out.ok && !suffix) startAuthPoll();
      if (out.ok) await Promise.all([loadSites(), loadState()]);
    } catch { toast(`暂时无法更新${name}登录状态`); }
    finally { button.disabled = false; }
  }
  login.onclick = () => authorize('', { termsChecked: terms.checked }, `请在打开的${name}页面登录或扫码`, login);
  const finish = el('button', { type: 'button', text: `确认已登录${name}`, class: 'ghost' });
  finish.onclick = () => authorize('/finish', {}, `已保存${name}登录态`, finish);
  const cancel = el('button', { type: 'button', text: `取消${name}登录`, class: 'ghost' });
  cancel.onclick = () => authorize('/cancel', {}, '已取消本次登录', cancel);
  const attention = siteId === 'taobao' || ['expired', 'captcha_blocked'].includes(status);
  return el('div', { class: `row site-row${attention ? ' attention' : ''}`, id: `site-row-${siteId}`, tabindex: '-1' }, [
    el('strong', { text: name }),
    tag(AUTH_LABEL[status] || status, status === 'valid' ? 'ok' : attention && code ? 'warn' : ''),
    code ? el('code', { class: 'footnote', text: code }) : null,
    !site?.terms_checked ? el('label', { class: 'check' }, [terms, ` 已核验${name}条款`]) : null,
    ...(loggingIn ? [finish, cancel] : [login]),
  ]);
}

function renderTodos(items) {
  const list = $('todo-list');
  list.replaceChildren(...[...items].sort((a, b) => Number(a.done) - Number(b.done)).map((item) => {
    const check = el('input', { type: 'checkbox' }) as HTMLInputElement;
    check.checked = item.done;
    check.addEventListener('change', async () => {
      check.disabled = true;
      try {
        renderTodos(await projectData('/api/todos', { id: item.id, done: check.checked }));
        document.getElementById(`todo-${item.id}`)?.focus();
      } catch (error) {
        check.checked = item.done;
        $('todo-status').textContent = error.message;
      } finally { check.disabled = false; }
    });
    check.id = `todo-${item.id}`;
    const remove = item.done ? el('button', { type: 'button', class: 'ghost', text: '移除', 'aria-label': `移除待办：${item.title}`,
      onclick: (event) => confirmRemoval('移除已完成待办？', item.title, event.currentTarget, async () => {
        renderTodos(await projectData('/api/todos', { id: item.id, remove: true }));
        return document.querySelector('#todo-form input');
      }),
    }) : null;
    return el('li', { class: 'row' }, [el('label', { class: 'grow' }, [check, ` ${item.title}`]), remove]);
  }));
  $('todo-status').textContent = items.length ? `${items.filter((item) => !item.done).length} 项待完成` : '暂无待办。';
}

async function loadTodos() {
  try { renderTodos(await projectData('/api/todos')); }
  catch (error) { $('todo-status').textContent = error.message; }
}


/** 过期提醒：跨 tab 常驻，点按钮直接回配置页并聚焦需授权的站点行。 */
function renderAuthAlert() {
  const names = new Map();
  for (const [id, st] of Object.entries(authStatesCache)) {
    if (Object.hasOwn(domesticPlatforms, id) && st?.status === 'expired') names.set(id, domesticPlatforms[id]);
  }
  const last = runsCache[runsCache.length - 1];
  for (const s of last?.sites || []) {
    if (s.site_id === 'taobao' && authStatesCache.taobao?.status !== 'valid' &&
      (s.status === 'auth_expired' || s.status === 'auth_required')) names.set(s.site_id, '淘宝');
  }
  const box = $('auth-alert');
  if (!names.size) { box.classList.add('hidden'); return; }
  $('auth-alert-go').dataset.site = names.keys().next().value;
  $('auth-alert-text').textContent = `${[...names.values()].join('、')} 的登录态需要重新授权。请到「配置」页点该站的「登录」，本人在打开的浏览器里登录一次；工具不保存、不代填密码。`;
  box.classList.remove('hidden');
}

/**
 * Focus Flow「下一步主卡」：由当前状态推导唯一主行动。
 * 只写新增 DOM；点击动作复用既有按钮 handler，不新增后端调用、不新增确认门。
 * 优先级：采集中 > 登录过期 > 有生效计划 > 无计划。
 */
let previousNextStep = '';
function renderNextStep() {
  const label = $('next-step-label');
  const title = $('next-step-title');
  const desc = $('next-step-desc');
  const actions = $('next-step-actions');
  if (!label || !title || !actions) return;
  const units = activePlan?.units || [];
  const authIssue = units.map(({ site_id }) => ({ site_id, status: authStatesCache[site_id]?.status }))
    .find(({ status }) => ['expired', 'captcha_blocked', 'unknown'].includes(status));
  const key = JSON.stringify([captureRunning, authIssue, units.map(({ keyword }) => keyword), Boolean(activePlan)]);
  if (key === previousNextStep) return;
  previousNextStep = key;
  clearNode(actions);
  let text = '';
  let hint = '';
  let button = null;
  if (captureRunning) {
    label.textContent = '进行中';
    text = '正在采集，可随时停止';
    hint = '已采到的内容会保留，停止不会丢数据。';
    button = el('button', { type: 'button', class: 'ghost', text: '停止采集', onclick: () => $('btn-stop').click() });
  } else if (authIssue) {
    label.textContent = '需要先处理';
    const siteName = domesticPlatforms[authIssue.site_id] || authIssue.site_id;
    text = `${siteName}：${AUTH_LABEL[authIssue.status]}`;
    hint = '请在打开的平台页面完成登录或验证。';
    button = el('button', { type: 'button', text: '去基础配置', onclick: () => switchTab('config') });
  } else if (activePlan) {
    const terms = units.map((u) => u.keyword || '默认入口').join(' / ');
    // 摘要截断：主卡只显示前 2 个检索词，完整范围仍可在采集卡「查看采集范围」展开，不丢信息。
    const brief = terms.length > 60 ? `${terms.slice(0, 60)}…（共 ${units.length} 个，完整范围见下方采集卡）` : terms;
    label.textContent = '下一步';
    text = '按当前生效计划开始采集';
    hint = `检索词：${brief}。计划已确认，采集前无需再确认。`;
    button = el('button', { type: 'button', text: '开始采集', onclick: () => $('btn-capture').click() });
  } else {
    label.textContent = '从零开始';
    text = '还没有生效计划，先写检索词生成一份';
    hint = '每行一个检索词；关注点、反例、预算都可以留空，不阻断。';
    button = el('button', { type: 'button', text: '去编辑计划', onclick: () => $('btn-edit-plan').click() });
    actions.append(el('a', { href: '#config', text: '或先配置站点登录', onclick: (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      switchTab('config');
    } }));
  }
  title.textContent = text;
  desc.textContent = hint;
  if (button) actions.append(button);
}

/** 登录窗口期间的轻量状态轮询；窗口结束或到上限即停止，不构成后台自动采集。 */
function startAuthPoll() {
  if (authPollTimer) return;
  let n = 0;
  authPollTimer = setInterval(async () => {
    if (document.visibilityState !== 'visible') return;
    n += 1;
    const previous = authStatesCache;
    await loadState();
    const loggingIn = Object.values(authStatesCache).some((s) => s.status === 'logging_in');
    if (!loggingIn || n >= AUTH_POLL_MAX) {
      clearInterval(authPollTimer);
      authPollTimer = null;
    }
    if (Object.keys(domesticPlatforms).some((id) => previous[id]?.status !== authStatesCache[id]?.status) || !loggingIn) {
      await loadSites();
    }
  }, 2000); // 示例值，待确认
}

const STATE_TEXT = {
  idle: '待运行', running: '运行中', partial: '部分失败', done: '完成', stopped: '已停止',
  pending: '排队中', disabled: '已跳过', auth_required: '未登录',
  auth_expired: '登录已过期', logging_in: '登录中',
  rule_missing: '规则未回填', captcha_blocked: '已暂停（验证）', failed: '未成功',
  not_started: '未开始',
};

function captureStatusText(site) {
  const status = site.status;
  if (status === 'done') return site.stored ? `完成 · ${site.stored} 条` : `未采到：${site.reason || '页面未返回可用样本'}`;
  if (['failed', 'rule_missing', 'auth_required', 'auth_expired', 'captcha_blocked', 'disabled'].includes(status)) {
    return `未采到：${site.reason || STATE_TEXT[status] || '未成功'}`;
  }
  return STATE_TEXT[status] || status || '待运行';
}

function renderProgress(task) {
  displayedTask = taskKey(task);
  captureRunning = task?.state === 'running';
  $('btn-capture').disabled = !activePlan || captureSubmitting || captureRunning;
  $('btn-stop').disabled = !captureRunning;
  const text = STATE_TEXT[task?.state] || task?.state || '待运行';
  $('task-chip').textContent = text;
  $('task-chip').dataset.state = task?.state || '';
  const resultLink = $('task-results-link');
  resultLink.hidden = !task?.batch_id || task.state === 'running';
  if (!resultLink.hidden) resultLink.href = resultUrl(task.batch_id);
  if (task?.state === 'running') {
    const b = $('tab-badge');
    b.textContent = '运行中';
    b.classList.remove('hidden');
  }
  const box = $('task-progress');
  clearNode(box);
  const sites = task?.sites || [];
  const processed = sites.filter((site) => !['pending', 'running'].includes(site.status)).length;
  const stored = sites.reduce((total, site) => total + (site.stored || 0), 0);
  if (task?.state === 'running' && sites.length) {
    box.append(el('p', { class: 'hint', text: `正在采集，已处理 ${processed} / ${sites.length} 个搜索词，已记录 ${stored} 条。` }));
  }
  for (const s of sites) {
    const missing = ['failed', 'rule_missing', 'auth_required', 'auth_expired', 'captcha_blocked', 'disabled'].includes(s.status) || (s.status === 'done' && !s.stored);
    box.appendChild(el('div', { class: 'row' }, [
      el('span', { class: 'grow', text: [s.name || s.site_id, s.keyword, s.page != null ? `第 ${s.page} 页` : ''].filter(Boolean).join(' · ') }),
      tag(captureStatusText(s), s.status === 'done' && s.stored ? 'ok' : missing ? 'warn' : ''),
      s.stored != null ? el('span', { class: 'footnote', text: `入库 ${s.stored} 条` }) : null,
    ]));
  }
  $('task-message').textContent = task?.message || '';
  renderNextStep();
}

function taskKey(task) {
  return [task?.batch_id, task?.state, task?.ended_at].join('|');
}

function stopPoll() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}
function startPoll() {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    if (document.visibilityState !== 'visible') return;
    const r = await api('/api/capture/status');
    if (r.ok) {
      renderProgress(r.data);
      if (r.data.state !== 'running') {
        stopPoll();
        await loadRuns();
        await loadResults();
        showBadge('本轮已更新');
      }
    }
  }, POLL_MS);
}

async function loadState() {
  try {
    const r = await api('/api/state');
    if (!r.ok) { $('service-state').textContent = '本机服务未就绪'; return; }
    $('service-state').textContent = `本机服务已连接 · schema ${r.data.schemaVersion}`;
    authStatesCache = r.data.authStates || {};
    analysisMode = r.data.analysis_mode || 'agent_assisted';
    renderAnalysisMode();
    await loadResearchStatus();
    renderAuthAlert();
    renderProgress(r.data.task);
    if (r.data.running) startPoll(); else stopPoll();
  } catch {
    $('service-state').textContent = '本机服务未启动';
  }
}

function scopeLabel() {
  if (currentScope === 'latest') return '本轮';
  if (currentScope === 'all') return '累计';
  const i = resultRuns.findIndex((r) => r.batch_id === currentScope);
  return i >= 0 ? `第 ${i + 1} 轮` : '历史轮次';
}
function batchLabel(id) {
  const i = resultRuns.findIndex((r) => r.batch_id === id);
  return i >= 0 ? `#${i + 1}` : '—';
}
function updateScopeButtons() {
  for (const scope of ['latest', 'all']) {
    const button = $(`scope-${scope}`);
    button.setAttribute('aria-pressed', String(currentScope === scope));
    button.classList.toggle('active', currentScope === scope);
  }
  $('scope-select').value = (currentScope === 'latest' || currentScope === 'all') ? '' : currentScope;
}

/** D：把当前轮次的查看状态存起来，切回来时原样还原；只含显示态，不含 resultRows/后端数据。 */
function saveViewState(scope) {
  scopeViewState.set(scope, {
    gapOnly, resultView, counterView, resultPage, resultFilterKey,
    scrollY: window.scrollY,
    evidenceFilter: evidenceFilter ? { ...evidenceFilter } : null,
    selection: [...comparisonSelection.entries()],
  });
}
function restoreViewState(scope) {
  const saved = scopeViewState.get(scope);
  if (saved) {
    gapOnly = saved.gapOnly;
    resultView = saved.resultView;
    counterView = saved.counterView;
    resultPage = saved.resultPage;
    resultFilterKey = saved.resultFilterKey || '';
    evidenceFilter = saved.evidenceFilter ? { ...saved.evidenceFilter } : null;
    comparisonSelection.clear();
    for (const [id, value] of saved.selection) comparisonSelection.set(id, value);
  } else {
    // 首次访问某轮：回到干净默认态（默认即最优）
    gapOnly = false;
    resultView = 'cards';
    counterView = false;
    resultPage = 1;
    resultFilterKey = '';
    evidenceFilter = null;
    comparisonSelection.clear();
  }
  // 同步按钮外观，避免状态还原了但按钮显示旧值
  $('btn-gap').setAttribute('aria-pressed', String(gapOnly));
  $('btn-counter').textContent = counterView ? '返回全部' : '只看非领先';
  $('btn-counter').setAttribute('aria-pressed', String(counterView));
  $('view-cards').setAttribute('aria-pressed', String(resultView === 'cards'));
  $('view-table').setAttribute('aria-pressed', String(resultView === 'table'));
  $('result-cards').hidden = resultView !== 'cards';
  $('result-list').classList.toggle('hidden', resultView !== 'table');
}

async function setScope(scope) {
  if (scope !== currentScope) {
    saveViewState(currentScope);   // 先存当前轮，再切走
    currentScope = scope;
    restoreViewState(scope);       // 还原目标轮（含 evidenceFilter，须在 loadResults 前）
  }
  if (workspaceView === 'results') history.replaceState(null, '', resultUrl(scope));
  updateScopeButtons();
  await loadResults();
  await loadRuns();
  // 滚动位置在 DOM 重建后再还原，且不超过当前页最大可滚动距离。
  const saved = scopeViewState.get(scope);
  if (saved && Number.isFinite(saved.scrollY)) {
    window.scrollTo({ top: Math.min(saved.scrollY, Math.max(0, document.body.scrollHeight - window.innerHeight)), behavior: 'instant' });
  }
}

async function loadRuns() {
  const r = await api('/api/runs');
  runsCache = r.data || [];
  renderAuthAlert();
  resultRuns = runsCache.filter((run) => run.ended_at && run.stored > 0);
  $('runs-count').textContent = String(resultRuns.length);
  const latest = runsCache[runsCache.length - 1];
  const selected = currentScope === 'latest' ? latest : runsCache.find((run) => run.batch_id === currentScope);
  await loadFacts(selected?.batch_id);

  const sel = $('scope-select');
  clearNode(sel);
  sel.appendChild(el('option', { value: '', text: '选择轮次' }));
  const newestFirst = resultRuns.slice().reverse();
  for (let i = 0; i < newestFirst.length; i += 1) {
    const run = newestFirst[i];
    const n = resultRuns.length - i;
    sel.appendChild(el('option', {
      value: run.batch_id,
      text: `#${n} · ${fmtTime(run.started_at)} · ${STATE_TEXT[run.state] || run.state} · ${run.stored || 0} 条`,
    }));
  }
  updateScopeButtons();

  const box = $('run-list');
  clearNode(box);
  if (!resultRuns.length) {
    box.appendChild(el('div', { class: 'hint', text: '暂无有商品入库的采集轮次。' }));
    return;
  }
  for (let i = 0; i < newestFirst.length; i += 1) {
    const run = newestFirst[i];
    const n = resultRuns.length - i;
    const isCurrent = currentScope === run.batch_id || (currentScope === 'latest' && run.batch_id === latest?.batch_id);
    const siteSummary = (run.sites || [])
      .map((s) => `${s.name || s.site_id}：${STATE_TEXT[s.status] || s.status}`)
      .join(' · ');
    const row = el('div', {
      class: `row run-row${isCurrent ? ' current' : ''}`,
      title: '查看这轮采集结果',
      role: 'button',
      tabindex: '0',
    }, [
      el('span', { class: 'grow', text: `#${n} · ${fmtTime(run.started_at)}` }),
      tag(STATE_TEXT[run.state] || run.state || '未开始', run.state === 'done' ? 'ok' : (run.state === 'partial' || run.state === 'not_started') ? 'warn' : ''),
      el('span', { class: 'footnote', text: `${run.stored || 0} 条` }),
      el('span', { class: 'footnote', text: siteSummary || run.message || '' }),
    ]);
    const pick = () => {
      history.pushState(null, '', resultUrl(run.batch_id));
      showWorkspace('results', false);
      window.scrollTo(0, 0);
      void setScope(run.batch_id);
    };
    row.addEventListener('click', pick);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    const remove = run.ended_at && el('button', { type: 'button', class: 'ghost danger',
      text: '删除轮次', 'aria-label': `删除第 ${n} 轮采集`, onclick: (event) => {
        confirmRemoval('删除这轮采集？', '这轮会从历史和商品明细中隐藏，可以恢复。', event.currentTarget, async () => {
          const { opId } = await projectData('/api/run/delete', { batchId: run.batch_id });
          if (currentScope === run.batch_id) await setScope('latest');
          else await Promise.all([loadRuns(), loadResults()]);
          toast('已删除采集轮次。', { restore: async () => {
            await projectData('/api/restore', { opId });
            await setScope(run.batch_id);
          }, purge: { opId, description: '这轮采集及其商品明细将永久删除，无法恢复。' } });
          return $('toast-restore');
        });
      } });
    box.appendChild(el('div', { class: 'run-list-entry' }, [row, remove]));
  }
}

async function loadResults() {
  const request = ++resultRequest;
  const q = new URLSearchParams();
  if (counterView) q.set('counterView', '1');
  q.set('batchId', currentScope);
  if (evidenceFilter) {
    q.set('evidenceBatch', evidenceFilter.batchId);
    if (evidenceFilter.queryId) q.set('evidenceQuery', evidenceFilter.queryId);
    if (evidenceFilter.budgetGroup) q.set('evidenceBudget', evidenceFilter.budgetGroup);
  }
  const r = await api(`/api/results?${q.toString()}`);
  if (request !== resultRequest || !r.ok) return;
  const filterKey = q.toString();
  if (filterKey !== resultFilterKey) resultPage = 1;
  resultFilterKey = filterKey;
  const d = r.data || {};
  if (evidenceFilter?.batchId !== d.activeBatchId) evidenceFilter = null;
  $('product-chart-select').value = evidenceFilter?.queryId || '';
  const cov = d.coverage || {};
  const counts = d.counts || { scope: 0, all: 0, latest: 0 };
  $('latest-count').textContent = String(counts.latest ?? 0);
  $('all-count').textContent = String(counts.all ?? 0);
  $('result-chip').textContent = `${scopeLabel()} ${counts.scope ?? 0} 条`;
  const activeRun = runsCache.find((x) => x.batch_id === d.activeBatchId);
  renderRunOutcome(activeRun, counts.scope);
  const emptyScope = counts.scope === 0 && !d.rows?.length;
  const empty = $('results-empty');
  empty.hidden = !emptyScope;
  if (emptyScope) empty.textContent = activeRun?.state === 'running' ? '采集中，暂无商品数据。'
    : currentScope === 'all' ? '暂无商品数据。' : '本轮暂无商品数据。';
  $('result-detail-section').hidden = emptyScope;
  $('result-visuals').hidden = emptyScope;
  $('btn-pin').disabled = emptyScope && !pinnedSnapshot;
  const plannedQueries = activeRun?.plan_units?.length ? activeRun.plan_units : null;
  const finishedQueries = activeRun?.sites?.filter((site) => site.query_id && site.status === 'done') || [];
  $('scope-note').textContent = activeRun
    ? `${fmtTime(activeRun.started_at)} 开始 · ${activeRun.stored || 0} 条入库`
    : (currentScope === 'all' ? '跨轮次汇总，每行都标了轮次' : '还没有采集记录');
  $('coverage').textContent = [
    `视图：${scopeLabel()}`,
    `覆盖：${cov.site || '未知'}`,
    plannedQueries ? `已完成查询：${finishedQueries.map((site) => site.keyword || '默认入口').join(' / ') || '无'}（${finishedQueries.length}/${plannedQueries.length}）` : `关键词批次：${cov.keywords ?? '未知'}`,
    plannedQueries ? `已完成页数：${finishedQueries.length}` : `页数：${cov.pages ?? '未知'}`,
    `时间范围：${cov.time_span ? cov.time_span.join(' ~ ') : '未知'}`,
    `样本量：${cov.record_count ?? 0}`,
    cov.declaration || '',
    `排序：${d.sortBasis || '未知'}`,
    '经验信号、非预测结论',
  ].join(' · ');

  resultRows = d.rows || [];
  // 可信度四格按当前结果集（接口返回行）计算；关注点透镜读取本轮 intent。
  // 「只看有缺口」是显示层筛选，不改分母；「只看非领先」与检索词/预算筛选在服务端改变结果集，分母随之变化。
  renderTrustStrip();
  void loadFocusLens(currentScope === 'all' ? null : d.activeBatchId);
  $('evidence-controls').classList.toggle('hidden', !evidenceFilter);
  if (evidenceFilter) {
    const label = [evidenceFilter.keyword || '所有检索方向', evidenceFilter.budgetLabel].filter(Boolean).join(' · ');
    $('evidence-status').textContent = `${label} · 当前可见 ${resultRows.length} 条`;
  }
  renderResultTable();
  renderPinnedCard();
}

const comparisonSelection = new Map();

/** W1：一条观察是否"有缺口"——标题/规格/展示价任一未获取即算缺口，不填 0、不删行。 */
function rowHasGap(row) {
  const s = row.snapshot || {};
  const missing = (v) => v == null || v === '';
  return missing(s.title) || missing(s.spec) || missing(s.price);
}

function renderResultTable() {
  const box = $('result-list');
  const cardBox = $('result-cards');
  const actions = $('selection-actions');
  clearNode(box);
  clearNode(cardBox);
  clearNode(actions);

  // 本地"有缺口的"筛选：只改可见行，不改后端 resultRows。
  const visibleRows = gapOnly ? resultRows.filter(rowHasGap) : resultRows;
  renderResultPagination(visibleRows.length);
  const countEl = $('view-count');
  if (countEl) countEl.textContent = `显示 ${visibleRows.length} / ${resultRows.length} 条`;

  const compareStatus = el('span', { class: 'hint', role: 'status' });
  const compare = el('button', { type: 'button', text: '加入核对清单', onclick: () => {
    const candidates = [...comparisonSelection.values()];
    showWorkspace('checklists', true, { title: candidates[0].observation.title?.slice(0, 160) || '商品候选对照', candidates });
    comparisonSelection.clear();
    renderResultTable();
    $('workspace-title').focus();
  } });
  const clear = el('button', { type: 'button', class: 'ghost', text: '取消勾选', onclick: () => {
    comparisonSelection.clear();
    renderResultTable();
  } });
  const updateCompare = () => {
    compare.disabled = clear.disabled = !comparisonSelection.size;
    compareStatus.textContent = `已选 ${comparisonSelection.size} / 3 个候选`;
  };
  updateCompare();
  // W1 修复：操作条挂到双视图之外的共用容器，卡片视图下同样可见可用。
  if (visibleRows.length || comparisonSelection.size) (actions || box).append(compare, clear, compareStatus);
  if (!visibleRows.length) {
    const emptyText = gapOnly ? '当前视图没有带缺口的样本，可关闭筛选查看全部。'
      : evidenceFilter ? '这组条件下暂无可见观察。'
      : counterView ? '当前视图没有可展示的非领先样本，可返回全部。'
      : '本视图暂无商品。可切换历史轮次，或在选品任务发起采集。';
    const target = resultView === 'cards' ? cardBox : box;
    target.append(el('div', { class: 'workspace-empty', text: emptyText }));
    return;
  }
  const first = (resultPage - 1) * resultPageSize;
  const rows = visibleRows.slice(first, first + resultPageSize);
  const tableRows: HTMLElement[] = [];

  for (const row of rows) {
    const s = row.snapshot;
    const isLead = Boolean(row.projection?.is_lead_marker);
    const toggleSelect = (select) => {
      if (!select.checked) comparisonSelection.delete(s.snapshot_id);
      else if (comparisonSelection.size < 3) comparisonSelection.set(s.snapshot_id, {
        batchId: s.batch_id, snapshotId: s.snapshot_id,
        observation: { title: s.title, url: s.source_url, shop: s.shop_name || s.shop, site: snapshotSite(s),
          thumbnail: s.thumbnail, image_url: s.image_url, price: s.price, priceType: s.price_type, spec: s.spec, pageKind: s.page_kind, observedAt: s.as_of },
      });
      else { select.checked = false; compareStatus.textContent = '最多选择 3 个候选，请先取消一项。'; return; }
      updateCompare();
    };
    const markButton = () => el('button', {
      class: 'ghost', text: isLead ? '取消打标' : '打标',
      onclick: async () => {
        const out = await post('/api/marker', { type: 'MARKER_SET', fingerprintId: row.fingerprintId, unset: isLead });
        report(out, isLead ? '已取消打标' : '已标为领先标的');
        await loadResults();
      },
    });
    const deleteButton = () => el('button', { type: 'button', class: 'ghost danger', text: '删除', 'aria-label': `删除商品明细：${s.title || '未取得商品标题'}`,
      onclick: (event) => confirmRemoval('删除这条商品明细？', '只删除本条采集观察，可以恢复。', event.currentTarget, async () => {
        const { opId } = await projectData('/api/snapshot/delete', { batchId: s.batch_id, snapshotId: s.snapshot_id });
        comparisonSelection.delete(s.snapshot_id);
        await Promise.all([loadRuns(), loadResults()]);
        toast('已删除一条商品明细。', { restore: async () => {
          await projectData('/api/restore', { opId });
          await Promise.all([loadRuns(), loadResults()]);
        }, purge: { opId, description: '这条商品明细将永久删除，无法恢复。' } });
        return $('toast-restore');
      }),
    });

    if (resultView === 'cards') {
      const card = el('article', { class: 'result-card' + (isLead ? ' is-lead' : '') + (counterView ? ' is-counter' : '') });
      const top = el('div', { class: 'rc-top' });
      const main = el('div', { class: 'rc-main' });
      const titleP = el('p', { class: 'rc-title' });
      titleP.append(el('button', { type: 'button', text: s.title || '未取得商品标题',
        onclick: (event) => openProductDrawer(s, event.currentTarget) }));
      main.append(titleP);
      const meta = el('div', { class: 'rc-meta' });
      if (isLead) meta.append(el('span', { class: 'rc-flag lead', text: '✓ 领先标的 · 经验信号' }));
      if (counterView) meta.append(el('span', { class: 'rc-flag counter', text: '非领先样本' }));
      meta.append(el('span', {}, [el('b', { text: '店铺：' }), s.shop_name || s.shop || '未获取']));
      meta.append(el('span', {}, [el('b', { text: '站点：' }), snapshotSite(s) || '未获取']));
      main.append(meta);
      top.append(productImageButton(s), main);
      const price = el('div', { class: 'rc-price' });
      price.append(el('span', { class: 'num', text: s.price != null ? `¥${s.price}` : '未获取' }));
      price.append(el('span', { class: 'sales', text: s.sales_display_band || '销量档未获取' }));
      top.append(price);
      card.append(top);
      const foot = el('div', { class: 'rc-foot' });
      foot.append(el('span', {}, [el('b', { text: '规格：' }), s.spec || '未获取']));
      foot.append(el('span', {}, [el('b', { text: '报价：' }), '未获取']));
      const select = el('input', { type: 'checkbox', 'aria-label': `选择候选：${s.title || '未取得商品标题'}`,
        disabled: s.record_status !== 'stored', onchange: () => toggleSelect(select) });
      select.checked = comparisonSelection.has(s.snapshot_id);
      const addLabel = el('label', { class: 'rc-add' }, [select, ' 加入核对']);
      foot.append(addLabel, markButton(), deleteButton());
      card.append(foot);
      if (s.field_status?.price === '值异常') card.append(el('div', { class: 'rc-note', text: '⚠ 价格字段异常，展示值不可直接用于判断。' }));
      cardBox.append(card);
      continue;
    }

    // 表格视图：保留原有列结构与交互
    const select = el('input', { type: 'checkbox', 'aria-label': `选择候选：${s.title || '未取得商品标题'}`,
      disabled: s.record_status !== 'stored', onchange: () => toggleSelect(select) });
    select.checked = comparisonSelection.has(s.snapshot_id);
    tableRows.push(el('tr', {}, [
      el('td', {}, [select]),
      el('td', {}, [productImageButton(s),
        el('button', { class: 'product-link', text: s.title || '未取得商品标题', onclick: (event) => openProductDrawer(s, event.currentTarget) }),
        isLead ? tag('领先标的', 'ok') : null]),
      renderCell('td', s.price ?? '未获取', { class: `price-column ${s.field_status?.price === '值异常' ? 'abnormal' : ''}` }),
      renderCell('td', [s.shop_name || s.shop, snapshotSite(s)].filter(Boolean).join(' / ') || '未获取'),
      renderCell('td', batchLabel(s.batch_id)),
      el('td', {}, [markButton(), deleteButton()]),
    ]));
  }
  // 表格视图：行先收集到数组，再一次性包进 table，避免误吞工具条
  if (resultView === 'table' && tableRows.length) {
    const table = el('table');
    table.appendChild(el('thead', {}, [el('tr', {}, [
      el('th', { text: '对照' }), el('th', { text: '商品' }), el('th', { text: '展示价', class: 'price-column' }),
      el('th', { text: '店铺 / 站点' }), el('th', { text: '轮次' }), el('th', { text: '操作' }),
    ])]));
    const tbody = el('tbody', {}, tableRows);
    table.appendChild(tbody);
    box.append(table);
  }
  const footnote = el('div', { class: 'footnote', text: '「展示销量」是页面展示值，不等于真实销量；采购量也不等于销量。未获取字段留空，不填 0。' });
  (resultView === 'cards' ? cardBox : box).append(footnote);
}

function renderResultPagination(total = resultRows.length) {
  const nav = $('result-pagination');
  clearNode(nav);
  nav.hidden = !total;
  if (nav.hidden) { $('result-page-status').textContent = ''; return; }
  const pageCount = Math.ceil(total / resultPageSize);
  resultPage = Math.min(resultPage, pageCount);
  const first = (resultPage - 1) * resultPageSize + 1;
  const text = `第 ${resultPage} / ${pageCount} 页，显示第 ${first}–${Math.min(first + resultPageSize - 1, total)} 条，共 ${total} 条`;
  $('result-page-status').textContent = text;
  const range = el('span', { class: 'footnote', text });
  const focusTable = () => {
    const heading = $('result-table-title');
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start' });
  };
  const go = (page) => {
    resultPage = page;
    renderResultTable();
    focusTable();
  };
  const pageButtons = el('div', { class: 'result-page-buttons' });
  const button = (label, page, props = {}) => el('button', { type: 'button', class: 'ghost', text: label, ...props, onclick: () => go(page) });
  pageButtons.append(button('上一页', resultPage - 1, { disabled: resultPage === 1 }));
  const pages = new Set([1, pageCount]);
  const low = pageCount <= 7 ? 1 : Math.max(1, Math.min(resultPage - 2, pageCount - 4));
  const high = pageCount <= 7 ? pageCount : Math.min(pageCount, low + 4);
  for (let page = low; page <= high; page += 1) pages.add(page);
  let previous = 0;
  for (const page of [...pages].sort((a, b) => a - b)) {
    if (page - previous > 1) pageButtons.append(el('span', { 'aria-hidden': 'true', text: '…' }));
    pageButtons.append(button(String(page), page, { 'aria-label': `第 ${page} 页`, 'aria-current': page === resultPage ? 'page' : null }));
    previous = page;
  }
  pageButtons.append(button('下一页', resultPage + 1, { disabled: resultPage === pageCount }));
  const size = el('select', { 'aria-label': '每页条数' }, [10, 20, 50].map((count) => el('option', { value: count, text: `${count} 条/页` })));
  size.value = resultPageSize;
  size.addEventListener('change', () => {
    resultPageSize = Number(size.value);
    resultPage = 1;
    renderResultTable();
    focusTable();
  });
  nav.append(range, pageButtons, size);
}

function snapshotSite(snapshot) {
  const site = snapshot.site_id || snapshot.channel || snapshot.platform;
  return site === 'taobao' ? '淘宝' : site;
}

function productImageButton(snapshot, size = 52) {
  const { thumbnail, image_url: imageUrl, title } = snapshot;
  const original = typeof imageUrl === 'string' && /^https:\/\//iu.test(imageUrl) ? imageUrl : null;
  if (!thumbnail && !original) return null;
  return el('button', {
    type: 'button', class: `ghost product-image-button${size > 52 ? ' product-thumbnail-detail' : ''}`,
    'aria-label': title ? `放大图片：${title}` : '放大商品图片',
    ...(!thumbnail && { text: '查看图片' }),
    onclick: (event) => openProductImage(original, thumbnail, title, event.currentTarget),
  }, thumbnail ? [el('img', { class: 'product-thumbnail', src: thumbnail, alt: '', loading: 'lazy', width: size, height: size })] : []);
}

function openProductImage(original, thumbnail, title, opener) {
  const dialog = $('product-image-preview');
  const content = $('product-image-preview-content');
  const image = el('img', { alt: title || '商品图片', referrerpolicy: 'no-referrer' });
  image.addEventListener('error', () => {
    if (thumbnail && image.getAttribute('src') !== thumbnail) {
      image.src = thumbnail;
    } else {
      content.replaceChildren(el('p', { role: 'status', text: '商品图片暂时无法加载。' }));
    }
  });
  $('product-image-preview-title').textContent = title || '商品图片';
  content.replaceChildren(image);
  image.src = original || thumbnail;
  dialog.showModal();
  dialog.addEventListener('close', () => {
    content.replaceChildren();
    if (opener.isConnected) opener.focus();
  }, { once: true });
}

function openProductDrawer(snapshot, opener) {
  const drawer = $('product-detail');
  $('product-detail-title').textContent = snapshot.title || '商品详情';
  const box = $('product-detail-body');
  clearNode(box);
  const photo = productImageButton(snapshot, 160);
  if (photo) box.append(photo);
  const taobaoSearch = snapshotSite(snapshot) === '淘宝' && snapshot.page_kind === 'PG-2';
  const fields = [[taobaoSearch ? '搜索页展示价（整数部分）' : '展示价', snapshot.price],
    ['价格类型', snapshot.price_type ?? (taobaoSearch ? '待核对实际规格价、起步价或活动价' : null)],
    ['规格', snapshot.spec ?? (taobaoSearch ? '到商品原页核对所选规格' : null)],
    ['站点', snapshotSite(snapshot)], ['店铺', snapshot.shop_name || snapshot.shop], ['展示销量', snapshot.sales_display_band],
    ['评价数', snapshot.review_count ?? (taobaoSearch ? '搜索结果未取得，原页待核对' : null)],
    ['采集时间', snapshot.as_of ? fmtTime(snapshot.as_of) : null], ['采集轮次', batchLabel(snapshot.batch_id)]];
  if (taobaoSearch) box.append(el('p', { class: 'hint', text: '来源为淘宝搜索结果。展示付款人数用于初筛，实际销量、质量和退货情况仍需核对。' }));
  box.append(el('dl', { class: 'product-fields' }, fields.flatMap(([label, value]) => [
    el('dt', { text: label }), el('dd', { text: value ?? '未获取' }),
  ])));
  if (snapshot.source_url) box.append(el('a', { class: 'host-launch', href: snapshot.source_url, target: '_blank',
    rel: 'noopener noreferrer', text: '打开商品原页' }));
  drawer.showModal();
  $('product-detail-title').focus();
  drawer.addEventListener('close', () => {
    if (opener?.isConnected) opener.focus();
    else $('result-table-title').focus();
  }, { once: true });
}

function renderRunOutcome(run, sampleCount) {
  const box = $('run-outcome');
  box.dataset.state = currentScope === 'all' ? '' : run?.state || '';
  clearNode(box);
  if (currentScope === 'all') {
    box.textContent = `累计可见 ${sampleCount ?? 0} 条观察`;
    return;
  }
  if (!run) {
    box.textContent = '暂无此轮采集记录。可在生效计划旁开始采集。';
    return;
  }
  const stored = run.stored || 0;
  const status = run.state === 'running' ? '采集中'
    : run.state === 'done' && !stored ? '本轮未取得可用样本'
      : STATE_TEXT[run.state] || '状态未知';
  box.append(el('strong', { text: `${status} · 入库 ${stored} 条` }));
  if (run.plan_units?.length) {
    box.append(el('ul', { class: 'footnote', 'aria-label': '搜索词采集覆盖' }, run.plan_units.map((unit) => {
      const result = (run.sites || []).find((site) => site.query_id === unit.query_id);
      const coverage = result?.status === 'done' ? `已查，入库 ${result.stored ?? 0} 条`
        : ({ running: '采集中', pending: '待采集', failed: '未完成', disabled: '未执行' })[result?.status] || (result ? '未完成' : '无执行记录');
      return el('li', { text: `${unit.keyword}：${coverage}` });
    })));
  }
  const problems = (run.sites || []).filter((site) => site.reason && site.status !== 'done');
  if (problems.length) {
    for (const site of problems) {
      box.append(el('div', { class: 'footnote', text: `${site.keyword || site.name || site.site_id}：${site.reason}` }));
    }
    const authIssue = problems.find((site) => ['auth_required', 'auth_expired', 'captcha_blocked'].includes(site.status));
    if (authIssue) {
      box.append(el('a', { href: `?view=config&site=${encodeURIComponent(authIssue.site_id)}`, text: '去完成站点授权' }));
    }
  } else if (run.state !== 'done' && run.message) {
    box.append(el('div', { class: 'footnote', text: run.message }));
  }
}

async function loadProviderReports(source, selectedReport) {
  const list = document.querySelector(`[data-reports="${source}"]`);
  const view = workspaceView;
  const filter = Object.hasOwn(domesticPlatforms, view) || Object.hasOwn(crossBorderPlatforms, view) ? view : null;
  const request = Symbol();
  reportRequests.set(source, request);
  const isCurrent = () => workspaceView === view && reportRequests.get(source) === request;
  list.textContent = '正在读取调研记录…';
  try {
    const params = new URLSearchParams({ provider: source });
    if (filter) params.set('platform', filter);
    const selected = selectedReport || new URLSearchParams(location.search).get('report');
    if (selected) params.set('report', selected);
    const result = await api(`/api/provider-research?${params}`);
    if (!isCurrent()) return;
    if (!result.ok) throw new Error();
    clearNode(list);
    const reports = (result.data || []).filter((report) =>
      report.provider === source && (!filter || report.platform === filter));
    if (!reports.length) list.textContent = '暂无外部调研记录。';
    for (const report of reports) {
      const names = { fastmoss: 'FastMoss', linkfox: 'LinkFox', taobao_alliance: '淘宝联盟', retail_csv: '表格导入', retail_web: '网页采集' };
      const provider = names[report.provider];
      const retail = ['retail_csv', 'taobao_alliance', 'retail_web'].includes(report.provider);
      const block = el('details', { open: report.id === selected }, [
        el('summary', { text: `${provider} · ${report.platform} / ${report.market} · ${report.query} · ${report.items.length} 条` }),
        el('p', { class: 'footnote', text: `来源：${report.tool} · ${retail ? '观察时间' : '统计时间窗'}：${report.window}` }),
      ]);
      if (!retail) {
        const withPrice = report.items.filter(({ price }) => price != null).length;
        const withPage = report.items.filter(({ url }) => url).length;
        block.append(
          el('p', { class: 'footnote', text: `可核对原页 ${withPage}/${report.items.length} · 有原币报价 ${withPrice}/${report.items.length} · ${report.origin === 'direct_api' ? 'API 直查' : '宿主回传'}` }),
          el('p', { class: 'footnote', text: `搜索覆盖：${report.coverage || '来源未说明'}。样本仅代表本次查询。` }),
          el('p', { class: 'footnote', text: `待核对：${report.caveat || '来源未说明'}` }),
        );
      }
      const rows = el('div', { class: 'list' });
      const selectedItems = new Set();
      const selectionStatus = el('span', { class: 'hint', role: 'status' });
      const compare = el('button', { type: 'button', text: '加入核对清单', disabled: true, onclick: () => {
        const candidates = [...selectedItems].map((item) => ({
          batchId: `${report.provider === 'retail_csv' ? 'retail-import' : 'provider-report'}:${report.id}`,
          snapshotId: `item:${report.items.indexOf(item) + 1}`,
          observation: { title: item.title, keyword: report.query, url: item.url, site: report.platform,
            thumbnail: item.thumbnail, image_url: item.image_url,
            price: item.price, currency: item.currency, priceType: item.price_type, spec: item.spec,
            observedAt: item.observed_at || report.window, source: report.tool,
            shop: item.supplier, minimumOrder: item.minimumOrder, unit: item.unit, tiers: item.tiers },
        }));
        if (candidates.length) showWorkspace('checklists', true, { title: report.query.slice(0, 160), candidates });
      } });
      if (report.items.some(({ url }) => url)) block.append(el('div', { class: 'inline-actions' }, [compare, selectionStatus]));
      function budgetGroup(item) {
        if (item.price == null || item.currency !== 'CNY') return 'unknown';
        return item.price <= report.budget ? 'budget' : 'over';
      }
      function renderItems(group = 'all') {
        clearNode(rows);
        const items = report.items.filter((item) => group === 'all' || budgetGroup(item) === group);
        if (!items.length) rows.append(el('p', { class: 'hint', text: '此分组暂无候选。' }));
        for (const item of items) {
          rows.append(el('div', { class: 'row' }, [
          item.url ? el('input', { type: 'checkbox', checked: selectedItems.has(item), 'aria-label': `选择 ${item.title}`, onchange: (event) => {
            const checkbox = event.currentTarget;
            if (!checkbox.checked) selectedItems.delete(item);
            else if (selectedItems.size < 3) selectedItems.add(item);
            else checkbox.checked = false;
            compare.disabled = !selectedItems.size;
            selectionStatus.textContent = `已选 ${selectedItems.size} / 3 个候选`;
          } }) : null,
          el('div', { class: 'grow' }, [
            productThumbnail(item),
            el('strong', { text: item.title_zh || item.title }),
            item.title_zh && item.title_zh !== item.title
              ? el('div', { class: 'footnote', text: item.title }) : null,
          ]),
          el('span', { class: 'footnote', text: item.price == null ? '价格未提供' : `${item.price} ${item.currency}${item.price_type ? `（${item.price_type}）` : ''}` }),
          item.units_sold == null ? null : el('span', { class: 'footnote', text:
            `${item.sales_basis || (retail ? '来源口径销量' : '销量参考值')} ${item.units_sold}${
              [!retail && !item.sales_basis && '口径未知', item.sales_is_estimate === true && '估算']
                .filter(Boolean).map((label) => `（${label}）`).join('')}` }),
          retail ? el('span', { class: 'footnote', text: item.spec || '规格待核对' }) : null,
          ...[item.supplier, item.minimumOrder == null ? '' : `${item.minimumOrder} ${item.unit || ''}起批`, item.source, item.observed_at, item.note].filter(Boolean).map((text) => el('span', { class: 'footnote', text })),
          priceTiers(item.tiers, item),
          el('div', { class: 'inline-actions' }, [
            item.source_url?.startsWith('https://') && item.source_url !== item.url
              ? el('a', { href: item.source_url, target: '_blank', rel: 'noopener noreferrer',
                text: report.provider === 'fastmoss' ? 'FastMoss 详情' : '数据源详情' }) : null,
            item.url?.startsWith('https://')
              ? el('a', { href: item.url, target: '_blank', rel: 'noopener noreferrer',
                text: report.platform === 'tiktok_shop' ? 'TikTok 商品页' : '商品原页' })
              : el('span', { class: 'footnote', text: item.id }),
            report.platform === 'tiktok_shop' && (item.source_url || item.url)
              ? el('button', { type: 'button', class: 'ghost', text: '复制核验链接', onclick: async () => {
                try { await navigator.clipboard.writeText(item.source_url || item.url); toast('已复制，可粘贴到外部浏览器打开'); }
                catch { toast('无法访问剪贴板，可右键复制链接地址'); }
              } }) : null,
          ]),
          ]));
        }
      }
      if (retail) block.append(el('p', { class: 'hint', text: '运费或优惠待核对，价格以商品页和结算页为准。' }));
      if (retail && report.budget != null) {
        const groups = { budget: `${report.budget} 元及以内`, over: '超预算', unknown: '无可比价格', all: '全部候选' };
        const buttons = el('div', { class: 'inline-actions', role: 'group', 'aria-label': '预算分组' });
        for (const [group, label] of Object.entries(groups)) {
          const count = report.items.filter((item) => group === 'all' || budgetGroup(item) === group).length;
          const button = el('button', { class: 'ghost', type: 'button', 'aria-pressed': String(group === 'budget'),
            text: `${label} ${count} 条`, onclick: () => {
              for (const other of buttons.children) other.setAttribute('aria-pressed', String(other === button));
              renderItems(group);
            } });
          buttons.append(button);
        }
        block.append(buttons);
      }
      renderItems(retail && report.budget != null ? 'budget' : 'all');
      block.append(rows);
      list.append(block);
    }
  } catch {
    if (isCurrent()) list.textContent = '暂时无法读取外部调研记录。';
  }
}

let savedAssistantHost = null;
let assistantConnectionRequest = 0;
function renderAssistantHost(config) {
  assistantConnectionRequest += 1;
  savedAssistantHost = config;
  $('assistant-host').value = config.preference || config.host;
  $('assistant-host-status').textContent = config.host === 'codex'
    ? '网页内生成建议使用本机已登录的 Codex CLI。'
    : 'WorkBuddy 可在宿主对话中使用。网页内生成建议请选择 Codex。';
  $('check-assistant-connection').disabled = false;
  $('assistant-connection-status').textContent = '尚未检测';
}

async function checkAssistantConnection() {
  const request = ++assistantConnectionRequest;
  const button = $('check-assistant-connection');
  const status = $('assistant-connection-status');
  const host = savedAssistantHost?.host;
  button.disabled = true;
  status.textContent = host === 'codex' ? '正在发送一条测试请求，最多等待 45 秒…' : '正在检查 WorkBuddy 对话入口…';
  const labels = {
    connected: 'Codex 已连接，可生成选品建议。',
    cli: '无法启动 Codex CLI，请检查安装或可执行文件路径。',
    login: 'Codex 登录校验失败，请重新登录 CLI 后检测。',
    network: '无法连接 Codex 服务，请检查网络后重试。',
    timeout: 'Codex 45 秒内未返回测试结果，可稍后重试。',
    unavailable: 'Codex 未能返回可用结果，请检查 CLI 后重试。',
    prefill: 'WorkBuddy 对话跳转配置可用，模型连接需在 WorkBuddy 对话中确认。',
    manual: 'WorkBuddy 可通过宿主对话手动使用，当前未配置对话跳转。',
  };
  try {
    const result = await api('/api/assistant-host/check', { method: 'POST', signal: AbortSignal.timeout(50_000) });
    if (request !== assistantConnectionRequest) return;
    if (!result.ok) throw new Error('连接检测失败');
    status.textContent = `${labels[result.data.state] || '连接状态未能确认。'} · ${fmtTime(result.data.checked_at)}`;
  } catch {
    if (request === assistantConnectionRequest) status.textContent = '暂时无法完成检测，请稍后重试。';
  } finally {
    if (request === assistantConnectionRequest) button.disabled = false;
  }
}

const directMarkets = {
  amazon: { US: '美国', GB: '英国', DE: '德国', JP: '日本' },
  tiktok_shop: { US: '美国', GB: '英国', DE: '德国', JP: '日本', TH: '泰国', ID: '印度尼西亚', VN: '越南',
    MY: '马来西亚', PH: '菲律宾', SG: '新加坡', MX: '墨西哥', BR: '巴西', ES: '西班牙', FR: '法国', IT: '意大利' },
  ozon: { RU: '俄罗斯' },
};
function configureResearchForm(view) {
  const form = $('platform-research-form');
  if (form.dataset.platform === view) return;
  form.dataset.platform = view;
  form.elements.market.replaceChildren(...Object.entries(directMarkets[view])
    .map(([value, text]) => el('option', { value, text })));
  form.elements.query.placeholder = view === 'ozon' ? '例如：органайзер（收纳用品）' : '例如：desk organizer';
  form.elements.query.value = '';
  form.querySelector('button[type=submit]').disabled = view !== 'tiktok_shop';
  $('platform-research-status').textContent = '';
  $('research-host-status').textContent = view === 'tiktok_shop'
    ? '正在检查本机 Codex 的 FastMoss 连接…'
    : '正在检查 LinkFox 连接…';
}

async function loadFastMossConnection() {
  let message;
  try {
    const connection = await projectData('/api/direct-research/connection');
    const result = connection.fastmoss ? { ok: true, data: { state: 'key' } } : await api('/api/assistant-host/fastmoss');
    if (!result.ok) throw new Error();
    message = {
      key: 'FastMoss API Key 已配置。查询权限以实际查询为准。',
      workbuddy: '可在 WorkBuddy 查询并回传，或配置 API Key 后直查。',
      registered: '本机 Codex 已登记 FastMoss。查询时使用现有 OAuth 授权。',
      missing: '本机 Codex 尚未登记 FastMoss。请按 OAuth 授权说明配置。',
      unavailable: '暂时无法检查本机 Codex，请确认 Codex CLI 可用。',
    }[result.data.state];
  } catch {
    message = '暂时无法检查本机 Codex 连接。';
  }
  $('fastmoss-connection').textContent = message;
  if (workspaceView === 'tiktok_shop') $('research-host-status').textContent = message;
}

async function loadRetailView(showTaobaoSearch) {
  if (!showTaobaoSearch) {
    await loadProviderReports('retail_csv');
    return;
  }
  await Promise.all([loadProviderReports('taobao_alliance'), loadProviderReports('retail_csv')]);
}

async function loadConnectionStatus() {
  try {
    $('retail-api-state').textContent = (await api('/api/retail/status')).data.configured
      ? '已检测到接口配置。' : '尚未配置接口。';
  } catch { $('retail-api-state').textContent = '暂时无法检查接口状态。'; }
  void loadApiUsage();
}

/** 成本账本只读展示：调用次数 + 配额提示；不含费用金额，不提供自动重试/切源入口。 */
async function loadApiUsage() {
  const box = $('api-usage');
  if (!box) return;
  try {
    const result = await api('/api/api-usage');
    const data = result?.data;
    if (!data?.providers) { box.textContent = '暂无调用记录。'; return; }
    const lines = Object.values(data.providers).map((p: any) => {
      const base = `${p.label}：最近 ${p.total} 条记录（成功 ${p.ok}、空结果 ${p.empty}、配额 ${p.quota}、权限 ${p.denied}、其他失败 ${p.error}）`;
      return p.notice ? `${base}。${p.notice}` : base;
    });
    box.textContent = lines.join('\n');
  } catch {
    box.textContent = '暂时无法读取本机调用记录。';
  }
}

function bind() {
  $('todo-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const input = form.elements.namedItem('title') as HTMLInputElement;
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      renderTodos(await projectData('/api/todos', { title: input.value }));
      input.value = '';
      input.focus();
    } catch (error) { $('todo-status').textContent = error.message; }
    finally { button.disabled = false; }
  });
  $('retail-web-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const platform = workspaceView;
    const button = form.querySelector('button');
    const status = $('retail-web-status');
    button.disabled = true;
    status.textContent = `正在采集${domesticPlatforms[platform]}网页…`;
    try {
      const report = await projectData('/api/retail-web/search', { platform, query: new FormData(form).get('query') });
      if (workspaceView !== platform) return;
      status.textContent = `本轮已保存 ${report.items.length} 条商品观察。`;
      await loadProviderReports('retail_web', report.id);
    } catch (error) {
      if (workspaceView === platform) status.textContent = error.message;
    } finally { button.disabled = false; }
  });
  $('assistant-host').addEventListener('change', async (event) => {
    const select = event.currentTarget;
    const host = select.value;
    select.disabled = true;
    try {
      const result = await post('/api/assistant-host', { host });
      if (result.ok) renderAssistantHost(result.data);
      else { if (savedAssistantHost) renderAssistantHost(savedAssistantHost); report(result); }
    } catch {
      if (savedAssistantHost) renderAssistantHost(savedAssistantHost);
      $('assistant-host-status').textContent = '未能保存选择，请刷新重试。';
    } finally { select.disabled = false; }
  });
  $('check-assistant-connection').addEventListener('click', checkAssistantConnection);
  for (const link of document.querySelectorAll('[data-workspace-link]')) {
    link.addEventListener('click', (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      showWorkspace(link.dataset.workspaceLink);
    });
  }
  // 配置页分组导航：点击切组并滚动到分区顶部（不写 hash，避免与 workspace 路由冲突）
  for (const button of document.querySelectorAll('#config-nav [data-config-goto]')) {
    button.addEventListener('click', () => {
      showConfigGroup(button.dataset.configGoto);
      $('panel-config').scrollIntoView({ block: 'start' });
    });
  }
  window.addEventListener('popstate', () => {
    restoreWorkspace();
    void loadRuns().then(loadResults);
  });
  for (const trigger of document.querySelectorAll('[data-refresh-reports]')) {
    trigger.addEventListener('click', () => loadProviderReports(trigger.dataset.refreshReports));
  }
  for (const kind of ['import', 'search']) {
    $(`retail-${kind}-form`).addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const fields = new FormData(form);
      const view = workspaceView;
      const feedback = $('retail-feedback');
      const submit = form.querySelector('button');
      submit.disabled = true;
      if (kind === 'import') resetWorkbookPreview();
      const preview = kind === 'import' ? {} : null;
      if (preview) workbookPreview = preview;
      feedback.textContent = kind === 'import' ? '正在读取 Excel…' : '正在查询…';
      try {
        const budget = fields.get('budget') ? Number(fields.get('budget')) : null;
        let payload;
        if (kind === 'import') {
          const file = fields.get('file');
          if (file.size > 250_000) throw new Error('请选择 250 KB 以内的 .xlsx 文件');
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = '';
          for (const byte of bytes) binary += String.fromCharCode(byte);
          payload = { workbook: btoa(binary), platform: Object.hasOwn(domesticPlatforms, view) ? view : fields.get('platform') };
        } else {
          payload = { queries: fields.get('queries').split(/\r?\n/), budget };
        }
        const r = await post(kind === 'import' ? '/api/retail/workbook' : '/api/retail/search', payload);
        if (workspaceView !== view || (preview && workbookPreview !== preview)) return;
        if (!r.ok) { feedback.textContent = [r.message, r.hint].filter(Boolean).join('。'); return; }
        if (kind === 'import') {
          const { items, errors } = r.data;
          feedback.textContent = `有效 ${items.length} 行，错误 ${errors.length} 行。`;
          $('retail-preview').hidden = false;
          for (const { row, problems } of errors) {
            $('retail-preview-errors').append(el('li', { text: `第 ${row} 行：${problems.join('；')}` }));
          }
          $('retail-confirm').hidden = !items.length;
          $('retail-confirm').textContent = `确认导入 ${items.length} 行`;
          preview.payload = payload;
        } else {
          feedback.textContent = r.data.map((row) => `${row.query}：${row.report ? row.report.items.length + ' 条' : row.message || '没有返回候选'}`).join(' · ');
          await loadProviderReports('taobao_alliance', r.data.find((row) => row.report)?.report.id);
        }
      } catch (error) {
        if (workspaceView === view && (!preview || workbookPreview === preview)) {
          feedback.textContent = error.message || '操作未完成';
        }
      }
      finally { submit.disabled = false; }
    });
  }
  $('retail-import-form').addEventListener('change', resetWorkbookPreview);
  $('retail-confirm').addEventListener('click', async (event) => {
    const preview = workbookPreview;
    if (!preview?.payload) return;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await post('/api/retail/workbook', { ...preview.payload, confirm: true });
      if (workbookPreview !== preview) return;
      if (!result.ok) throw new Error(result.message);
      $('retail-import-form').reset();
      resetWorkbookPreview();
      $('retail-feedback').textContent = `已导入 ${result.data.items.length} 行。`;
      await loadProviderReports('retail_csv', result.data.id);
    } catch (error) {
      if (workbookPreview === preview) $('retail-feedback').textContent = error.message || '导入未完成';
    } finally { button.disabled = false; }
  });
  $('check-fastmoss-connection').addEventListener('click', loadFastMossConnection);
  $('check-linkfox-connection').addEventListener('click', checkLinkFoxConnection);
  for (const provider of ['linkfox', 'fastmoss']) {
    const status = $(`${provider}-connection`);
    $(`${provider}-key-form`).addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = $(`${provider}-api-key`);
      try {
        await projectData('/api/direct-research/connection', { provider, key: input.value });
        input.value = '';
        status.textContent = 'API Key 已应用。查询权限以实际查询为准。';
      } catch (error) { status.textContent = error.message; }
    });
    $(`test-${provider}-api`).addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      status.textContent = '正在测试查询…';
      try {
        const result = await projectData('/api/direct-research/test', { provider });
        status.textContent = `测试完成，返回 ${result.count} 条商品。`;
      } catch (error) { status.textContent = error.message; }
      finally { button.disabled = false; void loadApiUsage(); }
    });
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-install-skill]')) {
    button.addEventListener('click', async () => {
      button.disabled = true;
      const status = $('skill-install-status');
      try {
        const result = await post('/api/assistant-host/install-skill', { host: button.dataset.installSkill });
        status.textContent = result.ok ? 'Skill 已安装。' : [result.message, result.hint].filter(Boolean).join('。');
      } catch (error) { status.textContent = error.message; }
      finally { button.disabled = false; }
    });
  }
  $('platform-research-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const platform = form.dataset.platform;
    if (!Object.hasOwn(directMarkets, platform)) return;
    const status = $('platform-research-status');
    const submit = form.querySelector('button[type=submit]');
    submit.disabled = true;
    status.textContent = '正在查询商品…';
    try {
      const connection = await projectData('/api/direct-research/connection');
      const route = platform === 'tiktok_shop' && !connection.fastmoss ? '/api/host-research/search' : '/api/direct-research/search';
      const result = await post(route, {
        platform, market: fields.get('market'), query: fields.get('query'), limit: Number(fields.get('limit')),
      });
      if (workspaceView !== platform) return;
      if (!result.ok) throw new Error([result.message, result.hint].filter(Boolean).join('。'));
      if (!result.data) { status.textContent = '本次没有匹配商品。'; return; }
      status.textContent = `本轮找到并保存了 ${result.data.items.length} 条商品。`;
      await loadProviderReports(result.data.provider, result.data.id);
    } catch (error) { if (workspaceView === platform) status.textContent = error.message || '查询未完成'; }
    finally { if (workspaceView === platform) submit.disabled = false; }
  });

  for (const view of ['config', 'workbench']) {
    $(`tab-${view}`).addEventListener('click', (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      switchTab(view);
    });
  }
  $('scope-latest').addEventListener('click', () => setScope('latest'));
  $('scope-all').addEventListener('click', () => setScope('all'));
  $('scope-select').addEventListener('change', (e) => { if (e.target.value) setScope(e.target.value); });
  $('btn-pin').addEventListener('click', () => {
    // 已钉住时按钮统一为「取消钉住」：钉住后主区就是用来切轮对照的，再点即撤销。
    if (pinnedSnapshot) unpinRound();
    else pinCurrentRound();
    syncPinButton();
  });
  $('btn-clear-evidence').addEventListener('click', async () => {
    evidenceFilter = null;
    await loadResults();
    $('result-chart-filters').querySelector('button')?.focus({ preventScroll: true });
  });
  for (const node of document.querySelectorAll('input[name="analysis-mode"]')) {
    node.addEventListener('change', async (e) => {
      const radios = document.querySelectorAll<HTMLInputElement>('input[name="analysis-mode"]');
      radios.forEach((radio) => { radio.disabled = true; });
      try {
        const result = await post('/api/settings', { analysis_mode: e.target.value });
        if (result.ok) analysisMode = result.data.mode;
        report(result);
      } catch { toast('暂时无法保存分析方式', { error: true }); }
      finally { renderAnalysisMode(); radios.forEach((radio) => { radio.disabled = false; }); }
    });
  }

  $('auth-alert-go').addEventListener('click', async () => {
    switchTab('config');
    await loadSites();
    const site = $('auth-alert-go').dataset.site;
    const row = site ? $(`site-row-${site}`) : document.querySelector('.site-row.attention');
    if (row) { row.scrollIntoView({ block: 'center' }); row.focus(); }
    toast('已到配置页，点该站的「重新登录授权」即可');
  });

  $('btn-capture').addEventListener('click', async () => {
    if (!activePlan || captureSubmitting) return;
    captureSubmitting = true;
    $('btn-capture').disabled = true;
    $('task-message').textContent = '正在提交采集…';
    try {
      const r = await post('/api/workbench-capture', { expectedPlanId: activePlan.plan_id });
      report(r, r.ok ? '本轮采集已结束，可查看本轮结果' : '');
      if (r.ok) {
        currentScope = r.data.batchId;
        $('task-results-link').href = resultUrl(currentScope);
      }
      await Promise.all([loadState(), loadRuns(), loadEffectivePlan()]);
      await loadResults();
    } catch {
      toast('未能读取采集状态，请查看采集记录');
    } finally {
      captureSubmitting = false;
      $('btn-capture').disabled = !activePlan || captureRunning;
    }
  });
  $('btn-edit-plan').addEventListener('click', () => {
    $('professional-plan').open = true;
    if (!pendingDraft && !draftEdited && activePlan) {
      const draft = activePlan.plan_id === savedProfessionalPlanId ? savedProfessionalDraft : null;
      fillProfessionalDraft(draft || { queries: activePlan.units.map((unit) => unit.keyword), max_price: activePlan.max_price });
    }
    $('pro-queries').focus();
  });
  $('professional-plan-form').addEventListener('input', () => {
    draftEdited = true;
    $('btn-pro-plan-confirm').disabled = true;
    $('pro-plan-state').textContent = '有未保存的修改，请重新生成草案';
  });
  $('professional-plan-form').addEventListener('submit', async (e) => { e.preventDefault(); await draftProfessionalPlan(); });
  $('btn-pro-plan-confirm').addEventListener('click', confirmProfessionalPlan);
  $('btn-stop').addEventListener('click', async () => {
    report(await post('/api/capture/stop', {}), '已请求停止');
    await loadState();
  });

  // W1 领先优先：按钮即开关语义；幂等设值后重拉结果让排序真正生效，不整页 reload（保住 D 的按轮次查看状态）。
  // 服务端 temp-sort 仍是排序的唯一事实源：每次发命令后重拉读的就是服务端结果；刷新恢复默认由 init 的 session/reset 负责。
  $('btn-temp-off').addEventListener('click', async () => {
    const button = $('btn-temp-off');
    const wasOn = button.getAttribute('aria-pressed') === 'true';
    await post('/api/temp-sort', { value: wasOn }); // 当前开→关(value:true)；当前关→恢复(value:false)
    button.setAttribute('aria-pressed', String(!wasOn));
    button.textContent = wasOn ? '已关闭领先优先 · 点按恢复' : '领先标的优先';
    await loadResults();
    toast(wasOn ? '已临时关闭领先标的优先，按原序显示；刷新页面会恢复默认。' : '已恢复领先标的优先排序。');
  });
  $('btn-counter').addEventListener('click', async () => {
    evidenceFilter = null;
    counterView = !counterView;
    $('btn-counter').textContent = counterView ? '返回全部' : '只看非领先';
    $('btn-counter').setAttribute('aria-pressed', String(counterView));
    await loadResults();
  });
  // 本地筛选：有缺口的只改显示、不改 resultRows 与分母；counterView 走服务端，会改变结果集与分母
  $('btn-gap').addEventListener('click', () => {
    gapOnly = !gapOnly;
    $('btn-gap').setAttribute('aria-pressed', String(gapOnly));
    resultPage = 1;
    renderResultTable();
  });
  // W1 视图切换：卡片 / 表格，只切渲染方式
  const syncViewButtons = () => {
    $('view-cards').setAttribute('aria-pressed', String(resultView === 'cards'));
    $('view-table').setAttribute('aria-pressed', String(resultView === 'table'));
    $('result-cards').hidden = resultView !== 'cards';
    $('result-list').classList.toggle('hidden', resultView !== 'table');
  };
  $('view-cards').addEventListener('click', () => { resultView = 'cards'; syncViewButtons(); renderResultTable(); });
  $('view-table').addEventListener('click', () => { resultView = 'table'; syncViewButtons(); renderResultTable(); });
  syncViewButtons();

  $('btn-undo').addEventListener('click', async () => {
    report(await post('/api/undo', {}), '已撤销，可按 Ctrl/⌘+Z 或点「恢复」');
    await loadResults();
  });
  $('btn-restore').addEventListener('click', async () => {
    report(await post('/api/restore', {}), '已恢复');
    await Promise.all([loadState(), loadSites(), loadResults(), loadRuns(), loadEffectivePlan(), loadProfessionalPlan()]);
    if ($('deleted-collections').open) await loadDeletedCollections();
  });
  $('deleted-collections').addEventListener('toggle', (event) => {
    if (event.currentTarget.open) void loadDeletedCollections();
  });

  const clearDialog = $('clear-confirm');
  const cancelClear = $('btn-clear-no');
  const confirmClear = $('btn-clear-yes');
  $('toast-close').addEventListener('click', () => $('toast').classList.remove('show'));
  let clearOpener: HTMLElement | null = null;
  const openClear = (event: Event) => {
    clearOpener = event.currentTarget as HTMLElement;
    $('clear-error').textContent = '';
    clearDialog.showModal();
    cancelClear.focus();
  };
  $('btn-clear').addEventListener('click', openClear);
  $('btn-clear-results').addEventListener('click', openClear);
  cancelClear.addEventListener('click', () => clearDialog.close());
  clearDialog.addEventListener('close', () => clearOpener?.focus());
  clearDialog.addEventListener('cancel', (event) => {
    if (confirmClear.disabled) event.preventDefault();
  });
  $('btn-clear-yes').addEventListener('click', async () => {
    confirmClear.disabled = cancelClear.disabled = true;
    try {
      const r = await post('/api/clear', { confirmToken: 'clear-all-inline-confirm' });
      if (!r.ok) throw new Error([r.message, r.hint].filter(Boolean).join('。'));
      comparisonSelection.clear();
      clearDialog.close();
      report(r, '已清空；可恢复区保留，点「恢复」或按 Ctrl/⌘+Z 可救回');
      currentScope = 'latest';
      evidenceFilter = null;
      const url = new URL(location.href);
      url.searchParams.delete('batch');
      history.replaceState(null, '', url);
      await Promise.all([loadState(), loadResults(), loadRuns(), loadEffectivePlan(), loadProfessionalPlan()]);
    } catch (error) {
      if (clearDialog.open) $('clear-error').textContent = error.message;
      else toast('暂时无法刷新结果', { error: true });
    } finally {
      confirmClear.disabled = cancelClear.disabled = false;
      if (clearDialog.open) cancelClear.focus();
    }
  });

  document.addEventListener('keydown', async (e) => {
    if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
    const target = e.target;
    const editing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName));
    if (editing) return;
    if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      const arrowAllowed = target === document.body || target === $('tab-workbench') || target === $('tab-config');
      const view = e.key === '1' || (arrowAllowed && e.key === 'ArrowLeft') ? 'workbench'
        : e.key === '2' || (arrowAllowed && e.key === 'ArrowRight') ? 'config' : null;
      if (view) {
        e.preventDefault();
        switchTab(view);
        $(`tab-${view}`).focus();
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      report(await post('/api/restore', {}), '已恢复');
      await Promise.all([loadState(), loadSites(), loadResults(), loadRuns(), loadEffectivePlan(), loadProfessionalPlan()]);
    }
  });
}

async function init() {
  const boot = await api('/api/bootstrap');
  sessionToken = boot.data?.token || '';
  bind();
  void renderDecisionSettings($('decision-policy-settings'), projectData);
  api('/api/assistant-host').then((result) => {
    if (!result.ok) throw new Error();
    renderAssistantHost(result.data);
    $('assistant-host').disabled = false;
  }).catch(() => {
    $('assistant-host-status').textContent = '暂时无法读取 AI 配置。';
  });
  await post('/api/session/reset', {}); // 页面 load 复位临时排序，不依赖会话存储
  const params = new URLSearchParams(location.search);
  restoreWorkspace();
  await Promise.all([loadState(), loadSites(), loadRuns(), loadEffectivePlan()]);
  await loadProfessionalPlan();
  await loadResults();
  syncPinButton(); // 刷新恢复钉住态后，工具栏按钮与 aria-pressed 必须同步
  if (workspaceView === 'results' && params.has('observation')) {
    const selected = resultRows.find(({ snapshot }) => snapshot.snapshot_id === params.get('observation') && snapshot.record_status === 'stored');
    if (selected) openProductDrawer(selected.snapshot, $('result-table-title'));
    else report({ ok: false, message: '该条观察已无法查看。' });
    const url = new URL(location.href);
    url.searchParams.delete('observation');
    history.replaceState(null, '', url);
  }
  if (params.get('view') === 'config' && params.get('site')) {
    const row = $(`site-row-${params.get('site')}`);
    if (row) {
      row.tabIndex = -1;
      row.scrollIntoView({ block: 'center' });
      row.focus();
    }
  }
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    // 计划 / 调研状态只在工作台（results/tasks）有展示位，其余视图不必每轮拉。
    // 采集进度兜底仍需跨视图：切到配置页时采集可能在后台完成，必须继续刷新 badge 与结果。
    if (workspaceView === 'results' || workspaceView === 'tasks') {
      loadResearchStatus().catch(() => {});
      loadEffectivePlan().catch(() => {});
    }
    if (!pollTimer) {
      api('/api/capture/status').then((r) => {
        if (!r.ok || taskKey(r.data) === displayedTask) return;
        renderProgress(r.data);
        if (r.data.state === 'running') startPoll();
        else return loadRuns().then(loadResults);
      }).catch(() => {});
    }
  }, 3000);
}

init();
