/**
 * 单一任务入口：页面按钮与 Agent Skill 脚本都经 submit() 进命令总线。
 * 服务启动时重放未完成命令（MV3 的「worker 重启重放」在新形态下的触发点改写）。
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ok, err } from '../core/shared/result.ts';
import { createCommandBus } from '../core/service/command-bus.ts';
import { createCaptureService } from '../core/service/capture.service.ts';
import { createQueryService } from '../core/service/query.service.ts';
import { createMarkerService } from '../core/service/marker.service.ts';
import { createDecisionService } from '../core/service/decision.service.ts';
import { createRecoveryService } from '../core/service/recovery.service.ts';
import { createAnalysisService, guidedRecommendationView, localAssistantGuidance, needsLocalDraftRepair, recommendationsFromQueries } from '../core/service/analysis.service.ts';
import { createProviderResearch, providerReportInput } from '../core/service/provider-research.ts';
import { createAssistantHost } from './assistant-host.ts';
import { CODEX_SELECTION_TIMEOUT_MS, codexFailureReason, generateCodexSelection } from './codex-selection.ts';
import { createTaobaoAlliance } from './taobao-alliance.ts';
import { retailCsvItems } from '../core/service/retail-csv.ts';
import { previewRetailWorkbook } from '../core/service/retail-xlsx.ts';
import { createDirectResearch } from './direct-research.ts';
import { createSelectionProfiles, selectionContext, conflictsWithSelection } from '../core/service/selection-profile.ts';
import { createDecisionChecklist } from '../core/service/decision-checklist.ts';
import { readTaobaoDetail } from '../collector/taobao-detail.ts';
import { createDecisionSettings } from '../core/service/decision-settings.ts';
import { createDemandSignalService } from '../core/service/demand-signal.service.ts';
import { createUsageLedger } from '../core/service/usage-ledger.ts';
import { queryFastMossViaCodex } from './fastmoss-codex.ts';
import { createCollector, summarizeRunSites } from '../collector/run.ts';
import { loadPlaywright, browserUsable } from '../collector/driver.ts';
import { failure } from '../core/shared/errors.ts';
import { parsePlatformSelection, type PlatformSelection } from '../core/shared/assistant-contracts.ts';
import { captureDomesticWeb, isDomesticWebSite, webProductLink, type DomesticWebSite } from '../collector/domestic-web.ts';

const fixedLoginSites = {
  taobao: { name: '淘宝', host: 'taobao.com', url: 'https://www.taobao.com/' },
  '1688': { name: '1688', host: '1688.com', url: 'https://login.1688.com/member/signin.htm' },
  xiaohongshu: { name: '小红书', host: 'xiaohongshu.com', url: 'https://www.xiaohongshu.com/explore' },
  douyin: { name: '抖音', host: 'douyin.com', url: 'https://www.douyin.com/' },
  pinduoduo: { name: '拼多多', host: 'yangkeduo.com', url: 'https://mobile.yangkeduo.com/' },
};

export async function createTaskRuntime({ repos, paths, generateSelection = generateCodexSelection,
  generateAudit = (evidence) => generateCodexSelection('', { auditEvidence: evidence, signal: AbortSignal.timeout(32_000) }),
  direct = null,
  fastMossQuery = queryFastMossViaCodex, decisionPolicy = null, assistantEnv = process.env }) {
  // 第三方调用账本（KV 方案）：复用 AnalysisRepository 的 analysis:api-usage 键，零新依赖。
  // 只记录元数据并输出配额「提示」；绝不阻断调用、不自动切源、不自动重试。
  const usageLedger = createUsageLedger({
    get: async () => (await repos.AnalysisRepository.get('api-usage')).data,
    set: (value) => repos.AnalysisRepository.set('api-usage', value),
  });
  const observeUsage = (entry) => usageLedger.observe(entry);
  direct ||= createDirectResearch({ observe: observeUsage });
  const common = {
    snapshots: repos.SnapshotRepository,
    events: repos.EventRepository,
    settings: repos.SettingsRepository,
    session: repos.SessionRepository,
    admin: repos.AdminRepository,
    recoverable: repos.RecoverableRepository,
    rules: repos.RuleRepository,
  };
  const services = {
    capture: createCaptureService(common),
    query: createQueryService(common),
    marker: createMarkerService(common),
    decision: createDecisionService(common),
    recovery: createRecoveryService(common),
    analysis: createAnalysisService({ analysis: repos.AnalysisRepository, settings: repos.SettingsRepository, snapshots: repos.SnapshotRepository, rules: repos.RuleRepository, runs: repos.RunRepository,
      recoverable: repos.RecoverableRepository }),
  };
  const collector = createCollector({ repos, services, paths });
  const providerResearch = createProviderResearch(repos.AnalysisRepository);
  const demandSignals = createDemandSignalService(repos.AnalysisRepository);
  const profiles = createSelectionProfiles(repos.SettingsRepository);
  const decisionSettings = await createDecisionSettings(repos.SettingsRepository);
  const checklists = createDecisionChecklist(repos.AnalysisRepository, repos.SnapshotRepository, repos.RunRepository,
    services.analysis.counterexample, decisionPolicy, decisionSettings.read);
  const host = createAssistantHost(repos.SettingsRepository, paths.root, assistantEnv);
  const alliance = createTaobaoAlliance(process.env, fetch, observeUsage);
  const assistantJobs = new Map();
  let activeAssistantJob;
  let activeAssistantController;
  let assistantConnectionProbe;
  const captureCommands = new Set(['CAPTURE_RUN', 'ASSISTANT_CAPTURE', 'WORKBENCH_CAPTURE']);
  let activeCapture;
  const platformQueries = new Map();
  const domesticQueries = new Set<DomesticWebSite>();
  const platformResultKey = (sessionId, platform) => `guided-platform:${sessionId}:${platform}`;

  async function retailWebSearch(input) {
    const platform = input?.platform;
    const query = typeof input?.query === 'string' ? input.query.trim() : '';
    if (!isDomesticWebSite(platform) || !query || query.length > 800 ||
      (/^https?:/iu.test(query) ? !webProductLink(platform, query) : query.length > 80)) {
      return err('STORAGE_FAILED', '请输入搜索词或该平台可识别的商品原页链接', '搜索词最多 80 字，链接需属于当前平台');
    }
    const site = (await repos.SiteRepository.get(platform)).data;
    if (!site || site.deleted_at || !site.terms_checked) return err('AUTH_REQUIRED', '请在基础配置核验平台条款并登录', '打开对应平台的登录入口');
    if (domesticQueries.has(platform)) return err('CAPTURE_RUNNING', '该平台已有网页采集任务', '等待当前查询结束');
    domesticQueries.add(platform);
    try {
      const response = await captureDomesticWeb(platform, query, collector.auth);
      if (!response.ok) return response;
      return submit({ type: 'PROVIDER_RESEARCH_SAVE', report: providerReportInput(response.data) });
    } finally {
      domesticQueries.delete(platform);
    }
  }

  function source1688Report(data, query, market) {
    return providerReportInput({ ...data, provider: 'linkfox', market, query,
      window: data.queriedAt.slice(0, 10), coverage: `首页面返回 ${data.items.length} 条可核对商品`,
      items: data.items.map((item) => ({ ...item, price_type: '展示批发价' })),
    });
  }

  async function restoreLegacy1688Result(result) {
    const data = result?.data;
    if (data?.id || !data?.items?.length || data.platform !== '1688' || !data.queriedAt) return result;
    // 旧版 LinkFox 结果只存于需求卡。使用内容派生的 ID，重复打开仍指向同一份报告。
    const digest = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    const id = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
    const existing = (await repos.AnalysisRepository.get(`provider-research:${id}`)).data;
    if (existing) return { ...result, data: existing };
    const saved = await providerResearch.save(source1688Report(data, result.query, result.market), { direct: true, id });
    return saved.ok ? { ...result, data: saved.data } : result;
  }

  async function guidedPlatformQuery(sessionId, input) {
    const research = await services.analysis.getResearch(sessionId);
    if (!research.ok) return research;
    const platform = input?.platform;
    const selected = research.data.draft?.guided_platforms?.find((row) => row.platform === platform);
    const query = typeof input?.query === 'string' ? input.query.trim() : '';
    if (!selected || platform === 'taobao' || !query || query.length > (platform === '1688' ? 50 : 80) ||
      conflictsWithSelection(query, research.data.session.selection_context)) {
      return err('STORAGE_FAILED', '平台未选中，或搜索词无效、与排除条件冲突', '检查本轮平台与搜索词');
    }
    const method = input.method ?? 'auto';
    if (!['auto', 'web', 'linkfox'].includes(method) || (platform !== '1688' && method !== 'auto')) {
      return err('STORAGE_FAILED', '当前平台不支持该查询方式', '重新选择平台查询方式');
    }
    const key = platformResultKey(sessionId, platform);
    if (platformQueries.has(key)) return err('STALE_WRITE', '这个平台正在查询', '等本轮查询结束再试');
    const task = (async () => {
      const options = { platform, market: selected.market, query, limit: 10 };
      const viaHost = platform === 'tiktok_shop' && !direct.status().data.fastmoss;
      const viaWeb = isDomesticWebSite(platform) && (platform !== '1688' || method === 'web' || (method === 'auto' && !direct.status().data.linkfox));
      const response = viaWeb ? await retailWebSearch(options) : platform === '1688' ? await direct.search1688(query)
        : viaHost ? await queryHostFastMoss(options) : await direct.search(options);
      let outcome = response;
      const data = response.data;
      if (response.ok && data?.items?.length && !viaWeb) {
        const report = platform === '1688' ? source1688Report(data, query, selected.market) : providerReportInput(data);
        outcome = await submit({ type: 'PROVIDER_RESEARCH_SAVE', direct: !viaHost, report });
      }
      const saved = outcome.data ?? null;
      const result = { platform, market: selected.market, query, method, state: !outcome.ok ? 'failed' : saved?.items?.length ? 'done' : 'empty',
        message: outcome.ok ? null : [outcome.message, outcome.hint].filter(Boolean).join('。'), code: outcome.ok ? null : outcome.code, completed_at: new Date().toISOString(), data: saved };
      if (!outcome.ok || result.state === 'empty') {
        const previous = (await repos.AnalysisRepository.get(key)).data;
        if (previous?.data?.items?.length) result.previous = previous.data;
        else if (previous?.previous) result.previous = previous.previous;
      }
      await repos.AnalysisRepository.set(key, result);
      return ok(result);
    })().finally(() => platformQueries.delete(key));
    platformQueries.set(key, { query, method });
    return task;
  }

  async function queryHostFastMoss(options) {
    if ((await host.status()).data.host === 'workbuddy') {
      return err('AUTH_REQUIRED', '请在 WorkBuddy 对话使用已授权的 FastMoss', '在宿主对话查询后，通过 Skill 回传报告');
    }
    return fastMossQuery(options, { workspace: paths.root });
  }

  async function refreshBatchFacts(batchId) {
    const run = (await repos.RunRepository.find(batchId)).data;
    if (!run?.ended_at || run.deleted_at) return;
    const plan = (await repos.AnalysisRepository.get(`plan:${batchId}`)).data;
    await services.analysis.facts(batchId, { plan, queryResults: run.units || run.sites || [] });
  }

  async function closeInterruptedCapture(run) {
    const batchId = run.batch_id;
    const stored = (await repos.SnapshotRepository.findByBatch(batchId)).data
      .filter((row) => row.record_status === 'stored').length;
    const message = '本轮采集中断。已保存的商品明细仍可查看，未完成的搜索词可另开一轮采集。';
    const sites = (run.units || run.sites || []).map((site) => ['pending', 'running'].includes(site.status)
      ? { ...site, status: 'failed', reason: '本轮采集中断' } : site);
    for (const unit of run.plan_units || []) {
      if (!sites.some((site) => site.query_id === unit.query_id)) {
        sites.push({ ...unit, status: unit.url_pattern_check === false ? 'rule_missing' : 'failed', stored: 0,
          reason: unit.reason || '采集中断前未执行此搜索词',
          ...(run.units && { commandId: `${batchId}:${unit.site_id}:${unit.query_id}` }) });
      }
    }
    const status = { state: stored ? 'partial' : 'failed', ended_at: new Date().toISOString(), sites, message };
    await repos.RunRepository.upsert({ batch_id: batchId, ...status, stored,
      ...(run.units && { units: sites, sites: summarizeRunSites(sites) }) });
    const task = (await repos.TaskRepository.get()).data;
    if (task.batch_id === batchId && task.state === 'running') await repos.TaskRepository.patch(status);
    return { ...status, batchId, results: sites, stored };
  }

  async function generateAssistantPlan(text, overrides, purpose, signal, updatePhase, platformSelection: PlatformSelection[]) {
    if (await services.analysis.getMode() !== 'agent_assisted') {
      return err('PERMISSION_DENIED', '请在基础配置中开启 Agent 协作。', '开启后回到助手点击下一步');
    }
    const useWorkBuddy = (await host.status()).data.host === 'workbuddy';
    const controller = new AbortController();
    if (signal.aborted) return err('STALE_WRITE', '已取消生成', '可以修改需求后重试');
    let onCancel;
    const profile = await profiles.read();
    if (!profile.ok) return profile;
    if (overrides?.expectedVersion != null && overrides.expectedVersion !== profile.data.version) {
      return err('STALE_WRITE', '个人选品设置已变化，请刷新助手后核对本轮设置', '刷新后保留原需求并重新生成');
    }
    const context = selectionContext(profile.data, overrides, text);
    let timer;
    let guidance;
    let localFallbackReason = '';
    let networkIssue = false;
    const timeout = new Error('Codex timeout');
    if (useWorkBuddy) {
      guidance = localAssistantGuidance(text, context);
      localFallbackReason = 'workbuddy';
    } else try {
      updatePhase('generating');
      guidance = await Promise.race([
        generateSelection(text, { signal: AbortSignal.any([controller.signal, signal]), selectionContext: context, purpose,
          onNetworkIssue: () => { networkIssue = true; updatePhase('reconnecting'); } }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(timeout), CODEX_SELECTION_TIMEOUT_MS); }),
        new Promise((_, reject) => {
          onCancel = () => reject(new Error('cancelled'));
          signal.addEventListener('abort', onCancel, { once: true });
        }),
      ]);
    } catch (error) {
      if (signal.aborted) return err('STALE_WRITE', '已取消生成', '可以修改需求后重试');
      controller.abort();
      guidance = localAssistantGuidance(text, context);
      localFallbackReason = error === timeout && networkIssue ? 'network' : codexFailureReason(error, error === timeout);
      if (!guidance.queries.length && purpose === 'buy') return err('STORAGE_FAILED', '暂未识别到商品名，请补充具体商品后重试。', '例如：20 元以内的 A5 笔记本');
    } finally {
      clearTimeout(timer);
      if (onCancel) signal.removeEventListener('abort', onCancel);
    }
    if (signal.aborted) return err('STALE_WRITE', '已取消生成', '可以修改需求后重试');
    updatePhase(localFallbackReason ? 'saving_local' : 'saving');
    const suggestions = guidance.preference_suggestion;
    if (!localFallbackReason && typeof suggestions?.evidence === 'string' && suggestions.evidence.trim().length >= 4 &&
      text.includes(suggestions.evidence.trim())) {
      await submit({ type: 'SELECTION_PROFILE_UPDATE', action: 'suggest', expectedVersion: profile.data.version,
        text: suggestions.text, kind: suggestions.kind, evidence: suggestions.evidence });
    }
    guidance = { ...guidance,
      queries: guidance.queries.filter((query) => !conflictsWithSelection(query, context)),
      recommendations: guidance.recommendations?.filter((row) =>
        [row?.name, row?.reason, row?.check].every((value) => typeof value === 'string' && value.trim()) &&
        !conflictsWithSelection(row.name, context)),
    };
    if (!localFallbackReason && !guidance.recommendations?.length) {
      const local = localAssistantGuidance(text, context);
      if (local.recommendations.length) {
        guidance = local;
        localFallbackReason = 'no_recommendations';
        updatePhase('saving_local');
      } else {
        guidance.recommendations = recommendationsFromQueries(guidance.queries);
      }
    }
    if (!guidance.queries.length && !useWorkBuddy) {
      return err('STORAGE_FAILED', '当前方向与本轮排除条件冲突', '修改需求，或在本轮取消对应偏好');
    }
    const started = await services.analysis.startAgentResearch({ taskType: guidance.taskType }, context);
    if (!started.ok) return started;
    const sessionId = started.data.session.session_id;
    const staged = await submit({ type: 'GUIDED_PLAN_STAGE', sessionId, expectedVersion: started.data.session.version,
      localFallback: Boolean(localFallbackReason), localFallbackReason,
      guidance: { ...guidance, type: 'guided_plan' }, platformSelection, purpose });
    if (!staged.ok) return staged;
    return submit({ type: 'GUIDED_PLAN_UPDATE', sessionId, expectedVersion: staged.data.session.version, action: 'preview' });
  }

  function startAssistantJob(input) {
    const text = typeof input.requirements === 'string' ? input.requirements.trim() : '';
    if (!text || text.length > 500) return err('STORAGE_FAILED', '请填写 1 至 500 字的选品需求', '补充需求后再点下一步');
    if (!/^[a-f0-9-]{36}$/i.test(input.jobId || '')) return err('STORAGE_FAILED', '请刷新助手后再试', '生成任务缺少标识');
    if (input.platformSelection == null || (Array.isArray(input.platformSelection) && !input.platformSelection.length)) {
      return err('STORAGE_FAILED', '请至少选择一个查询平台。', '在需求下方勾选本轮平台');
    }
    const platformSelection = parsePlatformSelection(input.platformSelection);
    if (!platformSelection) {
      return err('STORAGE_FAILED', '请选择有效的平台和站点', '核对本轮所选平台');
    }
    const existing = assistantJobs.get(input.jobId);
    if (existing) return ok(existing);
    if (activeAssistantJob) return err('STALE_WRITE', '已有选品建议正在生成', '等待当前任务结束或取消后重试');

    const job = { id: input.jobId, requirements: text, state: 'running', phase: 'checking' };
    assistantJobs.set(job.id, job);
    activeAssistantJob = job;
    const controller = new AbortController();
    activeAssistantController = controller;
    if (assistantJobs.size > 20) assistantJobs.delete(assistantJobs.keys().next().value);
    const purpose = ['buy', 'sell', 'source'].includes(input.purpose) ? input.purpose
      : /找货源|供应商|进货|拿货/u.test(text) ? 'source'
        : /想卖|选品机会|销售机会|做.{0,30}(?:市[场場]|美国站|TikTok|电商|生意)|想做.{0,10}(?:TikTok|亚马逊|Ozon)/iu.test(text) ? 'sell' : 'buy';
    void generateAssistantPlan(text, input.selectionOverrides, purpose, controller.signal, (phase) => {
      if (job.state !== 'running') return;
      job.phase = phase;
    }, platformSelection).then((result) => {
      if (job.state === 'cancelled') return;
      if (result.ok) { job.state = 'done'; job.result = result.data; }
      else { job.state = 'failed'; job.message = result.message; }
    }).catch(() => {
      if (job.state === 'cancelled') return;
      job.state = 'failed';
      job.message = '生成建议失败，请重试。';
    }).finally(() => {
      if (activeAssistantJob === job) { activeAssistantJob = null; activeAssistantController = null; }
    });
    return ok(job);
  }

  async function assistantReadiness() {
    const settings = (await repos.SettingsRepository.get()).data;
    const siteId = 'taobao'; // 与智能助手的计划编译站点一致
    const site = (await repos.SiteRepository.get(siteId)).data;
    const mode = settings.analysis_mode || 'agent_assisted';
    const issue = (code, message, site_id = siteId) => ({ ready: false, code, message, site_id });
    if (mode !== 'agent_assisted') return issue('ASSISTANT_DISABLED', '请在基础配置中开启 Agent 协作。', null);
    if (!site?.enabled || site.deleted_at || !site.terms_checked) return issue('SITE_DISABLED', '请在配置页核验并启用淘宝。');
    const rule = (await repos.RuleRepository.get(siteId, site.rule_version || 'v1')).data;
    if (!rule?.entry_urls?.[0]) return issue('RULE_MISSING', '淘宝采集入口暂不可用。');
    const auth = await collector.auth.status(siteId);
    if (auth.logging_in) return issue('AUTH_IN_PROGRESS', '请完成浏览器里的淘宝登录。');
    // 登录态门禁只看凭据；验证拦截是采集态，由本轮采集结果如实呈现，不在这里冒充登录问题。
    const check = await collector.auth.requireValid(siteId, { markExpired: false });
    if (!check.ok) return issue(check.code, check.code === 'AUTH_EXPIRED' ? '淘宝登录已过期，请重新登录。' : '采集前需要你登录一次淘宝。');
    return { ready: true, site_id: siteId };
  }

  const handlers = {
    TODO_SAVE: async (command) => {
      const key = 'workbench:todos';
      const list = (await repos.AnalysisRepository.get(key)).data || [];
      if (command.id) {
        if (command.remove === true && list.some((item) => item.id === command.id && item.done)) {
          return repos.AnalysisRepository.set(key, list.filter((item) => item.id !== command.id));
        }
        if (typeof command.done !== 'boolean' || !list.some((item) => item.id === command.id)) {
          return err('STALE_WRITE', '找不到这条待办或状态无效', '刷新待办列表后再试');
        }
        return repos.AnalysisRepository.set(key, list.map((item) => item.id === command.id ? { ...item, done: command.done } : item));
      }
      const title = typeof command.title === 'string' ? command.title.trim() : '';
      if (!title || title.length > 180 || list.length >= 200) return err('STORAGE_FAILED', '请填写 1 至 180 字，待办最多 200 条', '检查待办内容或移除已完成项');
      return repos.AnalysisRepository.set(key, [...list, { id: randomUUID(), title, done: false }]);
    },
    SELECTION_PROFILE_UPDATE: (command) => profiles.update(command),
    DECISION_CHECKLIST_DELETE: (command) => checklists.remove(command),
    DECISION_CHECKLIST_SAVE: (command) => checklists.save(command),
    DECISION_LAYER_UPDATE: (command) => checklists.updateDecisionLayer(command),
    DECISION_SETTINGS_UPDATE: (command) => decisionSettings.update(command),
    COUNTEREXAMPLE_SAVE: async (command) => {
      if ((await repos.RunRepository.find(command.batchId)).data?.deleted_at) {
        return err('STALE_WRITE', '采集轮次已删除', '恢复轮次后再核对');
      }
      return services.analysis.saveCounterexample(command);
    },
    INTERVIEW_SCOPE_UPDATE: (command) => services.analysis.updateInterviewScope(command),
    AGENT_RESEARCH_START: (command) => services.analysis.startAgentResearch(command),
    AGENT_RESEARCH_GUIDANCE: (command) => services.analysis.applyAgentGuidance(command),
    AGENT_RESEARCH_ANSWER: (command) => services.analysis.acceptAgentAnswer(command),
    ASSISTANT_HOST_UPDATE: (command) => host.update(command.host),
    PROVIDER_RESEARCH_SAVE: (command) => providerResearch.save(command.report, { direct: command.direct === true }),
    DEMAND_SIGNAL_SAVE: (command) => demandSignals.save(command.report),
    PROVIDER_RESEARCH_DISPLAY: (command) => providerResearch.addDisplayDetails(command.reportId, command.items),
    SITE_ADD: (c) => {
      const s = c.site || {};
      // 显式白名单：密码类字段一律丢弃，配置页不录密码、服务端不存密码
      return repos.SiteRepository.add({
        site_id: s.site_id, name: s.name, host: s.host,
        account_label: s.account_label, login_url: s.login_url,
        terms_checked: s.terms_checked,
      });
    },
    SETTINGS_UPDATE: (c) => services.analysis.setMode(c.analysis_mode),
    INTENT_SET: (c) => services.analysis.setIntent(c),
    GUIDE_CANDIDATES_SET: (c) => services.analysis.setGuideCandidates(c),
    PLAN_COMPILE: (c) => services.analysis.compile(c),
    RESEARCH_SESSION_START: (c) => services.analysis.startResearch(c),
    GUIDANCE_ANSWER_SET: (c) => services.analysis.answerResearch(c),
    PLAN_CONFIRM: (c) => services.analysis.confirmPlan(c),
    RESEARCH_SESSION_CANCEL: (c) => services.analysis.cancelResearch(c),
    PRO_PLAN_DRAFT: (c) => services.analysis.draftProfessionalPlan(c),
    PRO_PLAN_CONFIRM: (c) => services.analysis.confirmProfessionalPlan(c),
    GUIDE_REQUEST: (c) => services.analysis.createRequest({ ...c, kind: 'guide' }),
    OBSERVATION_REQUEST: (c) => services.analysis.createRequest({ ...c, kind: 'observation' }),
    SITE_REMOVE: (c) => repos.SiteRepository.softDelete(c.siteId),
    SITE_TOGGLE: (c) => repos.SiteRepository.update(c.siteId, { enabled: Boolean(c.enabled) }),
    SITE_TERMS: (c) => repos.SiteRepository.update(c.siteId, { terms_checked: Boolean(c.checked) }),
    SITE_RESTORE: (c) => repos.SiteRepository.restore(c.siteId),
    SITE_UPDATE: (c) => {
      const p = c.patch || {};
      const pick = (k) => (Object.hasOwn(p, k) ? { [k]: p[k] } : {});
      const patch = {
        ...pick('name'), ...pick('host'), ...pick('account_label'),
        ...pick('login_url'), ...pick('terms_checked'),
      };
      return repos.SiteRepository.update(c.siteId, patch);
    },
    AUTH_BEGIN: async (c) => {
      const pw = await loadPlaywright();
      if (!pw || !(await browserUsable(pw))) return failure('PLAYWRIGHT_MISSING', { site: c.siteId });
      const siteRes = await repos.SiteRepository.get(c.siteId);
      let site = siteRes.ok ? siteRes.data : null;
      const fixed = Object.hasOwn(fixedLoginSites, c.siteId) ? fixedLoginSites[c.siteId] : null;
      if (fixed) {
        const { name, host } = fixed;
        if (!site?.terms_checked && c.termsChecked !== true) {
          return err('RULE_MISSING', `尚未确认${name}条款`, `在基础配置勾选已核验${name}条款`);
        }
        if (!site) {
          const added = await repos.SiteRepository.add({ site_id: c.siteId, name, host, terms_checked: true });
          if (!added.ok) return added;
          site = added.data;
        } else if (site.deleted_at) {
          const restored = await repos.SiteRepository.restore(c.siteId);
          if (!restored.ok) return restored;
        }
        const updated = await repos.SiteRepository.update(c.siteId, { enabled: c.siteId === 'taobao', terms_checked: true,
          name, host, login_url: '' });
        if (!updated.ok) return updated;
        site = updated.data;
      }
      site ||= {};
      const ruleRes = await repos.RuleRepository.get(c.siteId, site.rule_version || 'v1');
      const rule = ruleRes.ok ? ruleRes.data : {};
      const url = fixed?.url || c.url || site.login_url || (rule.login_urls || [])[0]
        || (rule.entry_urls || [])[0] || (site.host ? `https://${site.host}/` : null);
      let intervalMs = 1500;
      try {
        const rt = JSON.parse(await fs.readFile(path.join(paths.root, 'app', 'config', 'runtime.json'), 'utf8'));
        intervalMs = Number(rt.auth_snapshot_interval_ms) || intervalMs;
      } catch { /* 用默认值 */ }
      return collector.auth.beginLogin(c.siteId, { playwright: pw, url, intervalMs });
    },
    AUTH_FINISH: (c) => collector.auth.finishLogin(c.siteId),
    AUTH_CANCEL: (c) => collector.auth.cancelLogin(c.siteId),
    AUTH_MARK: (c) => collector.auth.mark(c.siteId, c.status),
    CAPTURE_RUN: async (c) => {
      const batchId = c.batchId || `batch:${c.commandId}`;
      const existing = (await repos.RunRepository.find(batchId)).data;
      if (existing?.ended_at) return ok({
        state: existing.state, batchId, results: existing.units || existing.sites || [], stored: existing.stored || 0,
      });
      // 页面先保存 intent/plan，再把同一批次交给采集器，避免“只改显示、不改实际 URL”。
      const savedPlan = c.batchId ? (await repos.AnalysisRepository.get(`plan:${c.batchId}`)).data : null;
      const plan = c.plan || savedPlan || null;
      const units = plan?.units || [];
      if (activeCapture?.stopRequested) return err('CAPTURE_RUNNING', '已取消等待中的采集', '需要采集时重新提交');
      const result = await collector.run({
        ...c,
        batchId,
        plan,
        keywords: units.map((u) => u.keyword).filter(Boolean),
        pages: units.length ? 1 : c.pages,
        intent_version: plan?.intent_version || null,
        plan_version: plan?.plan_version || null,
      }).catch(async (error) => {
        const run = (await repos.RunRepository.find(batchId)).data;
        if (!run || run.ended_at) throw error;
        return ok(await closeInterruptedCapture(run));
      });
      if (result.ok) await services.analysis.facts(result.data.batchId, { plan, queryResults: result.data.results });
      return result;
    },
    ASSISTANT_CAPTURE: async (c) => {
      const research = await services.analysis.getResearch(c.sessionId);
      if (!research.ok) return research;
      const session = research.data.session;
      const platforms = research.data.draft?.guided_platforms;
      if (platforms?.length && !platforms.some(({ platform }) => platform === 'taobao')) {
        return err('PERMISSION_DENIED', '本轮没有选择淘宝', '在已选平台中发起查询');
      }
      if (session.mode !== 'agent_assisted') return failure('PERMISSION_DENIED');
      if (c.guidedOnly && !research.data.draft?.requirements) return failure('PERMISSION_DENIED');
      if (!research.data.draft?.queries?.length) {
        return err('STALE_WRITE', '计划缺少明确的查找方向', '补充检索词并重新确认计划');
      }
      const alreadyConfirmed = session.state === 'plan_confirmed' && session.version === c.expectedVersion + 1;
      if (!alreadyConfirmed && (session.state !== 'plan_draft' || session.version !== c.expectedVersion)) {
        return err('STALE_WRITE', '计划已变化', '查看最新草案后再确认');
      }
      const previous = alreadyConfirmed && (await repos.RunRepository.find(session.batch_id)).data;
      if (!previous) {
        const setup = await assistantReadiness();
        if (!setup.ready) return ok({ setup, run: null, facts: null });
      }
      const confirmed = alreadyConfirmed ? ok(research.data) : await services.analysis.confirmPlan(c);
      if (!confirmed.ok) return confirmed;
      const plan = confirmed.data.plan;
      if (!plan) return err('STALE_WRITE', '已确认计划不可用', '重新预览计划');
      const capture = previous ? null : await handlers.CAPTURE_RUN({ batchId: plan.batch_id, plan });
      const run = (await repos.RunRepository.find(plan.batch_id)).data;
      const facts = run?.ended_at
        ? (await services.analysis.facts(plan.batch_id, { plan, queryResults: run.units || run.sites })).data
        : null;
      return ok({ run, facts, capture_error: capture?.ok === false ? capture : null });
    },
    GUIDED_PLAN_UPDATE: (c) => services.analysis.updateGuidedPlan(c),
    GUIDED_PLAN_STAGE: (c) => services.analysis.applyAgentGuidance(c),
    WORKBENCH_CAPTURE: async (c) => {
      const current = (await services.analysis.effectivePlan()).data;
      if ((current?.plan.plan_id ?? null) !== c.expectedPlanId) {
        return err('STALE_WRITE', '生效计划已变化', '请检查更新后的计划，再开始采集');
      }
      return handlers.CAPTURE_RUN({ batchId: `batch:${c.commandId}`, plan: current?.plan });
    },
    CAPTURE_STOP: ({ sessionId } = {}) => {
      if (sessionId && activeCapture?.sessionId !== sessionId) return ok({ stopped: false });
      const stopped = collector.stop();
      if (activeCapture) activeCapture.stopRequested = true;
      return ok({ stopped: stopped || Boolean(activeCapture) });
    },
    MARKER_SET: (c) => services.marker.setMarker(c),
    MARKER_IMPORT: (c) => services.marker.importList(c),
    DECISION_STATE: (c) => services.decision.setState(c),
    DECISION_CORRECTION: (c) => services.decision.appendCorrection(c),
    DECISION_MANUAL: (c) => services.decision.manualFieldValue(c),
    DECISION_IGNORE: (c) => services.decision.ignoreAnomaly(c),
    UNDO: (c) => services.recovery.undo(c),
    SNAPSHOT_DELETE: async (c) => {
      const run = (await repos.RunRepository.find(c.batchId)).data;
      const records = (await repos.SnapshotRepository.findByBatch(c.batchId)).data || [];
      if (typeof c.batchId !== 'string' || !c.batchId || typeof c.snapshotId !== 'string' ||
        run?.deleted_at || (run && !run.ended_at) ||
        !records.some((row) => row.snapshot_id === c.snapshotId && row.record_status === 'stored')) {
        return err('STALE_WRITE', '这条商品明细不可删除', '刷新结果后重新选择');
      }
      const result = await services.recovery.undo({ ...c, targetId: c.snapshotId });
      if (result.ok) await refreshBatchFacts(c.batchId);
      return result;
    },
    RUN_DELETE: async (c) => {
      if (typeof c.batchId !== 'string' || !c.batchId) return err('STORAGE_FAILED', '缺少采集轮次', '选择历史采集后重试');
      const run = (await repos.RunRepository.find(c.batchId)).data;
      if (!run?.ended_at || run.deleted_at) return err('STALE_WRITE', '这轮采集不可删除', '只可删除仍可见的已结束轮次');
      const opId = `run-delete:${c.commandId}`;
      const createdAt = new Date().toISOString();
      await repos.RecoverableRepository.put({ op_id: opId, kind: 'run', batch_id: c.batchId, target_refs: [], created_at: createdAt });
      const result = await repos.RunRepository.upsert({ batch_id: c.batchId, deleted_at: createdAt, delete_op_id: opId });
      return result.ok ? ok({ opId, batchId: c.batchId }) : result;
    },
    COLLECTION_PURGE: async (c) => {
      if (typeof c.opId !== 'string' || c.confirm !== true) return err('STALE_WRITE', '请确认永久删除', '重新打开删除确认');
      const result = await repos.AdminRepository.purgeDeletedCollection(c.opId);
      if (result.ok && result.data.kind === 'undo') await refreshBatchFacts(result.data.batchId);
      return result;
    },
    CLEAR_ALL: (c) => services.recovery.clearAll(c),
    TEMP_SORT_OFF: (c) => services.recovery.setTempSortOff(c),
    RESTORE: async (c) => {
      const list = (await repos.RecoverableRepository.list()).data || [];
      const op = c.opId ? list.find((o) => o.op_id === c.opId) : list.findLast((o) => !o.restored_at);
      if (op?.kind === 'run') {
        if (!op.restored_at) {
          const run = (await repos.RunRepository.find(op.batch_id)).data;
          if (!run || run.delete_op_id !== op.op_id) return err('STALE_WRITE', '这条轮次恢复记录已失效', '刷新历史后重试');
          const result = await repos.RunRepository.upsert({ batch_id: op.batch_id, deleted_at: null, delete_op_id: null });
          if (!result.ok) return result;
          await repos.RecoverableRepository.markRestored(op.op_id);
        }
        return ok({ opId: op.op_id, restored: true, kind: 'run' });
      }
      if (op && op.kind === 'site') {
        await repos.SiteRepository.restore(op.site_id);
        await repos.RecoverableRepository.markRestored(op.op_id);
        return ok({ opId: op.op_id, restored: true, kind: 'site' });
      }
      const result = await services.recovery.restore(c);
      if (result.ok && op?.batch_id) await refreshBatchFacts(op.batch_id);
      return result;
    },
  };

  const bus = createCommandBus({
    commands: repos.CommandLogRepository,
    handlers,
    onChanged: () => undefined,
  });
  for (const run of (await repos.RunRepository.list()).data) {
    if (run.state === 'running' && !run.ended_at) {
      await closeInterruptedCapture(run);
      await refreshBatchFacts(run.batch_id);
    }
  }
  await bus.replay();

  function submit(input) {
    if (input.type === 'GUIDE_CANDIDATES_SET') {
      return services.analysis.validateGuideCandidates(input).then((validated) => validated.ok
        ? bus.execute({ ...validated.data, commandId: `guide:${randomUUID()}`, type: input.type })
        : validated);
    }
    const command = {
      ...input,
      commandId: input.commandId || `cmd:${randomUUID()}`,
      type: input.type,
    };
    if (!command.type || !Object.hasOwn(handlers, command.type)) {
      return Promise.resolve(err('STORAGE_FAILED', '未知的操作类型', '刷新页面后再试，或检查请求参数'));
    }
    if (command.type === 'CLEAR_ALL' && activeCapture) {
      return Promise.resolve(err('CAPTURE_RUNNING', '采集进行中，无法清空数据', '停止采集或等待完成后再清空'));
    }
    if (!captureCommands.has(command.type)) return bus.execute(command);
    if (activeCapture) {
      if (activeCapture.commandId === command.commandId && activeCapture.type === command.type) return activeCapture.result;
      return Promise.resolve(err('CAPTURE_RUNNING', '已有采集请求正在准备或执行', '到采集进度查看当前轮；结束后可重新提交'));
    }
    const reservation = { commandId: command.commandId, type: command.type, sessionId: command.sessionId, stopRequested: false };
    activeCapture = reservation;
    reservation.result = bus.execute(command).finally(() => {
      if (activeCapture === reservation) activeCapture = undefined;
    });
    return reservation.result;
  }

  async function captureStatus() {
    const result = await repos.TaskRepository.get();
    const task = result.data;
    if (!task?.batch_id) return result;
    const run = (await repos.RunRepository.find(task.batch_id)).data;
    if (task.state === 'running' || (run && !run.deleted_at)) return ok({ ...task, a0: await a0Report(task.batch_id, run) });
    return ok({ state: 'idle', sites: [], started_at: null, ended_at: null, message: '' });
  }

  async function a0Report(batchId, run) {
    const [intent, plan, facts] = await Promise.all(['intent', 'plan', 'facts']
      .map(async (key) => (await repos.AnalysisRepository.get(`${key}:${batchId}`)).data));
    if (!intent && !plan) return null;
    const snapshotId = run?.guide_snapshot_id || intent?.guide_snapshot_id;
    const snapshot = snapshotId && (await repos.AnalysisRepository.get(snapshotId)).data;
    return {
      intent: Boolean(intent), plan: Boolean(plan), skipped_units: plan?.coverage_declaration?.skipped_units || [],
      guide_source: snapshot?.source || (intent?.guide_source === 'local_template' ? 'local_template' : null),
      guide_rejected: intent?.guide_rejected || null, facts: Boolean(facts),
    };
  }

  async function state() {
    const task = (await captureStatus()).data;
    const cfg = (await repos.SettingsRepository.get()).data;
    const authStates = {};
    for (const s of (await repos.SiteRepository.list()).data) {
      authStates[s.site_id] = await collector.auth.status(s.site_id);
    }
    return {
      ok: true,
      data: {
        schemaVersion: 2,
        task,
        default_site: cfg.default_site,
        analysis_mode: cfg.analysis_mode || 'agent_assisted',
        authStates,
        running: collector.isRunning(),
      },
    };
  }

  return Object.freeze({
    cancelAssistantJob: (id) => {
      const job = assistantJobs.get(id);
      if (!job) return err('STORAGE_FAILED', '找不到生成任务', '重新提交需求');
      if (activeAssistantJob === job && job.state === 'running' && !['saving', 'saving_local'].includes(job.phase)) {
        job.state = 'cancelled';
        activeAssistantController.abort();
      }
      return ok(job);
    },
    decisionChecklists: checklists.list,
    decisionSettings: decisionSettings.read,
    checklistFalsification: async (batchId) => ok(await checklists.falsification(batchId)),
    todos: async () => ok((await repos.AnalysisRepository.get('workbench:todos')).data || []),
    guidedPlatformQuery,
    retailWebSearch,
    auditCandidateRetail: (input) => checklists.auditRetail(input, (url) => readTaobaoDetail(url, collector.auth)),
    suggestCandidateAudit: async (input) => checklists.suggestAudit(input,
      (await services.analysis.getMode()) === 'agent_assisted' && (await host.status()).data.host === 'codex' ? generateAudit : null),
    sourceCandidate1688: (input) => checklists.source1688(input, direct.search1688, direct.detail1688),
    counterexample: async (batchId) => (await repos.RunRepository.find(batchId)).data?.deleted_at
      ? err('STALE_WRITE', '采集轮次已删除', '恢复轮次后再核对') : services.analysis.counterexample(batchId),
    selectionProfile: profiles.read,
    directResearchStatus: direct.status,
    configureDirectResearch: direct.configure,
    testDirectResearchConnection: direct.testConnection,
    apiUsageSummary: () => usageLedger.summary(),
    directResearchSearch: async (input) => {
      const result = await direct.search(input);
      if (!result.ok || !result.data) return result;
      return submit({ type: 'PROVIDER_RESEARCH_SAVE', direct: true, report: providerReportInput(result.data) });
    },
    hostResearchSearch: async (input) => {
      const market = input?.market;
      const query = typeof input?.query === 'string' ? input.query.trim() : '';
      const limit = input?.limit;
      if (input?.platform !== 'tiktok_shop' || typeof market !== 'string' ||
        !/^(US|GB|DE|JP|TH|ID|VN|MY|PH|SG|MX|BR|ES|FR|IT)$/.test(market) ||
        !query || query.length > 80 || ![10, 20].includes(limit)) {
        return err('STORAGE_FAILED', '当前仅支持 TikTok Shop 后台查询', '检查平台、站点和关键词');
      }
      const result = await queryHostFastMoss({ market, query, limit });
      if (!result.ok || !result.data) return result;
      return submit({ type: 'PROVIDER_RESEARCH_SAVE', report: providerReportInput(result.data) });
    },
    retailStatus: () => ok({ configured: alliance.configured }),
    retailWorkbook: async (input) => {
      if (!['taobao', '1688', 'tmall', 'jd', 'pinduoduo', 'douyin', 'xiaohongshu', 'other_cn'].includes(input?.platform)) {
        return err('STORAGE_FAILED', '请选择导入平台', '从国内平台页打开导入');
      }
      let preview;
      try { preview = await previewRetailWorkbook(input.workbook); }
      catch (error) { return err('STORAGE_FAILED', error.message, '下载模板并检查表格格式'); }
      if (input.confirm !== true) return ok(preview);
      if (!preview.items.length) return err('STORAGE_FAILED', '表格中没有可导入的有效行', '按预览提示修改后重新上传');
      return submit({ type: 'PROVIDER_RESEARCH_SAVE', report: providerReportInput({
        provider: 'retail_csv', platform: input.platform, market: 'CN', query: 'Excel 候选',
        tool: 'Excel 导入', window: '见各条记录', items: preview.items,
      }) });
    },
    retailImport: async (input) => {
      if (!['taobao', '1688', 'tmall', 'jd', 'pinduoduo', 'douyin', 'xiaohongshu', 'other_cn'].includes(input?.platform) ||
        typeof input.source !== 'string' || !input.source.trim() ||
        typeof input.observedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.observedAt) ||
        Number.isNaN(Date.parse(input.observedAt)) ||
        (input.budget != null && (!Number.isFinite(input.budget) || input.budget <= 0))) {
        return err('STORAGE_FAILED', '请填写来源、平台及观察日期', '按表格导入区的要求补齐');
      }
      let items;
      try { items = retailCsvItems(input.csv); }
      catch (error) { return err('STORAGE_FAILED', error.message, '检查 CSV 表头和行格式'); }
      return submit({ type: 'PROVIDER_RESEARCH_SAVE', report: providerReportInput({
        provider: 'retail_csv', platform: input.platform, market: 'CN', query: input.query || '表格候选',
        tool: input.source, window: input.observedAt, budget: input.budget, items,
      }) });
    },
    retailSearch: async (input) => {
      const queries = Array.isArray(input?.queries) ? [...new Set(input.queries
        .filter((value) => typeof value === 'string').map((value) => value.trim()).filter(Boolean))] : [];
      const budget = input?.budget ?? null;
      if (!queries.length || queries.length > 3 || queries.some((query) => query.length > 80) ||
        (budget !== null && (!Number.isFinite(budget) || budget <= 0))) {
        return err('STORAGE_FAILED', '请输入 1 至 3 个搜索词，预算为正数或留空', '修改查询条件后重试');
      }
      if (!alliance.configured) return err('PERMISSION_DENIED', '淘宝联盟接口尚未配置', '可以先用表格导入');
      const results = [];
      for (const query of queries) {
        try {
          const items = await alliance.search(query, budget);
          if (!items.length) { results.push({ query, status: 'empty' }); continue; }
          const report = await submit({ type: 'PROVIDER_RESEARCH_SAVE', report: providerReportInput({
            provider: 'taobao_alliance', platform: 'taobao', market: 'CN', query, budget,
            tool: '淘宝联盟物料搜索', window: new Date().toISOString(), items,
          }) });
          results.push(report.ok ? { query, status: 'done', report: report.data } : { query, status: 'failed', message: report.message });
        } catch (error) {
          results.push({ query, status: 'failed', message: error.name === 'TimeoutError' ? '淘宝联盟查询超时' :
            error.message.startsWith('淘宝联盟') ? error.message : '淘宝联盟查询未完成，请检查网络或权限' });
        }
      }
      return ok(results);
    },
    assistantHost: host.status,
    checkAssistantConnection: async () => {
      const current = await host.status();
      if (!current.ok) return current;
      if (current.data.host === 'workbuddy') {
        return ok({ host: 'workbuddy', state: current.data.mode, checked_at: new Date().toISOString() });
      }
      if (!assistantConnectionProbe) {
        const signal = AbortSignal.timeout(CODEX_SELECTION_TIMEOUT_MS);
        assistantConnectionProbe = (async () => {
          let state = 'connected';
          let networkIssue = false;
          try {
            await generateSelection('给一个 A5 笔记本的检索词和核对项，用于连接测试。', {
              signal, onNetworkIssue: () => { networkIssue = true; },
            });
          } catch (error) { state = signal.aborted && networkIssue ? 'network' : codexFailureReason(error, signal.aborted); }
          return ok({ host: 'codex', state, checked_at: new Date().toISOString() });
        })().finally(() => { assistantConnectionProbe = undefined; });
      }
      return assistantConnectionProbe;
    },
    fastMossStatus: host.fastMossStatus,
    startAssistantJob,
    assistantJob: (id) => ok(assistantJobs.get(id) || null),
    workBuddyHandoff: host.workBuddy,
    providerReports: providerResearch.list,
    demandSignals: demandSignals.list,
    assistantHistory: async () => {
      const [storedSessions, storedRuns, platformResults] = await Promise.all([
        repos.AnalysisRepository.list('session:'), repos.RunRepository.list(), repos.AnalysisRepository.list('guided-platform:'),
      ]);
      if (!storedSessions.ok) return storedSessions;
      if (!storedRuns.ok) return storedRuns;
      if (!platformResults.ok) return platformResults;
      const byBatch = new Map(storedRuns.data.filter((run) => run.ended_at && !run.deleted_at).map((run) => [run.batch_id, run]));
      const bySession = new Map();
      for (const { key, value } of platformResults.data) {
        const id = key.slice('guided-platform:'.length, key.lastIndexOf(':'));
        const rows = bySession.get(id) || [];
        rows.push(value);
        bySession.set(id, rows);
      }
      const sessions = storedSessions.data.map(({ value }) => value).filter((session) => session?.session_id && session.state !== 'cancelled');
      const history = await Promise.all(sessions.map(async (session) => {
        const run = byBatch.get(session.batch_id);
        const rows = bySession.get(session.session_id) || [];
        if (!run && (session.batch_id || !rows.length)) return null;
        const draft = (await repos.AnalysisRepository.get(`plan-draft:${session.session_id}`)).data;
        const endedAt = [run?.ended_at, ...rows.map((row) => row.completed_at || row.data?.imported_at || row.data?.queriedAt)]
          .filter(Boolean).sort().at(-1) || session.updated_at;
        return { sessionId: session.session_id, batchId: run?.batch_id, endedAt,
          title: draft?.requirements_summary || draft?.requirements || draft?.queries?.join('、') || '选品采集',
          count: (run?.stored || 0) + rows.reduce((total, row) => total + (row.data?.items?.length || row.previous?.items?.length || 0), 0) };
      }));
      return ok(history.filter((entry) => entry && entry.count > 0)
        .sort((a, b) => String(b.endedAt).localeCompare(String(a.endedAt))));
    },
    guidedStatus: async (id) => {
      const research = await services.analysis.getResearch(id);
      if (!research.ok || !research.data.draft ||
        (!research.data.draft.requirements && research.data.session.state !== 'plan_confirmed')) {
        return err('STALE_WRITE', '这个引导任务不可用', '回到对话打开最新的需求卡');
      }
      const { session, draft, plan } = research.data;
      const run = session.batch_id ? (await repos.RunRepository.find(session.batch_id)).data : null;
      const resultRemoved = Boolean(run?.deleted_at || (!run && session.state === 'plan_confirmed' && session.plan_id
        && (!plan || await repos.RunRepository.wasPurged(session.batch_id))));
      const facts = run?.ended_at && !run.deleted_at ? (await repos.AnalysisRepository.get(`facts:${run.batch_id}`)).data : null;
      const displayDraft = guidedRecommendationView(draft, session.selection_context);
      const platformResults = {};
      for (const { platform } of draft.guided_platforms || []) {
        if (platform === 'taobao') continue;
        const key = platformResultKey(id, platform);
        const saved = (await repos.AnalysisRepository.get(key)).data;
        const pending = platformQueries.get(key);
        if (pending) platformResults[platform] = { state: 'running', query: pending.query, method: pending.method, previous: saved?.data?.items?.length ? saved.data : saved?.previous };
        else if (saved) {
          const result = platform === '1688' ? await restoreLegacy1688Result(saved) : saved;
          const previous = platform === '1688' && result.previous
            ? (await restoreLegacy1688Result({ ...result, data: result.previous,
              query: result.previous.query || result.previous.keyword || result.query })).data : result.previous;
          platformResults[platform] = previous ? { ...result, previous } : result;
        }
      }
      const guidance = session.batch_id ? await a0Report(session.batch_id, run) : null;
      const currentGuide = !session.batch_id && session.mode === 'agent_assisted'
        ? (await services.analysis.guide(session.target_site || 'taobao')).data : null;
      return ok({ session, draft: displayDraft, run, facts, platformResults, result_removed: resultRemoved,
        guide_source: guidance?.guide_source || currentGuide?.source || (draft.local_fallback ? 'local_template' : null),
        guide_rejected: guidance?.guide_rejected || currentGuide?.rejection_reason || null,
        needs_local_repair: session.state === 'plan_draft' && needsLocalDraftRepair(draft, session.selection_context) });
    },
    assistantReadiness: async () => ok(await assistantReadiness()),
    stopCapture: handlers.CAPTURE_STOP,
    captureStatus,
    submit, state, sites: async () => {
      const result = await repos.SiteRepository.list(false);
      if (!result.ok) return result;
      return ok(await Promise.all(result.data.map(async (site) => {
        const auth = await collector.auth.status(site.site_id);
        return { ...site, auth_status: auth.status, auth_code: auth.code };
      })));
    },
    results: async (filters) => {
      const allRuns = (await repos.RunRepository.list(true)).data;
      const latestRun = allRuns.findLast((run) => !run.deleted_at);
      let batchId = filters.batchId || 'latest';
      if (batchId === 'latest') {
        // 尚无采集记录时用不存在的批次占位，保持「本轮」视图与声明一致，不静默退回累计
        batchId = latestRun?.batch_id || '__no_run__';
      }
      let evidence = null;
      if (batchId === filters.evidenceBatch && batchId !== 'all') {
        const facts = (await repos.AnalysisRepository.get(`facts:${batchId}`)).data;
        const queryId = facts?.queries?.find((query) => query.query_id === filters.evidenceQuery)?.query_id;
        const ceiling = facts?.budget?.max_price;
        const budgetGroup = Number.isFinite(ceiling) &&
          ['at_or_below', 'above', 'unavailable'].includes(filters.evidenceBudget) ? filters.evidenceBudget : null;
        if (queryId || budgetGroup) evidence = { batchId, queryId, budgetGroup, ceiling };
      }
      return services.query.dashboard({ ...filters, batchId, latestBatchId: latestRun?.batch_id || null, evidence,
        excludedBatchIds: allRuns.filter((run) => run.deleted_at).map((run) => run.batch_id) });
    },
    runs: async () => {
      const result = await repos.RunRepository.list();
      return result.ok ? ok(await Promise.all(result.data.map(async (run) => ({ ...run, a0: await a0Report(run.batch_id, run) })))) : result;
    },
    visibleFacts: async (batchId) => {
      const run = (await repos.RunRepository.find(batchId)).data;
      if (run?.deleted_at) return ok(null);
      const saved = await repos.AnalysisRepository.get(`facts:${batchId}`);
      if (run?.ended_at && !saved.data?.field_availability) {
        return services.analysis.facts(batchId, { queryResults: run.units || run.sites || [] });
      }
      return saved;
    },
    recoverables: () => repos.RecoverableRepository.list(),
    deletedCollections: () => repos.AdminRepository.listDeletedCollections(),
    authStatus: (id) => collector.auth.status(id),
    resetSession: () => services.recovery.resetTempSortOff(),
    guide: (siteId) => services.analysis.guide(siteId),
    facts: (batchId) => services.analysis.facts(batchId),
    analysisGet: (key) => repos.AnalysisRepository.get(key),
    researchSession: (id) => services.analysis.getResearch(id),
    activeResearch: () => services.analysis.activeResearch(),
    professionalPlan: () => services.analysis.getProfessionalPlan(),
    effectivePlan: () => services.analysis.effectivePlan(),
    agentNext: () => services.analysis.nextAgentSession(),
    agentResearch: (id) => services.analysis.getResearch(id),
    agentStart: (c) => submit({ ...c, type: 'AGENT_RESEARCH_START' }),
    agentGuidance: (c) => submit({ ...c, type: 'AGENT_RESEARCH_GUIDANCE' }),
    agentAnswer: (c) => submit({ ...c, type: 'AGENT_RESEARCH_ANSWER' }),
    collector, services, repos,
  });
}
