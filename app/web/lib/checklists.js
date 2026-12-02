import { el } from './render.js';

const names = { tiktok_shop: 'TikTok Shop', amazon: '亚马逊', ozon: 'Ozon', taobao: '淘宝' };
const decisions = { investigate: '继续查证', sample: '准备买样', pause: '暂缓', abandon: '放弃' };
const opportunities = { buyer: '谁会买', trigger: '什么时候会买', alternative: '现在用什么替代', gap: '可能没被满足的需求',
  next_action: '下一步验证', stop_condition: '什么情况停止' };
const costs = { target_price: '目标售价', sample_budget: '买样预算', first_order_limit: '首批资金上限', quote: '供应商报价',
  minimum_order: '起订量', sample_fee: '样品费', lead_time: '交期', shipping: '运费', packaging: '包装',
  platform_fee: '平台费用', return_loss: '退货损耗', sample_outlay: '实际买样投入', decision_reason: '决定依据' };

function pick(options, value = '') {
  return el('select', {}, Object.entries(options).map(([key, text]) =>
    el('option', { value: key, text, selected: key === value })));
}
function field(name, value = '', long = false) {
  const input = el(long ? 'textarea' : 'input', { 'aria-label': name, maxlength: long ? 1000 : 500, ...(long && { rows: 3 }) });
  input.value = value;
  return { input, label: el('label', {}, [name, input]) };
}

export async function renderChecklists(container, request, write, seed = {}) {
  const status = el('p', { role: 'status', text: '正在读取核对清单…' });
  container.replaceChildren(status);
  try {
    const [records, reports] = await Promise.all([request('/api/decision-checklists'), request('/api/provider-research')]);
    if (!status.isConnected) return;
    const history = el('div', { class: 'inline-actions' });
    const editor = el('div');
    function showList() {
      history.replaceChildren(el('button', { type: 'button', class: 'ghost', text: '新建方向', onclick: () => draw({}) }),
        ...records.map((record) => el('button', { type: 'button', class: 'ghost',
          text: record.title, onclick: () => draw(record) })));
    }
    function draw(record) {
      const title = field('商品方向', record.title);
      title.input.maxLength = 160;
      const platform = pick({ '': '待核对', ...names }, record.platform || '');
      const market = field('目标站点代码', record.market);
      market.input.placeholder = '例如 US。未知可留空';
      const reportChoices = { '': '暂不关联报告', ...Object.fromEntries(reports.map((report) =>
        [report.id, `${names[report.platform] || report.platform} · ${report.market} · ${report.query} · ${report.window}`])) };
      if (record.report && !reportChoices[record.report.id]) reportChoices[record.report.id] = `${record.report.platform} · ${record.report.market} · ${record.report.window}`;
      const report = pick(reportChoices, record.report?.id || '');
      const source = field('补充证据与来源', record.source_note, true);
      source.input.placeholder = '可记录商品原页、供应商报价来源、日期或试样结果';
      const decision = pick({ '': '尚未决定', ...decisions }, record.decision || '');
      const fields = Object.fromEntries(Object.entries({ ...opportunities, ...costs }).map(([key, label]) =>
        [key, field(label, record.fields?.[key])]));
      const summary = el('p', { class: 'hint', text: record.demand === 'target_market_signal'
        ? `已关联目标站点报告，可用于核对供给${record.report?.sales_signal ? '和有口径的成交线索' : ''}。细分需求仍待验证。`
        : record.report?.scope === 'reference' ? '关联报告仅供规格或找货参考。目标站点需求待验证。' : '目标站点需求待验证。' });
      const save = el('button', { type: 'button', text: '保存核对清单', onclick: async () => {
        save.disabled = true;
        try {
          const saved = await write('/api/decision-checklists', {
            id: record.id, expectedVersion: record.version || 0, title: title.input.value, platform: platform.value,
            market: market.input.value, sourceNote: source.input.value, decision: decision.value, reportId: report.value,
            fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value.input.value])),
          });
          const index = records.findIndex(({ id }) => id === saved.id);
          if (index < 0) records.unshift(saved);
          else records[index] = saved;
          showList();
          draw(saved);
          status.textContent = '核对清单已保存。';
        } catch (error) { status.textContent = error.message; }
        finally { save.disabled = false; }
      } });
      const reportLink = record.report && el('a', {
        href: `/?report=${encodeURIComponent(record.report.id)}#${({ tiktok_shop: 'tiktok_shop', amazon: 'amazon', ozon: 'ozon' })[record.report.platform] || 'retail-research'}`,
        text: '打开已关联报告',
      });
      const evidenceLabel = record.demand === 'target_market_signal'
        ? record.report?.sales_signal ? '目标站点供给及有口径的成交线索' : '目标站点供给线索'
        : record.report?.scope === 'reference' ? '规格与找货参考' : '尚未关联可核对的报告';
      const nextHint = record.demand === 'target_market_signal'
        ? '核对同规格竞品、用户使用场景和替代品，记录会推翻这个方向的证据。'
        : '先在目标站点找可核对的商品或用户需求，再核对同规格货源。';
      const handoff = el('section', { class: 'card checklist-summary', 'aria-label': '试单前核对' }, [
        el('h2', { text: '试单前核对' }),
        el('dl', {}, [
          el('dt', { text: '现有依据' }), el('dd', { text: evidenceLabel }),
          el('dt', { text: '下一步验证' }), el('dd', { text: record.fields?.next_action || '待填写' }),
          el('dt', { text: '停止条件' }), el('dd', { text: record.fields?.stop_condition || '待填写' }),
          el('dt', { text: '我的决定' }), el('dd', { text: decisions[record.decision] || '尚未决定' }),
        ]),
        !record.fields?.next_action ? el('button', { type: 'button', class: 'ghost', text: '填入下一步核对建议', onclick: () => {
          if (!fields.next_action.input.value.trim()) fields.next_action.input.value = nextHint;
          fields.next_action.input.focus();
        } }) : null,
        ...(reportLink ? [reportLink] : []),
      ]);
      editor.replaceChildren(
        handoff,
        el('h2', { text: '机会清单' }),
        el('div', { class: 'professional-plan-form' }, [title.label, el('label', {}, ['目标平台', platform]), market.label,
          ...Object.keys(opportunities).map((key) => fields[key].label)]),
        el('h2', { text: '证据清单' }), summary,
        el('div', { class: 'professional-plan-form' }, [el('label', {}, ['关联调研报告', report]), source.label]),
        el('h2', { text: '决策记录' }),
        el('p', { class: 'hint', text: '缺项保持待核对。填写金额时附币种或单位。' }),
        el('div', { class: 'professional-plan-form' }, [
          el('label', {}, ['我的决定', decision]), ...Object.keys(costs).map((key) => {
            fields[key].input.placeholder = '待核对';
            return fields[key].label;
          }),
        ]), save,
      );
    }
    showList();
    draw(seed.title ? seed : records[0] || {});
    status.textContent = '';
    container.replaceChildren(history, editor, status);
  } catch (error) { status.textContent = error.message; }
}

