/**
 * 宿主 AI 协作桥接。此脚本只在本机 Skill 中运行，并读取服务启动时创建的短期令牌。
 * 用法：
 *   node --import tsx scripts/guide.ts start direction_validation
 *   node --import tsx scripts/guide.ts next
 *   node --import tsx scripts/guide.ts readiness
 *   node --import tsx scripts/guide.ts guide-materials [siteId]
 *   node --import tsx scripts/guide.ts guide-candidates <JSON 文件>
 *   node --import tsx scripts/guide.ts session <sessionId>
 *   node --import tsx scripts/guide.ts question <sessionId> <version> <field> <question> [why]
 *   node --import tsx scripts/guide.ts answer <sessionId> <version> <answer>
 *   node --import tsx scripts/guide.ts scope <sessionId> <version> <targetSite> <queries> [controlQuery]
 *   node --import tsx scripts/guide.ts draft <sessionId> <version> <keyword> [signalWatch] [falsifier] [maxPrice]
 *   node --import tsx scripts/guide.ts confirm <sessionId> <version>
 *   node --import tsx scripts/guide.ts confirm-and-capture <sessionId> <version>
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const bridgeFile = path.join(root, 'data', '.agent-bridge.json');
const [command, ...args] = process.argv.slice(2);

async function bridge() {
  try { return JSON.parse(await fs.readFile(bridgeFile, 'utf8')); }
  catch { throw new Error('选品台未运行。先执行 node --import tsx skills/auto-pick-studio/scripts/start.ts'); }
}
async function request(method, pathname, body) {
  const b = await bridge();
  const r = await fetch(`http://127.0.0.1:${b.port}${pathname}`, {
    method, headers: { 'content-type': 'application/json', 'x-auto-pick-agent-token': b.token },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await r.json();
  if (!payload.ok) throw new Error(`${payload.message || '请求失败'}${payload.hint ? `：${payload.hint}` : ''}`);
  const data = payload.data;
  if (command === 'import-research' && data?.id) {
    const view = ['amazon', 'tiktok_shop', 'ozon'].includes(data.platform) ? data.platform : `${data.provider}-research`;
    data.workbench_url = `http://127.0.0.1:${b.port}/?report=${encodeURIComponent(data.id)}#${view}`;
  }
  if (command === 'demand-scan' && data?.id) {
    data.results_url = `http://127.0.0.1:${b.port}/?demandSignal=${encodeURIComponent(data.id)}#results`;
  }
  if (command === 'retail-search') {
    for (const row of data) if (row.report) row.workbench_url = `http://127.0.0.1:${b.port}/?report=${encodeURIComponent(row.report.id)}#retail-research`;
  }
  if (['stage', 'stage-json', 'preview', 'session'].includes(command) && data?.draft?.requirements) {
    data.assistant_url = `http://127.0.0.1:${b.port}/assistant.html?session=${encodeURIComponent(data.session.session_id)}`;
  }
  if (command === 'readiness' || data?.setup) {
    const setup = data.setup || data;
    if (!setup.ready) setup.setup_url = `http://127.0.0.1:${b.port}/?view=config${setup.site_id ? `&site=${encodeURIComponent(setup.site_id)}` : '#analysis-settings'}`;
  }
  if (['confirm-and-capture', 'session'].includes(command) && data?.run?.batch_id) {
    data.results_url = `http://127.0.0.1:${b.port}/?batch=${encodeURIComponent(data.run.batch_id)}#results`;
  }
  console.log(JSON.stringify(data, null, 2));
}

try {
  if (command === 'next') await request('GET', '/api/agent-bridge/next');
  else if (command === 'demand-scan') {
    const [filename] = args;
    if (!filename) throw new Error('用法：demand-scan <结构化结果 JSON 文件>');
    const report = JSON.parse((await fs.readFile(filename, 'utf8')).replace(/^\uFEFF/u, ''));
    await request('POST', '/api/agent-bridge/demand-scan', report);
  } else if (command === 'demand-signals') {
    await request('GET', '/api/agent-bridge/demand-scan');
  }
  else if (command === 'retail-search') {
    const [words = '', ceiling] = args;
    const budget = ceiling ? Number(ceiling) : null;
    if (ceiling && (!Number.isFinite(budget) || budget <= 0)) throw new Error('预算需为正数或留空');
    await request('POST', '/api/agent-bridge/retail-search', { queries: words.split('|'), budget });
  }
  else if (command === 'import-research') {
    const [filename] = args;
    if (!filename || (await fs.stat(filename)).size > 256 * 1024) throw new Error('请提供不超过 256 KB 的外部调研 JSON 文件。');
    const report = JSON.parse((await fs.readFile(filename, 'utf8')).replace(/^\uFEFF/, ''));
    await request('POST', '/api/agent-bridge/provider-research', report);
  }
  else if (command === 'readiness') await request('GET', '/api/agent-bridge/readiness');
  else if (command === 'facts') {
    if (!args[0]) throw new Error('用法：facts <batchId>');
    await request('GET', `/api/agent-bridge/facts?batchId=${encodeURIComponent(args[0])}`);
  } else if (command === 'counterexample') {
    if (!args[0]) throw new Error('请指定采集轮次');
    await request('GET', `/api/agent-bridge/counterexample?batchId=${encodeURIComponent(args[0])}`);
  } else if (command === 'save-counterexample') {
    const record = JSON.parse(args[0] || '{}');
    await request('POST', '/api/agent-bridge/counterexample', record);
  }
  else if (command === 'session') await request('GET', `/api/agent-bridge/sessions/${encodeURIComponent(args[0] || '')}`);
  else if (command === 'start') {
    const options = args[1] ? JSON.parse(args[1]) : {};
    await request('POST', '/api/agent-bridge/sessions', {
      taskType: args[0], selectionOverrides: options,
      targetSiteRequired: options.targetSiteRequired === true, targetSite: options.targetSite,
    });
  }
  else if (command === 'question') {
    const [sessionId, version, field, question, why = '这一步用于明确下一轮检索与观察口径。'] = args;
    await request('POST', `/api/agent-bridge/sessions/${encodeURIComponent(sessionId)}`, { action: 'guidance', expectedVersion: Number(version), guidance: { type: 'question', field, question, why_now: why } });
  } else if (command === 'answer') {
    const [sessionId, version, ...answer] = args;
    await request('POST', `/api/agent-bridge/sessions/${encodeURIComponent(sessionId)}`, { action: 'answer', expectedVersion: Number(version), answer: answer.join(' ') });
  } else if (command === 'skip' || command === 'scope') {
    const [sessionId, version, targetSite, words = '', controlQuery] = args;
    await request('POST', `/api/agent-bridge/sessions/${encodeURIComponent(sessionId)}`, {
      action: command === 'skip' ? 'answer' : 'scope', expectedVersion: Number(version),
      ...(command === 'skip' ? { skip: true } : { targetSite, queries: words.split('|'), controlQuery }),
    });
  } else if (command === 'guide-materials') {
    await request('GET', `/api/intent/guide?siteId=${encodeURIComponent(args[0] || 'taobao')}`);
  } else if (command === 'guide-candidates') {
    if (!args[0]) throw new Error('用法：guide-candidates <JSON 文件>');
    const payload = JSON.parse((await fs.readFile(args[0], 'utf8')).replace(/^\uFEFF/u, ''));
    await request('POST', '/api/intent/guide/candidates', payload);
  } else if (command === 'stage-json') {
    const [sessionId, version, filename] = args;
    if (!sessionId || !version || !filename) throw new Error('用法：stage-json <sessionId> <version> <JSON 文件>');
    const guidance = JSON.parse((await fs.readFile(filename, 'utf8')).replace(/^\uFEFF/u, ''));
    await request('POST', `/api/agent-bridge/sessions/${encodeURIComponent(sessionId)}`, {
      action: 'guidance', expectedVersion: Number(version), guidance: { ...guidance, type: 'guided_plan' },
    });
  } else if (command === 'draft' || command === 'stage') {
    const [sessionId, version, keyword, signal_watch = '', falsifier = '检查是否存在与该方向不相符的样本。', maxPrice, requirements] = args;
    const queries = (keyword || '').split('|').map((query) => query.trim()).filter(Boolean);
    const max_price = maxPrice ? Number(maxPrice) : null;
    const type = command === 'stage' ? 'guided_plan' : 'plan_draft';
    await request('POST', `/api/agent-bridge/sessions/${encodeURIComponent(sessionId)}`, { action: 'guidance', expectedVersion: Number(version), guidance: { type, requirements, queries, signal_watch, falsifier, max_price } });
  } else if (command === 'preview') {
    const [sessionId, version] = args;
    await request('POST', `/api/agent-bridge/sessions/${encodeURIComponent(sessionId)}`, { action: 'preview', expectedVersion: Number(version) });
  } else if (command === 'confirm' || command === 'confirm-and-capture') {
    const [sessionId, version] = args;
    await request('POST', `/api/agent-bridge/sessions/${encodeURIComponent(sessionId)}`, { action: command, expectedVersion: Number(version), siteId: 'taobao' });
  } else {
    throw new Error('用法：start | next | readiness | session | question | answer | skip | scope | stage | preview | draft | confirm | confirm-and-capture | import-research | facts | counterexample | save-counterexample');
  }
} catch (e) {
  console.error(String(e.message || e));
  process.exitCode = 1;
}
