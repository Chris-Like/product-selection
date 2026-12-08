import { el, clearNode, renderSupplyFacts } from './lib/render.js';
import { selectionOverrides } from './lib/selection-profile.js';
import { confirmRemoval } from './lib/confirm-removal.js';
import { platformPicker, platformCards, platforms } from './lib/assistant-platforms.js';
import { codexLaunchUrl } from './lib/provider-launch.js';

const step = document.querySelector('#guide-step');
const stages = document.querySelector('#guide-stages');
const panel = document.querySelector('#guide-body');
const message = document.querySelector('#guide-message');
const nextCard = document.querySelector('#guide-next');
const nextBody = document.querySelector('#guide-next-body');
const nextToggle = document.querySelector('#guide-next-toggle');
const platformResults = document.querySelector('#guide-platform-results');
let sessionId = new URLSearchParams(location.search).get('session');
let endpoint;
let platformView;
const draftKey = () => `auto-pick-assistant-draft:${sessionId || 'new'}`;
const configUrl = (site) => {
  const params = new URLSearchParams({ view: 'config' });
  if (sessionId) params.set('assistant', sessionId);
  if (site) params.set('site', site);
  return `/?${params}`;
};

function setSession(id) {
  if (sessionId !== id) {
    platformView = null;
    platformResults.hidden = true;
    clearNode(platformResults);
  }
  sessionId = id;
  endpoint = `/api/assistant-guide/${encodeURIComponent(id)}`;
  document.querySelector('#assistant-workbench').href = `/?assistant=${encodeURIComponent(id)}`;
  document.querySelector('#assistant-settings').href = configUrl();
}

function getPlatformView(draft, results = {}) {
  if (!draft?.guided_platforms?.some(({ platform }) => platform !== 'taobao')) return null;
  if (!platformView) {
    platformView = platformCards(platformResults, draft.guided_platforms, request, endpoint, configUrl);
    platformView.seed(draft.queries[0] || '');
    platformView.paint(results);
    if (Object.values(results).some((row) => row.state === 'running')) {
      const view = platformView;
      const stop = watchCapture(({ platformResults: current = {} }) => {
        if (view !== platformView) { stop(); return; }
        view.paint(current);
        if (!Object.values(current).some((row) => row.state === 'running')) stop();
      });
    }
  }
  return platformView;
}

function renderPlatformOnly(payload) {
  showStage(5, '多平台查询');
  panel.replaceChildren(el('p', { text: payload.draft.requirements }),
    el('p', { class: 'hint', text: '各平台独立查询。可在对应结果卡修改搜索词并单独重试。' }));
  nextCard.hidden = false;
}

let historyRequest = 0;
async function loadAssistantHistory() {
  const reading = ++historyRequest;
  const status = document.querySelector('#guide-history-status');
  const list = document.querySelector('#guide-history-list');
  try {
    const entries = await request('/api/assistant-history');
    if (reading !== historyRequest) return;
    document.querySelector('#guide-history-title').textContent = `历史采集（${entries.length} 轮）`;
    status.textContent = entries.length ? '' : '暂无已结束的助手采集。';
    list.replaceChildren(...entries.map((entry) => {
      const href = `/assistant.html?session=${encodeURIComponent(entry.sessionId)}`;
      const when = new Date(entry.endedAt);
      return el('div', { class: 'row' }, [
        el('a', { href, class: 'grow', text: entry.title,
          ...(entry.sessionId === sessionId && { 'aria-current': 'page' }) }),
        el('span', { class: 'footnote', text: `${Number.isNaN(when.getTime()) ? '' : when.toLocaleString('zh-CN') } · ${entry.count} 条观察` }),
        el('a', { href: `/?batch=${encodeURIComponent(entry.batchId)}&assistant=${encodeURIComponent(entry.sessionId)}#results`, text: '商品明细' }),
        el('button', { type: 'button', class: 'ghost danger', text: '删除轮次', 'aria-label': `删除轮次：${entry.title}`,
          onclick: (event) => confirmRemoval('删除这轮采集？', '轮次及其商品明细会从列表中隐藏，可以恢复。', event.currentTarget, async () => {
            const { opId } = await request('/api/run/delete', { batchId: entry.batchId });
            if (sessionId === entry.sessionId) render(await request(endpoint));
            await loadAssistantHistory();
            const feedback = el('span', { role: 'status' });
            const restore = action('恢复这轮', async () => {
              await request('/api/restore', { opId });
              if (sessionId === entry.sessionId) render(await request(endpoint));
              await loadAssistantHistory();
              document.querySelector('#guide-history-title').focus();
            }, feedback);
            const permanent = el('button', { type: 'button', class: 'ghost danger', text: '永久删除',
              onclick: (click) => confirmRemoval('永久删除这轮采集？', '这轮采集及其商品明细将永久删除，无法恢复。', click.currentTarget, async () => {
                await request('/api/collection/purge', { opId, confirm: true });
                status.textContent = '已永久删除采集轮次。';
                return document.querySelector('#guide-history-title');
              }),
            });
            status.replaceChildren('已删除采集轮次。 ', restore, permanent, feedback);
            return restore;
          }),
        }),
      ]);
    }));
  } catch {
    if (reading === historyRequest) status.textContent = '暂时无法读取助手历史，可先查看工作台的采集轮次。';
  }
}

