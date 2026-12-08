import { el } from './render.js';

const formulas = {
  simplified: '简化 ·（售价 − 采购 − 头程）÷ 售价',
  full: '完整 ·（售价 − 采购 − 头程 − 佣金 − 广告 − 退货损耗）÷ 售价',
  net: '净口径 ·（到手价 − 全部成本）÷ 到手价',
};

export async function renderDecisionSettings(container, request) {
  const status = el('p', { role: 'status', text: '正在读取判定口径…' });
  container.replaceChildren(status);
  const fetch = (body?) => request('/api/decision-policy', body);
  const label = (name, input) => el('label', {}, [name, input]);
  const number = (value, isRatio = false) => el('input', { type: 'number', min: isRatio ? '0' : '1',
    ...(isRatio ? { max: '100', step: 'any' } : { step: '1' }),
    value: isRatio ? Number((value * 100).toPrecision(15)) : value, required: '' });
  const select = (choices, current) => el('select', {}, Object.entries(choices).map(([key, name]) =>
    el('option', { value: key, selected: key === current, text: name })));
  const checkbox = (checked) => el('input', { type: 'checkbox', checked });
  function draw(config, message = '') {
    const margin = number(config.thresholds.margin, true);
    const demand = number(config.thresholds.demand);
    const monopoly = number(config.thresholds.monopoly, true);
    const returns = number(config.thresholds.return, true);
    const formula = select(formulas, config.formula);
    const maxAge = number(config.evidence.maxAgeDays);
    const minOrders = number(config.evidence.minReturnOrders);
    const search = select({ tool_estimate_allowed: '允许授权工具估算', direct_only: '仅直接统计' }, config.evidence.searchBasis);
    const monopolyBasis = el('input', { required: '', maxlength: 120, value: config.evidence.monopolyBasis });
    const returnBasis = el('input', { required: '', maxlength: 120, value: config.evidence.returnBasis });
    const listing = checkbox(config.level.requireTargetListingForL2);
    const sample = checkbox(config.level.requireSamplePlanForL3);
    const save = el('button', { type: 'submit', text: '保存口径' });
    const enable = el('button', { type: 'button', class: 'ghost',
      text: config.enabledAt ? '停用正式判定' : '确认启用正式判定',
      onclick: () => submit(config.enabledAt ? { operation: 'disable' } : { operation: 'enable', confirm: true }) });
    const form = el('form', {}, [
      el('div', { class: 'professional-plan-form' }, [
        label('最低毛利率（%）', margin), label('最低月搜索次数', demand), label('最高头部份额（%）', monopoly),
        label('最高退货率（%）', returns), label('毛利公式', formula),
      ]),
      el('details', {}, [el('summary', { text: '证据与分级' }),
        el('div', { class: 'professional-plan-form' }, [label('证据时效（天）', maxAge), label('最少履约订单', minOrders),
          label('月搜索量来源要求', search), label('头部份额统计口径', monopolyBasis), label('退货统计口径', returnBasis),
          label('L2 需目标站供给材料', listing), label('L3 需买样验证条件', sample),
        ]),
      ]),
      el('div', { class: 'inline-actions' }, [save, enable]),
    ]);
    let dirty = false;
    let busy = false;
    form.oninput = () => { dirty = true; enable.disabled = !config.enabledAt || busy; };
    form.onsubmit = (event) => {
      event.preventDefault();
      void submit({ operation: 'save', config: { formula: formula.value, thresholds: {
        margin: margin.valueAsNumber / 100, demand: demand.valueAsNumber,
        monopoly: monopoly.valueAsNumber / 100, return: returns.valueAsNumber / 100,
      }, evidence: { maxAgeDays: maxAge.valueAsNumber, minReturnOrders: minOrders.valueAsNumber,
        searchBasis: search.value, monopolyBasis: monopolyBasis.value.trim(), returnBasis: returnBasis.value.trim(),
      }, level: { requireTargetListingForL2: listing.checked, requireSamplePlanForL3: sample.checked } } });
    };
    async function submit(input) {
      if (busy) return;
      busy = save.disabled = enable.disabled = true;
      try {
        const next = await fetch({ ...input, expectedVersion: config.version });
        draw(next, input.operation === 'enable' ? '正式判定已启用。已有清单可重新评估。'
          : input.operation === 'disable' ? '已停用正式判定。'
          : next.version === config.version ? '口径无变化。' : '新口径已保存，当前用于试算。');
      } catch (error) { status.textContent = error.message; }
      finally { busy = save.disabled = false; enable.disabled = dirty && !config.enabledAt; }
    }
    status.textContent = message;
    container.replaceChildren(el('p', { class: 'hint', text: `${config.version} · ${config.enabledAt ? '正式判定已启用' : '当前仅试算'}。修改口径会生成新版本，重新启用前先使用试算。` }), form, status);
  }
  try { draw(await fetch()); }
  catch (error) { status.textContent = error.message; }
}
