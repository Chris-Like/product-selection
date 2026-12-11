import { el, clearNode, renderSupplyFacts, productThumbnail } from './lib/render.js';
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
let platformProgress;
let platformStates = [];
let roundDraft;
let roundRun;
let roundSetup;
let roundOverviewKey;
let roundChecklistKey;
const draftKey = () => `auto-pick-assistant-draft:${sessionId || 'new'}`;
const configUrl = (site) => {
  const params = new URLSearchParams({ view: 'config' });
  if (sessionId) params.set('assistant', sessionId);
  if (site) params.set('site', site);
  return `/?${params}${site ? '' : '#analysis-settings'}`;
};

function setSession(id) {
  if (sessionId !== id) {
    platformView = null;
    platformStates = [];
    roundDraft = roundRun = roundSetup = undefined;
    renderRoundOverview();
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
    platformView = platformCards(platformResults, draft.guided_platforms, request, endpoint, configUrl, sessionId, (states) => {
      platformStates = states;
      updatePlatformProgress();
      renderRoundOverview();
    });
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

function updatePlatformProgress() {
  if (!platformProgress?.isConnected) return;
  const settled = platformStates.filter(({ state }) => ['done', 'empty', 'failed'].includes(state)).length;
  const total = platformStates.length;
  const complete = total > 0 && settled === total;
  if (complete && step.textContent !== '平台查询结果') void loadAssistantHistory();
  showStage(complete ? 5 : 4, complete ? '平台查询结果' : '正在查询平台');
  platformProgress.textContent = complete
    ? '本轮查询已结束。可在平台卡中查看结果、修改搜索词或单独重试。'
    : `本轮已完成 ${settled} / ${total} 个平台。`;
  nextCard.hidden = !complete;
}

function renderRoundOverview() {
  const section = document.querySelector('#guide-round');
  section.hidden = !roundDraft;
  if (!roundDraft) { roundOverviewKey = roundChecklistKey = undefined; return; }
  void loadRoundChecklists();
  const key = JSON.stringify([sessionId, roundDraft.guided_platforms, roundDraft.queries, roundRun?.state, roundRun?.batch_id,
    roundRun?.deleted_at, roundRun?.ended_at, roundRun?.stored, roundRun?.plan_units, roundSetup, platformStates]);
  if (key === roundOverviewKey) return;
  roundOverviewKey = key;
  const selected = roundDraft.guided_platforms?.length ? roundDraft.guided_platforms : [{ platform: 'taobao', market: 'CN' }];
  const labels = { idle: '待查询', running: '查询中', done: '已完成', empty: '无匹配商品', failed: '查询失败',
    stopped: '已停止', partial: '部分完成', not_started: '未启动' };
  document.querySelector('#guide-round-platforms').replaceChildren(...selected.map(({ platform, market }) => {
    const taobao = platform === 'taobao';
    const row = platformStates.find((item) => item.platform === platform);
    const run = taobao ? roundRun : null;
    const setup = taobao ? roundSetup : null;
    const state = setup ? '需配置' : run?.deleted_at ? '已删除' : labels[run?.state || row?.state || 'idle'] || '状态待确认';
    const queries = taobao ? (run?.plan_units?.map(({ keyword }) => keyword) || roundDraft.queries || []).join('、') : row?.query;
    const count = taobao ? run?.stored : row?.count;
    const params = new URLSearchParams({ assistant: sessionId });
    if (run?.batch_id && run.ended_at && !run.deleted_at) params.set('batch', run.batch_id);
    if (row?.reportId) params.set('report', row.reportId);
    const link = params.has('batch') || params.has('report') ? el('a', { href: `/?${params}#${taobao ? 'results' : platform}`,
      text: row?.historical ? '查看上次报告' : '查看本轮结果' }) : null;
    const retry = !taobao && ['failed', 'empty'].includes(row?.state) ? el('button', { type: 'button', class: 'ghost',
      text: '转到平台重试', onclick: () => platformView?.focus(platform) }) : null;
    return el('li', { class: 'row' }, [el('strong', { text: `${platforms[platform]?.name || platform} · ${market}` }),
      el('span', { class: 'grow', text: [queries, state, count == null ? '' : `${count} 条`, setup?.message || row?.message].filter(Boolean).join(' · ') }),
      link, setup ? el('a', { href: configUrl(setup.site_id), target: '_blank', rel: 'noopener', text: '打开配置' }) : null,
      taobao && (setup || (run?.ended_at && run.state !== 'done'))
        ? el('a', { href: `/?${new URLSearchParams({ assistant: sessionId, fallback: 'import' })}#taobao`, text: '改用 Excel 导入' }) : null, retry]);
  }));
}

async function loadRoundChecklists() {
  if (!roundDraft || !sessionId) return;
  const content = document.querySelector('#guide-round-checklists');
  const id = sessionId;
  const batch = roundRun?.batch_id;
  const refs = new Set(platformStates.filter(({ reportId }) => reportId).map(({ reportId }) => `provider-report:${reportId}`));
  if (batch) refs.add(batch);
  const key = JSON.stringify([id, [...refs]]);
  if (key === roundChecklistKey) return;
  roundChecklistKey = key;
  content.textContent = '正在读取本轮核对清单…';
  try {
    const saved = await request('/api/decision-checklists');
    if (roundChecklistKey !== key || !roundDraft || sessionId !== id) return;
    const matches = saved.filter((row) => row.assistant_session_id ? row.assistant_session_id === id
      : refs.has(row.batch_id) || row.candidates?.some(({ batchId }) => refs.has(batchId)));
    const decisions = { investigate: '继续查证', sample: '准备买样', pause: '暂缓', abandon: '放弃' };
    content.replaceChildren(...(matches.length ? matches.map((row) => {
      const params = new URLSearchParams({ assistant: id, checklist: row.id });
      return el('div', { class: 'row' }, [
        el('a', { class: 'grow', href: `/?${params}#checklists`, text: row.title }),
        el('span', { class: 'footnote', text: `${row.candidates?.length || 0} 个候选 · ${decisions[row.decision] || '尚未决定'}` }),
      ]);
    }) : [el('p', { class: 'hint', text: '本轮还没有已保存的核对清单。可从查询结果勾选候选后保存。' })]));
  } catch {
    if (roundChecklistKey === key) {
      roundChecklistKey = undefined;
      content.textContent = '暂时无法读取本轮核对清单。';
    }
  }
}

function renderPlatformOnly(payload) {
  roundDraft = payload.draft;
  renderRoundOverview();
  platformProgress = el('p', { class: 'hint', role: 'status' });
  panel.replaceChildren(el('p', { text: payload.draft.requirements }), platformProgress);
  updatePlatformProgress();
}

let historyRequest = 0;
async function loadAssistantHistory() {
  const reading = ++historyRequest;
  const status = document.querySelector('#guide-history-status');
  const list = document.querySelector('#guide-history-list');
  try {
    const entries = await request('/api/assistant-history');
    if (reading !== historyRequest) return;
    document.querySelector('#guide-history-title').textContent = `找品历史（${entries.length} 轮）`;
    status.textContent = entries.length ? '' : '暂无已结束的助手采集。';
    list.replaceChildren(...entries.map((entry) => {
      const href = `/assistant.html?session=${encodeURIComponent(entry.sessionId)}`;
      const when = new Date(entry.endedAt);
      return el('div', { class: 'row' }, [
        el('a', { href, class: 'grow', text: entry.title,
          ...(entry.sessionId === sessionId && { 'aria-current': 'page' }) }),
        el('span', { class: 'footnote', text: `${Number.isNaN(when.getTime()) ? '' : when.toLocaleString('zh-CN') } · ${entry.count} 条观察` }),
        entry.batchId ? el('a', { href: `/?batch=${encodeURIComponent(entry.batchId)}&assistant=${encodeURIComponent(entry.sessionId)}#results`, text: '商品明细' }) : null,
        entry.batchId ? el('button', { type: 'button', class: 'ghost danger', text: '删除轮次', 'aria-label': `删除轮次：${entry.title}`,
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
        }) : null,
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

const CAPTURE_STATE_LABEL = {
  done: '完成', pending: '排队中', running: '采集中', disabled: '已跳过',
  rule_missing: '规则未回填', auth_required: '未登录', auth_expired: '登录已过期',
  captcha_blocked: '已暂停（验证）', failed: '未成功', not_started: '未开始', stopped: '已停止',
};
function captureWords(run) {
  const details = run?.units || run?.sites || [];
  const plans = run?.plan_units || [];
  const rows = plans.length
    ? plans.map((plan) => ({ ...plan, ...(details.find((item) => item.query_id === plan.query_id || item.keyword === plan.keyword) || {}) }))
    : details;
  return rows.map((row, index) => {
    const status = row.status || 'pending';
    const missing = ['failed', 'rule_missing', 'auth_required', 'auth_expired', 'captcha_blocked', 'disabled'].includes(status)
      || (status === 'done' && !row.stored);
    const reason = missing ? row.reason || CAPTURE_STATE_LABEL[status] || '页面未返回可用样本' : '';
    return {
      label: row.keyword || row.name || `第 ${index + 1} 个词`,
      place: [row.site_id, row.page != null ? `第 ${row.page} 页` : ''].filter(Boolean).join(' · '),
      status, stored: row.stored || 0, missing, reason,
      text: missing ? `未采到：${reason}` : status === 'done' ? `完成 · ${row.stored || 0} 条` : CAPTURE_STATE_LABEL[status] || status,
    };
  });
}
function captureWordRows(run) {
  return captureWords(run).map((word) => el('div', { class: `a4-word ${word.missing ? 'missing' : ''}` }, [
    el('span', { class: 'a4-word-name', text: word.label }),
    word.place ? el('span', { class: 'a4-word-place', text: word.place }) : null,
    el('span', { class: 'a4-word-status', text: word.text }),
  ]));
}
function captureProgress(run, queryCount) {
  if (!run) return '正在准备采集…';
  const words = captureWords(run);
  const processed = words.filter((word) => !['pending', 'running'].includes(word.status)).length;
  const total = words.length || run?.plan_units?.length || queryCount;
  const headline = run.state === 'running'
    ? `正在采集，已处理 ${processed} / ${total} 个搜索词，已记录 ${run.stored || 0} 条。`
    : `本轮已处理 ${processed} / ${total} 个搜索词，已记录 ${run.stored || 0} 条。`;
  const missing = words.filter((word) => word.missing);
  return missing.length ? `${headline}${missing.map((word) => `${word.label}未采到：${word.reason}`).join('；')}` : headline;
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
  roundDraft = draft;
  roundRun = run;
  roundSetup = undefined;
  renderRoundOverview();
  if (run?.ended_at && !run.deleted_at) void loadAssistantHistory();
  showStage(run?.state === 'running' && !run.ended_at ? 4 : 5,
    run?.state === 'running' && !run.ended_at ? '正在采集' : '看结果摘要');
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
    const words = el('div', { class: 'a4-words' }, captureWordRows(run));
    panel.append(progress, words,
      el('p', { class: 'a4-guardrail', text: '只采公开字段；本人登录态由你在浏览器窗口完成，不绕验证码、不绕风控；可随时停止，已采数据保留。' }),
      captureStopControl(session.session_id));
    const stop = watchCapture((payload) => {
      if (payload.run?.ended_at) {
        stop();
        renderResult(payload);
      } else {
        roundRun = payload.run;
        renderRoundOverview();
        const text = captureProgress(payload.run, draft.queries.length);
        if (progress.textContent !== text) progress.textContent = text;
        words.replaceChildren(...captureWordRows(payload.run));
      }
    });
    return;
  }
  const status = { done: '采集完成', partial: '采集部分完成', stopped: '采集已停止',
    not_started: '采集未开始' }[run.state] || '请查看本轮状态';
  const missingWords = captureWords(run).filter((word) => word.missing);
  const budgetText = facts?.budget && facts.raw_observation_count
    ? `按页面展示价统计，${facts.budget.max_price} 元及以内 ${facts.budget.at_or_below} 条，超预算 ${facts.budget.above} 条，缺可比价格 ${facts.budget.unavailable} 条。`
    : '预算统计需要可核对价格；缺价样本只记缺口，不填 0。';
  const params = new URLSearchParams({ batch: run.batch_id || 'latest', assistant: sessionId || '' });
  panel.append(el('section', { class: 'a5-summary' }, [
    el('div', { class: 'a5-summary-head' }, [
      el('span', { class: 'a5-state', dataset: { state: run.state }, text: run.state === 'partial' && !run.stored ? '本轮未采到商品' : status }),
      el('strong', { text: `${run.stored || 0} 条样本` }),
      missingWords.length ? el('span', { class: 'a5-missing', text: `${missingWords.length} 个词未采到` }) : null,
    ]),
    el('p', { class: 'a5-budget', text: budgetText }),
    run.batch_id && run.ended_at ? el('a', { class: 'a5-primary', href: `/?${params}#results`, text: '进入核对判断 →' }) : null,
  ]));
  if (run.state === 'done' && !run.stored) {
    panel.append(el('p', { class: 'hint', text: '这轮搜索没有返回商品，可以换一组搜索词再试。' }));
  } else if (run.state !== 'done' && (capture_error?.message || run.message)) {
    panel.append(el('p', { class: 'hint', text: capture_error?.message || run.message }));
  }
  if (facts?.selection_exclusions?.length) {
    panel.append(el('p', { class: 'hint',
      text: `有 ${facts.selection_exclusions.length} 条观察的标题命中带电商品排除条件，原始记录已保留。` }));
  }
  const supply = facts && renderSupplyFacts(facts);
  if (supply) panel.append(supply);
  const wordRows = captureWordRows(run);
  if (wordRows.length) {
    panel.append(el('section', { class: 'a4-words' }, [
      el('div', { class: 'a4-words-title', text: '逐词采集状态' }),
      ...wordRows,
      el('p', { class: 'hint', text: '未采到的词保留原始状态和原因，不静默跳过；可在核对页查看已采样本或换词重采。' }),
    ]));
  }
  if (run.batch_id && run.ended_at && run.stored > 0) {
    const preview = el('ul', { class: 'list', 'aria-label': '本轮商品预览' });
    panel.append(el('section', { class: 'a5-preview' }, [
      el('h3', { text: '先扫一眼本轮样本' }),
      el('p', { class: 'hint', text: '只列前 6 条，完整核对请进入工作台；展示价不是报价或到手成本。' }),
      preview,
    ]));
    const batch = new URLSearchParams({ batchId: run.batch_id });
    void request(`/api/results?${batch}`).then(({ rows = [], activeBatchId }) => {
      if (!preview.isConnected || activeBatchId !== run.batch_id) return;
      preview.replaceChildren(...rows.filter(({ snapshot }) => snapshot.record_status === 'stored').slice(0, 6)
        .map(({ snapshot }) => el('li', { class: 'row' }, [productThumbnail(snapshot),
          el('strong', { class: 'grow', text: snapshot.title || '商品标题未获取' }),
          /^https:\/\//iu.test(snapshot.source_url || '') ? el('a', { href: snapshot.source_url, target: '_blank',
            rel: 'noopener noreferrer', text: '打开商品原页' }) : null])));
    }).catch(() => preview.remove());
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
    if (run) { roundRun = run; renderRoundOverview(); }
    const progress = run?.ended_at ? '正在汇总采集结果…' : captureProgress(run, queryCount);
    if (message.textContent !== progress) message.textContent = progress;
  });
  try {
    const result = await request(endpoint, { action: 'capture', expectedVersion: version });
    if (result.setup) {
      roundSetup = result.setup;
      renderRoundOverview();
      message.textContent = result.setup.message;
      clearNode(notice);
      notice.append(el('a', { href: configUrl(result.setup.site_id), target: '_blank', rel: 'noopener', text: result.setup.site_id ? '打开站点设置' : '打开分析方式设置' }),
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
    roundRun = { state: 'failed' };
    renderRoundOverview();
    throw error;
  } finally {
    stop();
    control.remove();
  }
}

function renderQuestion(payload, session) {
  const question = payload.question;
  const current = Math.min(3, Math.max(1, Number(question.turn ?? 0) + 1));
  const progress = el('div', { class: 'a2-progress' }, [
    el('span', {}, ['第 ', el('b', { text: String(current) }), ' / 3 问']),
    el('span', { class: 'a2-progress-track' }, [el('i', { style: `width:${current * 33.33}%` })]),
    el('span', { class: 'a2-dots', 'aria-hidden': 'true' },
      Array.from({ length: 3 }, (_, index) => el('i', { class: index + 1 < current ? 'done' : index + 1 === current ? 'on' : '' }))),
  ]);
  const title = el('h2', { class: 'a2-title', text: question.question });
  const why = el('p', { class: 'a2-why' }, [el('b', { text: '为什么问：' }), question.why_now || '这一步用于确定下一轮检索与观察口径。']);
  const answers = Array.isArray(question.suggested_answers)
    ? question.suggested_answers.map((item) => String(item).trim()).filter(Boolean).slice(0, 5) : [];
  const answer = el('textarea', { class: 'a2-answer', rows: 2, maxlength: 500,
    placeholder: answers.length ? '点一个选项，或直接写你的回答。' : '写下你的回答，或跳过。' });
  const feedback = el('span', { class: 'hint', role: 'status' });
  const copy = el('button', { type: 'button', class: 'ghost', text: '复制回答', disabled: true });
  const options = answers.map((text) => el('button', { type: 'button', class: 'a2-option', 'aria-pressed': 'false',
    onclick: (event) => {
      if (/我自己|自行|自定义/u.test(text)) {
        answer.value = '';
        answer.focus();
      } else {
        answer.value = text;
      }
      for (const button of optionButtons) button.setAttribute('aria-pressed', String(button === event.currentTarget));
      copy.disabled = !answer.value.trim();
      feedback.textContent = '';
    } }, [el('span', { class: 'a2-radio', 'aria-hidden': 'true' }), el('span', { class: 'a2-option-text', text })]));
  const optionButtons = options;
  answer.addEventListener('input', () => {
    copy.disabled = !answer.value.trim();
    for (const button of optionButtons) button.setAttribute('aria-pressed', String(button.querySelector('.a2-option-text')?.textContent === answer.value));
  });
  copy.addEventListener('click', async () => {
    const text = answer.value.trim();
    if (!text) return;
    const full = `本轮问题：${question.question}\n我的回答：${text}`;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('剪贴板不可用');
      await navigator.clipboard.writeText(full);
      feedback.textContent = '已复制。请粘贴到当前对话发送，网页不会替你提交。';
    } catch {
      answer.focus();
      answer.select();
      feedback.textContent = '自动复制不可用，回答已选中，请手动复制。';
    }
  });
  const skip = action('跳过，先看草案', async () => render(await request(endpoint, { action: 'skip', expectedVersion: session.version })));
  skip.classList.add('a2-skip');
  const body = [title, why];
  if (options.length) body.push(el('div', { class: 'a2-options', role: 'group', 'aria-label': '参考回答' }, options));
  body.push(el('label', { class: 'a2-answer-label', text: '我的回答' }), answer,
    el('div', { class: 'inline-actions' }, [copy, feedback]),
    el('p', { class: 'hint', text: '选项只帮你措辞。回答请在对话里发送；最多 3 问，跳过不会卡住流程。' }));
  return el('div', { class: 'a2-card' }, [progress,
    el('div', { class: 'a2-body' }, body),
    el('div', { class: 'a2-skip-box' }, [
      el('span', { class: 'hint', text: '跳过不会卡住流程，缺的部分会进「待核对」，之后再补。' }), skip,
    ]),
    el('p', { class: 'hint', text: '回答只作判断口径和采集参数，不会隐藏任何已采数据。' }),
  ]);
}

function render(payload, { showRequirements = false, editedQueries } = {}) {
  const { session, draft } = payload;
  clearNode(panel);
  roundDraft = roundRun = roundSetup = undefined;
  renderRoundOverview();
  const selectedPlatforms = (draft?.guided_platforms || []).filter((item) => item && item.platform);
  const includeTaobao = !selectedPlatforms.length || selectedPlatforms.some(({ platform }) => platform === 'taobao');
  const sources = getPlatformView(draft, payload.platformResults);
  if (session.state === 'plan_confirmed') { renderResult(payload); return; }
  if (!includeTaobao && Object.keys(payload.platformResults || {}).length && !showRequirements) {
    renderPlatformOnly(payload);
    return;
  }
  if (session.state === 'questioning' && payload.question) {
    showStage(2, '定口径');
    panel.append(renderQuestion(payload, session));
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
    needsPreview ? '修改需求' : needsDetail ? '补充具体商品或用途' : '看方向与计划');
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
    const row = el('li', { class: 'a3-direction' }, [
      el('div', { class: 'a3-direction-head' }, [
        el('label', { for: id, class: 'guide-product-choice' }, [check, el('strong', { text: item.name })]),
      ]),
      el('p', { class: 'a3-direction-why', text: item.reason }),
      el('p', { class: 'a3-direction-check', text: `采集后核对：${item.check}` }),
    ]);
    return { item, check, query, editor, row };
  });
  const selectionStatus = el('p', { class: 'hint', role: 'status' });
  const all = el('button', { type: 'button', class: 'ghost', text: '全选' });
  const none = el('button', { type: 'button', class: 'ghost', text: '清空选择' });
  if (draft.signal_watch || draft.falsifier) {
    panel.append(el('section', { class: 'a3-lens' }, [
      el('div', { class: 'a3-lens-title', text: '本轮关注点 · 只作判断口径，不隐藏样本' }),
      draft.signal_watch ? el('p', { text: `这轮重点看：${draft.signal_watch}` }) : null,
      draft.falsifier ? el('p', { class: 'a3-lens-falsifier', text: `同时核对的反例：${draft.falsifier}` }) : null,
    ]));
  }
  if (choices.length) {
    panel.append(el('section', { class: 'a3-directions' }, [
      el('h3', { text: '推荐优先看的方向' }),
      el('p', { class: 'hint', text: '勾选要看的方向，搜索词可以直接改。确认后才会开始采集，这一步不动数据。' }),
      el('div', { class: 'inline-actions' }, [all, none]),
      el('ol', { class: 'guide-recommendations' }, choices.map(({ row }) => row)),
    ]));
  } else {
    panel.append(el('h3', { text: '先缩小查找范围' }),
      el('p', { class: 'hint', text: '请从编辑搜索词开始，补一个具体商品名或使用场景。' }));
  }
  const queriesPanel = el('details', { class: 'guide-search-settings' }, [
    el('summary', { text: '查看或编辑采集搜索词' }),
    el('p', { class: 'hint', text: includeTaobao
      ? '淘宝每个选中的搜索词采一页。其他平台默认用第一个搜索词，可分别调整。'
      : '其他平台默认用第一个勾选商品的搜索词，可在各平台卡片调整。' }),
    ...(choices.length ? choices.map(({ editor }) => editor) : [el('label', { for: 'guided-queries', text: '搜索词（每行一个，可修改）' }), input]),
  ]);
  panel.append(queriesPanel);
  const planCount = el('strong', { text: '0' });
  const planPlatforms = el('strong', { text: selectedPlatforms.length
    ? selectedPlatforms.map(({ platform, market }) => `${platforms[platform]?.name || platform}（${market}）`).join('、') : '淘宝' });
  const planNote = el('span', { class: 'hint', text: includeTaobao
    ? '每个词采一页；只采公开字段，条数由页面实际返回决定。'
    : '其他平台默认用第一个词，可在平台卡片分别调整。' });
  const planStrip = el('section', { class: 'a3-plan' }, [
    el('div', { class: 'a3-plan-item' }, [el('span', { class: 'a3-plan-key', text: '搜索词' }), planCount,
      el('span', { class: 'hint', text: '个已勾选的词' })]),
    el('div', { class: 'a3-plan-item' }, [el('span', { class: 'a3-plan-key', text: '平台' }), planPlatforms]),
    el('div', { class: 'a3-plan-item' }, [el('span', { class: 'a3-plan-key', text: '预计' }), planNote]),
  ]);
  panel.append(planStrip);
  const planTerms = () => choices.length
    ? choices.filter(({ check, query }) => check.checked && query.value.trim()).map(({ query }) => query.value.trim())
    : input.value.split(/\r?\n/).map((term) => term.trim()).filter(Boolean);
  const updatePlanStrip = () => { planCount.textContent = String(planTerms().length); };
  input.addEventListener('input', updatePlanStrip);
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
    updatePlanStrip();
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
      if (!includeTaobao) {
        sources?.seed(first, true);
        void sources?.start();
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
      roundDraft = captureDraft;
      roundRun = { state: 'running' };
      roundSetup = undefined;
      renderRoundOverview();
      sources?.seed(first, true);
      void sources?.start();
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
  const source1688 = selectedPlatforms.some(({ platform }) => platform === '1688') ? el('select', { 'aria-label': '本轮 1688 查询方式',
    onchange: ({ currentTarget }) => sources?.setMethod('1688', currentTarget.value) }, [
    el('option', { value: 'auto', text: '自动选择' }), el('option', { value: 'web', text: '网页登录态' }),
    el('option', { value: 'linkfox', text: 'LinkFox 接口' }),
  ]) : null;
  const changePlatforms = selectedPlatforms.length ? action('修改平台', async () => {
    showStage(1, '修改需求和平台');
    roundDraft = undefined;
    renderRoundOverview();
    platformResults.hidden = true;
    panel.replaceChildren();
    renderIntake(panel, draft.requirements, selectedPlatforms);
  }) : null;
  changePlatforms?.classList.add('ghost');
  panel.append(el('p', { class: 'hint', text: selectedPlatforms.length
    ? `本轮平台：${selectedPlatforms.map(({ platform, market }) => `${platforms[platform]?.name || platform}（${market}）`).join('、')}`
    : '待采集。确认搜索词后，点击「开始采集」。' }),
    source1688 ? el('label', {}, ['1688 查询方式 ', source1688]) : null,
    el('p', { class: 'a4-guardrail', text: '采集只取页面公开字段；登录由你本人在浏览器窗口完成，不绕验证码、不绕风控；控制频率，可随时停止，已采数据保留。' }),
    el('div', { class: 'inline-actions guide-capture-actions' }, [back, start, changePlatforms, refresh, choices.length ? selectionStatus : null]), notice);
}

const intakeExamples = [
  { title: '给特定人群解决小麻烦', text: '想找适合租房党、不打孔就能装的桌下理线小物，规格清楚、轻小好运输。' },
  { title: '低竞争的具体商品', text: '想看看带刻度的硅胶理线贴，规格清楚、评价稳定的。' },
  { title: '只想看看有没有人吐槽', text: '搜搜桌下理线有没有人抱怨掉胶、不好贴；只看公开吐槽，不下结论。' },
];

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
  let purposeValue = stored?.purpose || '';
  const save = (draft) => {
    stored = { platformSelection: picker.value(), purpose: purposeValue, ...draft };
    localStorage.setItem(key, JSON.stringify(stored));
  };
  const picker = platformPicker(Array.isArray(stored?.platformSelection) ? stored.platformSelection : [], (platformSelection) => {
    save({ requirements: goal.value, platformSelection });
  }, request);
  picker.element.classList.add('a1-platform-picker');
  goal.addEventListener('input', () => {
    save({ requirements: goal.value });
    status.textContent = '';
  });
  const selectionSettings = el('section');
  const readSelectionOverrides = selectionOverrides(selectionSettings, request, request);
  const purposeOptions = [
    { value: '', label: '自动识别' }, { value: 'buy', label: '购买自用' },
    { value: 'sell', label: '找销售机会' }, { value: 'source', label: '找货源' },
  ];
  const purposeButtons = purposeOptions.map(({ value, label }) => el('button', {
    type: 'button', class: 'a1-chip', 'aria-pressed': String(value === purposeValue),
    text: label,
    onclick: (event) => {
      purposeValue = value;
      for (const button of purposeButtons) button.setAttribute('aria-pressed', String(button === event.currentTarget));
      save({ requirements: goal.value });
    },
  }));
  const purposeGroup = el('fieldset', { class: 'a1-chipfield' }, [
    el('legend', { text: '这次想干嘛（可跳过）' }),
    el('div', { class: 'a1-chiprow', role: 'group', 'aria-label': '选品目的（可选）' }, purposeButtons),
  ]);
  const examples = el('section', { class: 'a1-examples', 'aria-label': '选品需求示例' }, [
    el('h3', { text: '不知道怎么写？点一个改改' }),
    ...intakeExamples.map(({ title, text }) => el('button', { type: 'button', class: 'a1-example', onclick: () => {
      goal.value = text;
      save({ requirements: text });
      status.textContent = '已填入示例，可以直接改。';
      goal.focus();
      goal.setSelectionRange(text.length, text.length);
    } }, [el('b', { text: title }), el('span', { text })])),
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
        jobId: stored.id, requirements, purpose: purposeValue, platformSelection, selectionOverrides: await readSelectionOverrides(),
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
    goal, examples, picker.element, purposeGroup, selectionSettings, controls, status,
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
window.addEventListener('focus', () => {
  roundChecklistKey = undefined;
  void loadRoundChecklists();
});
window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });
init();