async function request(path, body, signal) {
  const token = body ? (await request('/api/bootstrap', undefined, signal)).token : null;
  const response = await fetch(path, body ? {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-auto-pick-token': token },
    body: JSON.stringify(body),
    signal,
  } : { signal });
  const result = await response.json().catch(() => null);
  if (response.status === 404 && path === '/api/assistant-guide' && body) {
    throw new Error('当前选品台服务没有加载新接口。请在最新项目目录重启 npm start，再回到本页重试。');
  }
  if (!response.ok || !result?.ok) throw new Error(result?.message || '本机选品服务暂时不可用，请刷新重试。');
  return result.data;
}

function action(text, work, status = message) {
  const button = el('button', { type: 'button', text });
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    status.textContent = '';
    try { await work(); }
    catch (error) { status.textContent = error.message; }
    finally {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  });
  return button;
}

function showStage(current, title) {
  stages.hidden = false;
  for (const [index, item] of Array.from(stages.children).entries()) {
    const number = index + 1;
    item.classList.toggle('complete', number < current);
    if (number === current) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
    item.firstElementChild.textContent = number < current ? '✓' : number;
  }
  step.textContent = title;
}

function codexFallback(session) {
  const status = el('p', { role: 'status', class: 'hint' });
  const open = el('a', { class: 'host-launch', text: '去 Codex 对话继续', hidden: true });
  const id = session.session_id;
  const sessionEndpoint = `/api/assistant-guide/${encodeURIComponent(id)}`;
  const prompt = `使用 auto-pick-studio Skill 的「从本机草案继续」流程继续选品。session_id=${JSON.stringify(id)}。请读取本轮需求、预算、平台、目的和偏好，在同一会话写回 AI 建议，并给我回到助手的链接。先等我确认，别开始采集。`;
  function applyReturn(current) {
    if (!block.isConnected) return true;
    if (current.session.version <= session.version || current.session.state !== 'plan_draft' || current.draft?.local_fallback) return false;
    render(current);
    step.focus();
    return true;
  }
  const check = action('检查 Codex 回传', async () => {
    if (!applyReturn(await request(sessionEndpoint))) status.textContent = '建议尚未写回。可以继续使用当前草案。';
  }, status);
  check.classList.add('ghost');
  check.hidden = true;
  const block = el('div', {}, [el('div', { class: 'inline-actions' }, [open, check]), status]);
  void request('/api/assistant-host').then((config) => {
    if (config.host !== 'codex' || !config.workspace) return;
    open.href = codexLaunchUrl(config, prompt);
    open.hidden = check.hidden = false;
  }).catch(() => {});
  let stopWaiting;
  open.addEventListener('click', () => {
    stopWaiting?.();
    status.textContent = '请在 Codex 对话发送已填好的消息。建议写回后，本页会自动更新。';
    const deadline = Date.now() + 5 * 60_000;
    stopWaiting = watchCapture((current) => {
      if (!block.isConnected || Date.now() >= deadline) {
        stopWaiting();
        if (block.isConnected) status.textContent = '自动等待已结束，可点击「检查 Codex 回传」。';
        return;
      }
      if (applyReturn(current)) stopWaiting();
    }, sessionEndpoint);
  });
  return block;
}

function captureProgress(run, queryCount) {
  const completed = (run?.sites || []).filter((item) => !['pending', 'running'].includes(item.status)).length;
  const total = run?.plan_units?.length || queryCount;
  return run?.state === 'running'
    ? `正在采集，已处理 ${completed} / ${total} 个搜索词，已记录 ${run.stored || 0} 条。`
    : '正在准备采集…';
}

function watchCapture(onUpdate, url = endpoint) {
  let stopped = false;
  let timer;
  async function poll() {
    try {
      if (document.visibilityState === 'visible') {
        const payload = await request(url);
        if (!stopped) await onUpdate(payload);
      }
    } catch {
      // 保留最近一次状态，等待本机服务恢复连接。
    }
    if (!stopped) timer = setTimeout(poll, 1500);
  }
  timer = setTimeout(poll, 500);
  return () => { stopped = true; clearTimeout(timer); };
}

function captureStopControl(id) {
  const feedback = el('span', { class: 'hint', role: 'status' });
  const button = el('button', { type: 'button', class: 'ghost danger', text: '停止采集' });
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const { stopped } = await request('/api/capture/stop', { sessionId: id });
      feedback.textContent = stopped ? '正在停止，已保存的商品会保留。' : '当前没有可停止的采集，正在检查最新状态。';
      button.disabled = stopped;
    } catch (error) {
      feedback.textContent = error.message;
      button.disabled = false;
    }
  });
  return el('div', { class: 'inline-actions' }, [button, feedback]);
}