export function counterexampleEditor(batchId, request, write) {
  const content = el('div');
  const detail = el('details', {}, [el('summary', { text: '证伪条件与反例' }), content]);
  detail.addEventListener('toggle', async () => {
    if (!detail.open || content.childNodes.length) return;
    const status = el('p', { role: 'status', text: '正在读取本轮证据…' });
    content.append(status);
    try {
      const { falsifier, assessment, observations, version: latestVersion } = await request(`/api/counterexample?batchId=${encodeURIComponent(batchId)}`);
      let version = latestVersion;
      if (!falsifier) { status.textContent = '本轮未设定证伪条件。'; return; }
      const state = pick({ insufficient: '本轮无足够证据核对', supported: '有证据的反例' }, assessment?.status || 'insufficient');
      const explanation = field('反例说明', assessment?.explanation, true);
      const options = el('select', { multiple: true, size: 5, 'aria-label': '本轮观察' },
        observations.filter((row) => row.id).map((row) => el('option', {
          value: row.id, text: `${row.title || '未获取标题'} · ${row.id}`, selected: assessment?.observation_ids.includes(row.id),
        })));
      const evidence = el('label', {}, ['引用本轮观察（可多选）', options]);
      evidence.hidden = state.value !== 'supported';
      state.addEventListener('change', () => { evidence.hidden = state.value !== 'supported'; });
      content.replaceChildren(el('p', { text: falsifier.text }), el('label', {}, ['核对状态', state]), evidence,
        explanation.label, el('button', { type: 'button', text: '保存核对结果', onclick: async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const saved = await write('/api/counterexample', { batchId, expectedVersion: version, falsifierId: falsifier.id, status: state.value,
              observationIds: state.value === 'supported' ? Array.from(options.selectedOptions, (item) => item.value) : [],
              explanation: explanation.input.value });
            version = saved.assessment.version;
            status.textContent = '核对结果已保存。';
          } catch (error) { status.textContent = error.message; }
          finally { button.disabled = false; }
        } }), status);
      status.textContent = '';
    } catch (error) { status.textContent = error.message; }
  });
  return detail;
}