nextToggle.addEventListener('click', () => {
  nextBody.hidden = !nextBody.hidden;
  nextToggle.setAttribute('aria-expanded', String(!nextBody.hidden));
  if (nextBody.hidden) return;
  const goal = nextBody.querySelector('#assistant-intake') || renderIntake(nextBody);
  goal.focus();
});

function renderResult({ session, draft, run, facts, capture_error }) {
  if (run?.ended_at && !run.deleted_at) void loadAssistantHistory();
  showStage(5, '采集结果');
  clearNode(panel);
  panel.append(el('p', { text: draft.requirements }));
  if (run?.deleted_at) {
    panel.append(el('p', { text: '这轮采集已删除，可在专业工作台的基础配置中恢复。' }));
    nextCard.hidden = false;
    return;
  }
  if (!run) {
    const notice = el('div', { class: 'inline-actions' });
    panel.append(el('p', { text: capture_error?.message || '本轮还没有采集记录。' }),
      action('开始采集', async () => {
        const result = await capture(session.version - 1, draft.queries.length, notice);
        if (result) {
          renderResult({ session, draft, ...result });
          step.focus();
        }
      }), notice);
    nextCard.hidden = false;
    return;
  }
  if (run.state === 'running' && !run.ended_at) {
    const progress = el('p', { class: 'guide-outcome', dataset: { state: 'running' }, role: 'status', text: captureProgress(run, draft.queries.length) });
    panel.append(progress, captureStopControl(session.session_id));
    const stop = watchCapture((payload) => {
      if (payload.run?.ended_at) {
        stop();
        renderResult(payload);
      } else {
        const text = captureProgress(payload.run, draft.queries.length);
        if (progress.textContent !== text) progress.textContent = text;
      }
    });
    return;
  }
  const status = { done: '采集完成', partial: '采集部分完成', stopped: '采集已停止',
    not_started: '采集未开始' }[run.state] || '请查看本轮状态';
  panel.append(el('div', { class: 'guide-outcome', dataset: { state: run.state }, role: 'status' }, [
    el('strong', { text: run.state === 'partial' && !run.stored ? '本轮未采到商品' : status }),
    el('span', { text: `本轮共采集 ${run.stored || 0} 条商品观察。` }),
  ]));
  if (run.state === 'done' && !run.stored) {
    panel.append(el('p', { class: 'hint', text: '这轮搜索没有返回商品，可以换一组搜索词再试。' }));
  } else if (run.state !== 'done' && (capture_error?.message || run.message)) {
    panel.append(el('p', { class: 'hint', text: capture_error?.message || run.message }));
  }
  if (facts?.budget && facts.raw_observation_count) {
    const budget = facts.budget;
    panel.append(el('p', { text: `按页面展示价统计，${budget.max_price} 元及以内 ${budget.at_or_below} 条，超预算 ${budget.above} 条，缺可比价格 ${budget.unavailable} 条。` }));
  }
  if (facts?.selection_exclusions?.length) {
    panel.append(el('p', { class: 'hint',
      text: `有 ${facts.selection_exclusions.length} 条观察的标题命中带电商品排除条件，原始记录已保留。` }));
  }
  const supply = facts && renderSupplyFacts(facts);
  if (supply) panel.append(supply);
  for (const item of run.sites || []) {
    if (item.status !== 'done' && item.reason) {
      panel.append(el('p', { class: 'hint', text: `${item.keyword || item.name}：${item.reason}` }));
    }
  }
  if (run.batch_id && run.stored > 0) {
    const params = new URLSearchParams({ batch: run.batch_id, assistant: sessionId });
    panel.append(el('a', { href: `/?${params}#results`, text: '查看本轮商品明细' }));
  }
  // Focus Flow：结果卡内直接给「再找一个商品」主按钮，常用操作 2 次点击内可达。
  // 复用底部折叠的需求卡（nextToggle + renderIntake），不新增 tab / 弹窗 / 后端调用。
  panel.append(el('div', { class: 'inline-actions' }, [
    el('button', { type: 'button', text: '＋ 再找一个商品', onclick: () => {
      nextCard.hidden = false;
      if (nextBody.hidden) nextToggle.click();
      nextCard.scrollIntoView({ block: 'nearest' });
    } }),
  ]));
  nextCard.hidden = false;
}

async function capture(version, queryCount, notice) {
  message.textContent = captureProgress(null);
  const control = captureStopControl(sessionId);
  notice.after(control);
  const stop = watchCapture(({ run }) => {
    const progress = run?.ended_at ? '正在汇总采集结果…' : captureProgress(run, queryCount);
    if (message.textContent !== progress) message.textContent = progress;
  });
  try {
    const result = await request(endpoint, { action: 'capture', expectedVersion: version });
    if (result.setup) {
      message.textContent = result.setup.message;
      clearNode(notice);
      notice.append(el('a', { href: configUrl(result.setup.site_id), target: '_blank', rel: 'noopener', text: '打开站点设置' }),
        el('span', { class: 'hint', text: ' 设置完成后，回来再点「开始采集」。' }));
      return null;
    }
    message.textContent = '';
    return result;
  } catch (error) {
    const current = await request(endpoint).catch(() => null);
    if (current?.run) {
      message.textContent = '';
      return current;
    }
    throw error;
  } finally {
    stop();
    control.remove();
  }
}

function render(payload, { showRequirements = false, editedQueries } = {}) {
  const { session, draft } = payload;
  clearNode(panel);
  const selectedPlatforms = draft?.guided_platforms || [];
  const includeTaobao = !selectedPlatforms.length || selectedPlatforms.some(({ platform }) => platform === 'taobao');
  const sources = getPlatformView(draft, payload.platformResults);
  if (session.state === 'plan_confirmed') { renderResult(payload); return; }
  if (!includeTaobao && Object.keys(payload.platformResults || {}).length && !showRequirements) {
    renderPlatformOnly(payload);
    return;
  }
  if (session.state === 'questioning' && payload.question) {
    showStage(2, '本轮访谈');
    panel.append(el('p', { text: payload.question.question }), el('p', { class: 'hint', text: payload.question.why_now }),
      action('跳过，先看草案', async () => render(await request(endpoint, { action: 'skip', expectedVersion: session.version }))));
    return;
  }
  if (!['requirements_ready', 'plan_draft'].includes(session.state)) {
    step.textContent = '请回到对话继续';
    return;
  }
  if (draft.interview_stopped || !draft.requirements) {
    showStage(3, '选品草案');
    const site = el('select', { 'aria-label': '目标站点' }, [
      el('option', { value: '', text: '待核对' }), el('option', { value: 'taobao', text: '淘宝' }),
      el('option', { value: 'tiktok_shop', text: 'TikTok Shop' }), el('option', { value: 'amazon', text: '亚马逊' }),
      el('option', { value: 'ozon', text: 'Ozon' }),
    ]);
    site.value = session.target_site || '';
    const queries = el('textarea', { 'aria-label': '草案搜索词', rows: 3 });
    queries.value = draft.queries.join('\n');
    const control = el('input', { type: 'text', maxlength: 80, value: draft.control_query || '' });
    const hasControl = session.task_type === 'opportunity_discovery';
    panel.append(el('ul', {}, draft.unknown.map((item) => el('li', { text: item }))),
      el('label', {}, ['目标站点', site]), el('label', {}, ['搜索词（每行一个）', queries]),
      hasControl && el('label', {}, ['淘宝对照词（可修改，留空跳过）', control]),
      action('保存草案', async () => render(await request(endpoint, { action: 'scope', expectedVersion: session.version,
        targetSite: site.value, queries: queries.value.split(/\r?\n/),
        ...(hasControl && control.value !== (draft.control_query || '') && { controlQuery: control.value }) }))),
      session.mode === 'agent_assisted' && draft.queries.length &&
        (session.target_site === 'taobao' || (!session.target_site && !session.target_site_required))
        ? action('确认已保存的计划', async () => {
          if (site.value !== (session.target_site || '') || queries.value !== draft.queries.join('\n')
            || (hasControl && control.value !== (draft.control_query || ''))) throw new Error('请先保存改动。');
          await request(endpoint, { action: 'confirm', expectedVersion: session.version });
          render(await request(endpoint));
        }) : null,
      el('a', { href: '/#checklists', text: '打开选品核对清单' }));
    return;
  }
  const needsPreview = showRequirements || session.state === 'requirements_ready';
  const needsDetail = draft.recommendation_status === 'needs_detail' || !draft.recommendations?.length;
  showStage(needsPreview ? 1 : needsDetail ? 3 : 4,
    needsPreview ? '修改需求' : needsDetail ? '补充具体商品或用途' : '选品建议');
  if (needsPreview) {
    const requirements = el('textarea', { id: 'guided-requirements', rows: 4, maxlength: 500 });
    requirements.value = draft.requirements;
    const budget = el('input', { id: 'guided-budget', type: 'number', min: '0.01', step: '0.01', placeholder: '不限预算' });
    budget.value = draft.max_price ?? '';
    panel.append(el('label', { for: 'guided-requirements', text: '这次的选品需求' }), requirements,
      el('div', { class: 'inline-actions' }, [el('label', { for: 'guided-budget', text: '预算上限（元）' }), budget]),
      el('p', { class: 'hint', text: '可以补充具体商品、使用场景或目标人群。修改后会按新需求重新整理建议。' }),
      action(session.state === 'requirements_ready' ? '生成搜索词' : '下一步：检查搜索词', async () => {
        const text = requirements.value.trim();
        if (!text) { requirements.focus(); throw new Error('请先填写选品需求。'); }
        if (!budget.reportValidity()) return;
        const maxPrice = budget.value === '' ? null : budget.valueAsNumber;
        if (text !== draft.requirements || maxPrice !== (draft.max_price ?? null)) {
          const updated = await request(endpoint, { action: 'requirements', expectedVersion: session.version,
            requirements: text, max_price: maxPrice });
          render(updated, { editedQueries: text === draft.requirements ? editedQueries : undefined });
        } else if (session.state === 'requirements_ready') {
          render(await request(endpoint, { action: 'preview', expectedVersion: session.version }));
        } else {
          render(payload, { editedQueries });
        }
        step.focus();
      }),
      el('p', { class: 'hint', text: '如果想让 AI 重新推荐搜索词，可以回到原对话继续。' }));
    return;
  }
  panel.append(el('h3', { text: '本次选品目标' }), el('p', { text: draft.requirements_summary || draft.requirements }));
  const context = session.selection_context;
  if (context) {
    const settings = el('details', { open: true }, [
      el('summary', { text: '本轮选品设置' }),
      ...context.preferences.map((p) => el('p', { text: `${p.kind === 'exclude' ? '排除' : '优先'} · ${p.text}` })),
      el('p', { text: context.instruction || '本轮未纳入自定义指令。' }),
      context.conflict_note ? el('p', { class: 'hint', text: context.conflict_note }) : null,
      draft.selection_summary ? el('p', { class: 'hint', text: `助手理解：${draft.selection_summary}` }) : null,
      action('调整设置并重新生成', async () => {
        sessionId = null;
        endpoint = null;
        const url = new URL(location.href);
        url.searchParams.delete('session');
        history.replaceState(null, '', url);
        clearNode(panel);
        showStage(1, '调整选品设置');
        renderIntake(panel, draft.requirements);
      }),
    ]);
    panel.append(settings);
  }
  if (draft.max_price != null) panel.append(el('p', { class: 'hint', text: `预算上限 ${draft.max_price} 元，用于结果统计。` }));
  if (draft.requirements_changed) panel.append(el('p', { class: 'hint', text: '需求已更新。请为新需求补充商品名或重新填写搜索词。' }));
  const input = el('textarea', { id: 'guided-queries', rows: 3, maxlength: 2025 });
  input.value = draft.requirements_changed ? '' : editedQueries ?? draft.queries.join('\n');
  const hasControl = includeTaobao && session.task_type === 'opportunity_discovery';
  const control = el('input', { type: 'text', maxlength: 80, value: draft.control_query || '' });
  if (draft.local_fallback) {
    const reasons = {
      timeout: 'Codex 在 45 秒内未返回建议。',
      cli: '选品台无法启动本机 Codex CLI。请检查安装或可执行文件路径。',
      login: 'Codex 登录校验失败。请重新登录 Codex CLI 后再试。',
      network: '选品台无法连接 Codex 服务。请检查网络后再试。',
      unavailable: 'Codex 未能返回可用的选品建议。',
      no_recommendations: 'Codex 返回的结果中没有可用的商品方向。',
    };
    const reason = reasons[draft.local_fallback_reason];
    panel.append(el('p', { class: 'guide-outcome', dataset: { state: 'partial' },
      text: `${reason || ''}以下是本机草案。自定义指令和语义偏好尚未由 AI 应用，请先核对并调整搜索词。` }));
    panel.append(codexFallback(session));
  } else if (draft.recommendations_local) {
    panel.append(el('p', { class: 'hint', text: '下方商品方向由本机按需求整理，实际规格和退货情况待核对。' }));
  }
  const recommendations = draft.recommendations || [];
  const selectionKey = `auto-pick-assistant-selection:${session.session_id}`;
  let savedSelection = {};
  try { savedSelection = JSON.parse(localStorage.getItem(selectionKey) || '{}') || {}; } catch { /* 使用空选择 */ }
  const choices = recommendations.map((item, index) => {
    const id = `guide-selection-${index}`;
    const check = el('input', { type: 'checkbox', id });
    const query = el('input', { type: 'text', id: `${id}-query`, maxlength: 80 });
    check.checked = Object.hasOwn(savedSelection, item.name);
    query.value = check.checked ? savedSelection[item.name] : item.name;
    const editor = el('div', { class: 'guide-query-editor' }, [el('label', { for: query.id, text: `${item.name}的搜索词` }), query]);
    const row = el('li', {}, [el('label', { for: id, class: 'guide-product-choice' }, [check, el('strong', { text: item.name })]),
      el('p', { text: item.reason }), el('p', { class: 'hint', text: `采集后核对：${item.check}` })]);
    return { item, check, query, editor, row };
  });
  const selectionStatus = el('p', { class: 'hint', role: 'status' });
  const all = el('button', { type: 'button', class: 'ghost', text: '全选' });
  const none = el('button', { type: 'button', class: 'ghost', text: '清空选择' });
  if (choices.length) {
    panel.append(el('h3', { text: '推荐优先看的商品' }), el('div', { class: 'inline-actions' }, [all, none]),
      el('ol', { class: 'guide-recommendations' }, choices.map(({ row }) => row)));
  } else {
    panel.append(el('h3', { text: '先缩小查找范围' }),
      el('p', { class: 'hint', text: '请从编辑搜索词开始，补一个具体商品名或使用场景。' }));
  }
  if (draft.signal_watch) panel.append(el('p', { text: `这轮重点看：${draft.signal_watch}` }));
  if (draft.falsifier) panel.append(el('p', { class: 'hint', text: `同时核对：${draft.falsifier}` }));
  const queriesPanel = el('details', { class: 'guide-search-settings' }, [
    el('summary', { text: '查看或编辑采集搜索词' }),
    el('p', { class: 'hint', text: includeTaobao
      ? '淘宝每个选中的搜索词采一页。其他平台默认用第一个搜索词，可分别调整。'
      : '其他平台默认用第一个勾选商品的搜索词，可在各平台卡片调整。' }),
    ...(choices.length ? choices.map(({ editor }) => editor) : [el('label', { for: 'guided-queries', text: '搜索词（每行一个，可修改）' }), input]),
  ]);
  panel.append(queriesPanel);
  if (hasControl) panel.append(el('label', { class: 'hint' }, ['淘宝对照词（可修改，留空跳过）', control]),
    el('p', { class: 'hint', text: draft.control_query ? '对照词会额外采一页，便于比较两组搜索样本。' : '可以手填一个更宽泛的品类词。本轮也可以直接按主词探索。' }));
  if (editedQueries !== undefined || !choices.length) queriesPanel.open = true;
  const notice = el('div', { class: 'inline-actions' });
  let version = session.version;
  let captureDraft = draft;
  let savedText = draft.queries.join('\n');
  let start;
  function syncSelection() {
    if (!choices.length) return;
    const selected = choices.filter(({ check }) => check.checked);
    selectionStatus.textContent = `已选 ${selected.length} / ${choices.length} 个，采集只执行已选商品。`;
    for (const { check, editor } of choices) editor.hidden = !check.checked;
    start.disabled = !selected.length;
    all.disabled = selected.length === choices.length;
    none.disabled = !selected.length;
    localStorage.setItem(selectionKey, JSON.stringify(Object.fromEntries(selected.map(({ item, query }) => [item.name, query.value]))));
  }
  const refresh = draft.local_fallback ? action('重新整理搜索词', async () => {
    start.disabled = true;
    back.disabled = true;
    try {
      render(await request(endpoint, { action: 'refresh_local', expectedVersion: version }));
      step.focus();
    } finally {
      start.disabled = false;
      back.disabled = false;
      syncSelection();
    }
  }) : null;
  refresh?.classList.add('ghost');
  const back = action(needsDetail ? '修改需求' : '上一步', async () => {
    start.disabled = true;
    if (refresh) refresh.disabled = true;
    try {
      const current = await request(endpoint);
      const unchanged = current.session.version === version;
      render(current, { showRequirements: unchanged, editedQueries: unchanged && !choices.length ? input.value : undefined });
      step.focus();
    } finally {
      start.disabled = false;
      if (refresh) refresh.disabled = false;
      syncSelection();
    }
  });
  back.classList.add('ghost');
  start = action(needsDetail ? '按搜索词探索' : sources ? '查询所选平台' : '开始采集', async () => {
    clearNode(notice);
    input.disabled = true;
    back.disabled = true;
    if (changePlatforms) changePlatforms.disabled = true;
    if (refresh) refresh.disabled = true;
    try {
      const selected = choices.filter(({ check }) => check.checked);
      const terms = choices.length ? selected.map(({ query }) => query.value.trim()) : input.value.split(/\r?\n/);
      if (!terms.length || (choices.length && terms.some((term) => !term))) {
        if (selected.length) queriesPanel.open = true;
        throw new Error('请至少勾选一个商品，并填写搜索词。');
      }
      for (const { check, query } of choices) { check.disabled = true; query.disabled = true; }
      all.disabled = true;
      none.disabled = true;
      const first = terms.map((term) => term.trim()).find(Boolean);
      if (!first) throw new Error('请填写至少一个搜索词。');
      if (sources) {
        sources.seed(first, true);
        void sources.start();
      }
      if (!includeTaobao) {
        renderPlatformOnly({ session, draft: captureDraft });
        step.focus();
        return;
      }
      const submitted = terms.join('\n');
      const controlChanged = hasControl && control.value !== (captureDraft.control_query || '');
      if (submitted !== savedText || controlChanged) {
        const updated = await request(endpoint, { action: 'edit', expectedVersion: version, queries: terms,
          ...(controlChanged && { controlQuery: control.value }) });
        version = updated.session.version;
        captureDraft = updated.draft;
        savedText = submitted;
        if (hasControl) control.value = captureDraft.control_query || '';
      }
      const result = await capture(version, captureDraft.queries.length, notice);
      if (!result) return;
      renderResult({ session: { ...session, version: version + 1 }, draft: captureDraft, ...result });
      step.focus();
    } finally {
      input.disabled = false;
      back.disabled = false;
      if (changePlatforms) changePlatforms.disabled = false;
      if (refresh) refresh.disabled = false;
      for (const { check, query } of choices) { check.disabled = false; query.disabled = false; }
      syncSelection();
    }
  });
  for (const { check, query } of choices) {
    check.addEventListener('change', syncSelection);
    query.addEventListener('input', syncSelection);
  }
  for (const [button, checked] of [[all, true], [none, false]]) {
    button.addEventListener('click', () => {
      for (const { check } of choices) check.checked = checked;
      syncSelection();
    });
  }
  syncSelection();
  const changePlatforms = selectedPlatforms.length ? action('修改平台', async () => {
    showStage(1, '修改需求和平台');
    platformResults.hidden = true;
    panel.replaceChildren();
    renderIntake(panel, draft.requirements, selectedPlatforms);
  }) : null;
  changePlatforms?.classList.add('ghost');
  panel.append(el('p', { class: 'hint', text: selectedPlatforms.length
    ? `本轮平台：${selectedPlatforms.map(({ platform, market }) => `${platforms[platform]?.name || platform}（${market}）`).join('、')}`
    : '待采集。确认搜索词后，点击「开始采集」。' }),
    el('div', { class: 'inline-actions guide-capture-actions' }, [back, start, changePlatforms, refresh, choices.length ? selectionStatus : null]), notice);
}

function renderIntake(target, initialRequirements, initialPlatforms) {
  const status = el('p', { class: 'hint assistant-intake-status', role: 'status' });
  const progressLabel = el('span', { role: 'status' });
  const progressBox = el('div', { class: 'guide-outcome', dataset: { state: 'running' }, hidden: true }, [progressLabel]);
  const goal = el('textarea', { id: 'assistant-intake', rows: 4, maxlength: 500,
    placeholder: '例如：我想买 20 元以内的文具，优先考虑笔记本和中性笔。' });
  const key = draftKey();
  let stored;
  try { stored = JSON.parse(localStorage.getItem(key) || 'null'); }
  catch { stored = null; }
  if (initialRequirements != null) stored = { requirements: initialRequirements, platformSelection: initialPlatforms || stored?.platformSelection };
  goal.value = stored?.requirements || '';
  status.textContent = stored?.message || '';
  const save = (draft) => {
    stored = { platformSelection: picker.value(), ...draft };
    localStorage.setItem(key, JSON.stringify(stored));
  };
  const picker = platformPicker(Array.isArray(stored?.platformSelection) ? stored.platformSelection : [], (platformSelection) => {
    save({ requirements: goal.value, platformSelection });
  }, request);
  goal.addEventListener('input', () => {
    save({ requirements: goal.value });
    status.textContent = '';
  });
  const selectionSettings = el('section');
  const readSelectionOverrides = selectionOverrides(selectionSettings, request, request);
  const purpose = el('select', { 'aria-label': '选品目的' }, [
    el('option', { value: '', text: '自动识别' }), el('option', { value: 'buy', text: '购买自用' }),
    el('option', { value: 'sell', text: '找销售机会' }), el('option', { value: 'source', text: '找货源' }),
  ]);
  let generation;
  const cancel = action('取消生成', async () => {
    if (!generation || !stored?.id) return;
    const jobId = stored.id;
    const result = await request('/api/assistant-guide', { action: 'cancel', jobId }, AbortSignal.timeout(5000));
    if (result.state !== 'cancelled') {
      status.textContent = '建议已进入保存阶段，请等候结果。';
      return;
    }
    generation.abort();
    save({ requirements: goal.value });
    status.textContent = '已取消。需求已保留，可修改后重试。';
  }, status);
  cancel.classList.add('ghost');
  cancel.hidden = true;
  progressBox.append(cancel);
  const generationPhases = {
    checking: '正在核对需求、所选平台和本轮偏好…',
    generating: 'Codex 正在生成选品建议，可继续等待或取消。',
    reconnecting: 'Codex 的生成连接中断，正在等待重新连接，可取消。',
    saving: '正在保存建议，马上可以核对商品方向和搜索词。',
    saving_local: '正在保存本机草案。打开后可查看降级原因并调整搜索词。',
  };
  function renderGenerationProgress(job) {
    const phase = job?.phase;
    const label = generationPhases[phase] || '正在读取生成进度…';
    if (progressLabel.textContent !== label) progressLabel.textContent = label;
    cancel.hidden = !job || phase === 'saving' || phase === 'saving_local';
  }
  const next = action('下一步：生成选品建议', async () => {
    const requirements = goal.value.trim();
    if (!requirements) {
      goal.focus();
      throw new Error('请先写下你想找什么。');
    }
    const platformSelection = picker.value();
    if (!platformSelection.length) {
      picker.focus();
      throw new Error('请至少选择一个查询平台。');
    }
    if (target === panel) {
      showStage(3, '正在生成选品建议');
      step.focus();
    }
    status.textContent = '';
    progressBox.hidden = false;
    renderGenerationProgress({ phase: 'checking' });
    cancel.hidden = true;
    goal.readOnly = true;
    picker.disable(true);
    generation = new AbortController();
    const signal = AbortSignal.any([generation.signal, AbortSignal.timeout(60_000)]);
    try {
      if (!stored?.id) save({ id: crypto.randomUUID(), requirements });
      let job = stored.started ? null : await request('/api/assistant-guide', {
        jobId: stored.id, requirements, purpose: purpose.value, platformSelection, selectionOverrides: await readSelectionOverrides(),
      }, signal);
      if (job && !job.id) throw new Error('请重启选品台服务，加载最新的任务恢复接口。');
      if (job) {
        goal.value = job.requirements;
        save({ id: job.id, requirements: job.requirements, started: true });
      }
      const progressUrl = `/api/assistant-guide?job=${encodeURIComponent(stored.id)}`;
      renderGenerationProgress(job);
      while (!job || job.state === 'running') {
        if (job || document.visibilityState !== 'visible') await new Promise((resolve) => setTimeout(resolve, 1500));
        signal.throwIfAborted();
        if (document.visibilityState !== 'visible') continue;
        job = await request(progressUrl, undefined, signal);
        if (!job) {
          const message = '本机服务已重启或任务已过期。需求已保留，可以重新生成。';
          save({ requirements: goal.value, message });
          throw new Error(message);
        }
        if (job.state === 'running') renderGenerationProgress(job);
      }
      if (job.state === 'cancelled') {
        save({ requirements: goal.value });
        status.textContent = '已取消。需求已保留，可修改后重试。';
        if (target === panel) showStage(1, '说一句你想找什么');
        return;
      }
      if (job.state === 'failed') {
        save({ requirements: goal.value, message: job.message });
        throw new Error(job.message);
      }
      const result = job.result;
      save({ requirements: goal.value, resultSession: result.session.session_id });
      setSession(result.session.session_id);
      void loadAssistantHistory();
      const url = new URL(location.href);
      url.searchParams.set('session', sessionId);
      history.pushState(null, '', url);
      clearNode(nextBody);
      nextBody.hidden = true;
      nextCard.hidden = true;
      nextToggle.setAttribute('aria-expanded', 'false');
      message.textContent = '';
      render(result);
      step.focus();
    } catch (error) {
      if (target === panel) showStage(1, '说一句你想找什么');
      if (generation.signal.aborted) return;
      if (signal.aborted) {
        const jobId = stored.id;
        if (jobId) void request('/api/assistant-guide', { action: 'cancel', jobId }, AbortSignal.timeout(3000)).catch(() => undefined);
        save({ requirements: goal.value });
        throw new Error('等待生成超时，需求已保留。请重试。');
      }
      throw error;
    } finally {
      progressBox.hidden = true;
      cancel.hidden = true;
      generation = null;
      goal.readOnly = false;
      picker.disable(false);
    }
  }, status);
  const controls = el('div', { class: 'inline-actions' }, [next, el('a', { href: configUrl(), target: '_blank', rel: 'noopener', text: 'AI 配置' })]);
  if (stored?.resultSession) {
    controls.append(el('a', { href: `/assistant.html?session=${encodeURIComponent(stored.resultSession)}`, text: '查看上次生成的建议' }));
  }
  target.append(progressBox, el('label', { for: 'assistant-intake', text: target === panel ? '这次的选品需求' : '下一个商品的需求' }),
    goal, picker.element, el('label', {}, ['选品目的（可选）', purpose]), selectionSettings, controls, status,
    el('p', { class: 'hint' }, [el('a', { href: '/#retail-research', text: '已有搜索词？直接查国内商品' })]));
  if (stored?.id && picker.value().length) next.click();
  return goal;
}

async function init() {
  void loadAssistantHistory();
  if (!sessionId) {
    showStage(1, '说一句你想找什么');
    renderIntake(panel);
    return;
  }
  setSession(sessionId);
  try {
    const payload = await request(endpoint);
    const initialAction = payload.needs_local_repair ? 'refresh_local'
      : payload.session.state === 'requirements_ready' ? 'preview' : null;
    if (initialAction) {
      try {
        render(await request(endpoint, { action: initialAction, expectedVersion: payload.session.version }));
      } catch {
        render(await request(endpoint).catch(() => payload));
      }
    } else {
      render(payload);
    }
  } catch (error) {
    step.textContent = '暂时无法打开需求卡';
    panel.append(el('a', { href: '/assistant.html', class: 'host-launch', text: '新建选品需求' }));
    message.textContent = error.message;
  }
  if (!nextCard.hidden && localStorage.getItem(draftKey())) nextToggle.click();
}

window.addEventListener('popstate', () => location.reload());
window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });
init();
