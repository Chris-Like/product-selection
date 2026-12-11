import { productThumbnail, priceTiers, el } from './render.js';
import { confirmRemoval } from './confirm-removal.js';

const names = { tiktok_shop: 'TikTok Shop', amazon: '亚马逊', ozon: 'Ozon', taobao: '淘宝' };
const decisions = { investigate: '继续查证', sample: '准备买样', pause: '暂缓', abandon: '放弃' };
// W2 记决定屏：拍板的三选一口径（继续核对/暂缓/放弃）。investigate 复用既有"继续查证"值，
// 不新增决策枚举、不改后端；sample（准备买样）作为第四种既有值在下拉里保留，不丢历史数据。
const decisionChoices = [
  { value: 'investigate', label: '继续核对', tone: 'keep' },
  { value: 'pause', label: '暂缓', tone: 'pause' },
  { value: 'abandon', label: '放弃', tone: 'drop' },
];
const decisionTone = { keep: '继续核对', pause: '暂缓', drop: '放弃' };
function formatDecisionTime(iso) {
  if (!iso) return '时间待核对';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { hour12: false });
}
/** 三选一判定按钮组：aria-pressed 语义，互斥；由外部回写 into select 值。 */
function decisionChoiceGroup(current, onPick) {
  const group = el('div', { class: 'w2-decision-group', role: 'group', 'aria-label': '方向判定' },
    decisionChoices.map(({ value, label, tone }) => el('button', {
      type: 'button', class: `w2-choice ${tone}`, 'data-value': value,
      'aria-pressed': String(current === value), text: label,
      onclick: () => onPick(value),
    })));
  return group;
}
/** 决定时间线：只读，来自已持久化的 decision_layer.decisions，追加不覆盖。 */
function decisionTimeline(record) {
  const history = record.decision_layer?.decisions || [];
  const box = el('ol', { class: 'w2-timeline' });
  if (!history.length) {
    box.appendChild(el('li', { class: 'w2-tl-empty', text: '还没有决定记录。保存一次判定后这里就会出现第一条；之后改动判定或依据会再追加一条，重复保存不新增。' }));
    return box;
  }
  for (const entry of history) {
    const value = decisions[entry.value] || entry.value || '未标注';
    box.appendChild(el('li', { class: 'w2-tl-item' }, [
      el('div', { class: 'w2-tl-head' }, [
        el('b', { text: value }),
        el('time', { text: formatDecisionTime(entry.recorded_at) }),
      ]),
      entry.reason ? el('p', { class: 'w2-tl-reason', text: entry.reason }) : null,
      entry.next_action ? el('p', { class: 'w2-tl-note', text: `下一步：${entry.next_action}` }) : null,
      entry.stop_condition ? el('p', { class: 'w2-tl-note', text: `放弃条件：${entry.stop_condition}` }) : null,
    ]));
  }
  return box;
}
function candidateReviewStatus(fields) {
  const confirmed = ['spec', 'retail_price', 'supplier_quote'].filter((key) => fields?.[key]?.trim()).length;
  return confirmed === 3 ? '三项已核对' : confirmed ? `待补核对（${confirmed}/3）` : '待核对（0/3）';
}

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

function candidateEditor(candidate, write, linkfoxAvailable) {
  const observation = candidate.observation;
  const groups = [
    ['规格与零售价', { spec: '已核对规格', retail_price: '同规格零售价（含币种）' }],
    ['1688 询价', { supplier_url: '供应商商品链接', supplier_quote: '同规格报价（含币种、数量档）', minimum_order: '起订量', sample_fee: '样品费', shipping: '运费' }],
    ['买样与放弃条件', { sample_result: '样品实测结果', stop_condition: '什么情况下放弃该候选' }],
  ];
  const fields = {};
  let source;
  try {
    const url = new URL(observation?.url);
    if (['https:', 'http:'].includes(url.protocol)) source = el('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer', text: '打开商品原页' });
  } catch { /* 暂无商品原页 */ }
  const site = observation?.site === 'taobao' ? '淘宝' : observation?.site;
  const sourceLabel = observation?.pageKind === 'PG-2' && site === '淘宝' ? '淘宝搜索样本（展示价仅整数部分）' : site || '站点待核对';
  const supplierResults = el('div');
  function showSuppliers(result) {
    if (!result) return;
    supplierResults.replaceChildren(
      el('p', { class: 'hint', text: `${result.tool} · ${result.keyword} · ${new Date(result.queriedAt).toLocaleString('zh-CN')} · 首页面返回 ${result.items.length} 条可核验货源` }),
      ...(result.items.length ? [el('ul', {}, result.items.map((item) => el('li', {}, [
        el('a', { href: item.url, target: '_blank', rel: 'noopener noreferrer', text: item.title }),
        el('p', { class: 'hint', text: [item.supplier || '供应商待核对', item.match,
          item.price == null ? '批发价待核对' : `展示批发价 ${item.price} ${item.currency}`,
          item.minimumOrder == null ? '起批量待核对' : `${item.minimumOrder} ${item.unit || ''}起批`].join(' · ') }),
        priceTiers(item.tiers, item),
      ])))] : [el('p', { text: '本次未返回货源。' })]),
      el('p', { class: 'hint', text: '价格和起批量来自搜索结果。具体 SKU、样品费和运费待核对。' }),
      ...(result.detail ? [el('details', { open: true }, [
        el('summary', { text: `货源详情证据 · ${result.detail.offerId}` }),
        el('a', { href: `https://detail.1688.com/offer/${result.detail.offerId}.html`, text: '打开此货源原页', target: '_blank', rel: 'noopener noreferrer' }),
        el('p', { class: 'hint', text: `${new Date(result.detail.queriedAt).toLocaleString('zh-CN')} · 商品级属性和价格仅供核对，尚未与零售 SKU 匹配。` }),
        priceTiers(result.detail.tiers.map(({ quantity, price }) => ({ quantity: `≥${quantity}`, price })), { currency: 'CNY', unit: '件' }),
        el('ul', {}, [
          ...result.detail.attributes.map(({ name, value }) => el('li', { text: `${name}：${value}` })),

          ...result.detail.skus.map(({ id, onePiece, listedPrice }) => el('li', { text: `SKU ${id} · 1 件价 ${onePiece ?? '待核对'} · SKU 标示价 ${listedPrice ?? '待核对'}（CNY）` })),
        ]),
      ])] : []),
      ...(result.detailError ? [el('p', { class: 'hint', text: result.detailError })] : []),
    );
  }
  showSuppliers(candidate.sourcing);
  const retailStatus = el('p', { class: 'hint', role: 'status' });
  const queryStatus = el('p', { class: 'hint', role: 'status' });
  const guidance = el('details', { hidden: true }, [el('summary', { text: '自动生成的核验建议' })]);
  function showPlan(plan, open = false) {
    if (!plan) return;
    guidance.hidden = false;
    guidance.open = open;
    guidance.replaceChildren(el('summary', { text: '自动生成的核验建议' }),
      el('p', { class: 'hint', text: plan.source === 'codex' ? 'Codex 建议 · 供执行核对' : `本机规则草案 · ${plan.reason}` }),
      el('dl', {}, [['规格与价格如何核对', plan.retail], ['询价草稿', plan.inquiry], ['买样怎么验', plan.sample], ['何时放弃', plan.stop]]
        .flatMap(([label, value]) => [el('dt', { text: label }), el('dd', { text: value })])));
  }
  showPlan(candidate.auditPlan);
  const ref = { batchId: candidate.batchId, snapshotId: candidate.snapshotId };
  let fetchingRetail = false;
  async function auditRetail() {
    if (fetchingRetail) return false;
    fetchingRetail = true;
    retailStatus.textContent = '正在读取商品原页规格与报价…';
    try {
      const { source, detail, priceBasis, pending } = await write('/api/decision-checklists/audit-retail', { ...ref, fetchDetail: true });
      const updates = [];
      const existingSpec = fields.spec.input.value.trim();
      if (detail?.spec && !existingSpec) updates.push([fields.spec.input, detail.spec, '规格']);
      if (detail?.spec && detail.price && (!existingSpec || existingSpec === detail.spec) && !fields.retail_price.input.value.trim()) {
        updates.push([fields.retail_price.input, detail.price, '同规格零售价']);
      }
      for (const [input, value] of updates) {
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.closest('details').open = true;
      }
      if (detail) {
        retailStatus.textContent = updates.length ? `已从原页填入${updates.map(([, , label]) => label).join('、')}，请核对后保存。`
          : '原页规格或价格需手工确认。';
        if (!updates.length) retailStatus.append(' ', editFieldsButton('手工填写规格与零售价', 'spec'));
        return updates.length > 0;
      }
      retailStatus.textContent = `已读取${priceBasis}，仍需核对${pending.join('、')}。`;
      retailStatus.append(' ', editFieldsButton('手工填写规格与零售价', 'spec'));
      return false;
    } catch (error) {
      retailStatus.replaceChildren(error.message, ' ', editFieldsButton('手工填写规格与零售价', 'spec'));
      return false;
    } finally {
      fetchingRetail = false;
    }
  }
  const auto = observation && linkfoxAvailable !== false
    ? el('button', { type: 'button', class: 'ghost', text: 'LinkFox 找货 · 1688', onclick: () => void source1688() }) : null;
  function editFieldsButton(text, key) {
    return el('button', { type: 'button', class: 'ghost', text, onclick: () => {
      const input = fields[key].input;
      const section = input.closest('details');
      if (section) section.open = true;
      input.focus();
    } });
  }
  const manual1688 = () => {
    const params = new URLSearchParams({ webQuery: (observation?.keyword || observation?.title || '').slice(0, 80) });
    return el('div', { class: 'inline-actions' }, [
      el('a', { href: `/?${params}#1688`, target: '_blank', rel: 'noopener noreferrer', text: '用 1688 网页找货' }),
      editFieldsButton('填写已核对报价', 'supplier_quote'),
    ]);
  };
  async function source1688(includeDetail = false) {
    if (!auto || auto.disabled) return false;
    auto.disabled = true;
    queryStatus.textContent = '正在查询 1688 货源…';
    try {
      const result = await write('/api/decision-checklists/sourcing/1688', {
        ...ref, verifiedSpec: fields.spec.input.value, includeDetail,
      });
      showSuppliers(result);
      sourceDetails.open = true;
      queryStatus.textContent = result.items.length ? `找到 ${result.items.length} 条货源。` : '未找到货源。';
      return Boolean(result.items.length);
    } catch (error) {
      queryStatus.replaceChildren('LinkFox 查询未完成。 ', el('a', { href: '/?view=config#connections', target: '_blank', rel: 'noopener', text: '查看连接' }));
      sourceError.textContent = error.message;
      sourceDetails.open = true;
      return false;
    } finally {
      auto.disabled = false;
    }
  }
  const sourceError = el('p', { class: 'hint' });
  const sourceDetails = el('details', {}, [el('summary', { text: '来源与找货详情' }),
    el('p', { class: 'hint', text: [sourceLabel, observation?.keyword, observation?.source, observation?.shop,
      observation?.observedAt && new Date(observation.observedAt).toLocaleString('zh-CN'), observation?.priceType, observation?.spec,
      observation?.minimumOrder == null ? '' : `${observation.minimumOrder} ${observation.unit || ''}起批`].filter(Boolean).join(' · ') }),
    priceTiers(observation?.tiers, observation),
    auto ? el('div', { class: 'inline-actions' }, [auto, el('span', { class: 'footnote', text: '约 9 算力/页' })])
      : el('a', { href: '/?view=config#connections', target: '_blank', rel: 'noopener', text: '配置 LinkFox' }),
    sourceError, supplierResults, guidance,
  ]);
  const card = el('section', { class: 'candidate-card' }, [
    observation ? productThumbnail(observation) : null,
    el('h3', { text: observation?.title || (observation ? '商品标题未获取' : '原观察已不可见') }),

    observation?.price != null ? el('p', { class: 'hint', text: `展示价 ${observation.price} ${observation.currency || ''}`.trim() }) : null,
    el('div', { class: 'inline-actions' }, [source,
      observation && source && site !== '1688' ? el('button', { type: 'button', class: 'ghost', text: '读取规格与售价', onclick: () => void auditRetail() }) : null]),
    observation ? manual1688() : null,
    retailStatus, queryStatus,
    observation ? sourceDetails : null,
    ...groups.map(([label, keys]) => {
      const inputs = Object.entries(keys).map(([key, name]) => {
        fields[key] = field(name, candidate.fields?.[key]);
        return fields[key].label;
      });
      return el('details', {},
        [el('summary', { text: label }), ...inputs]);
    }),
    el('button', { type: 'button', class: 'ghost', text: '移出对照', onclick: () => {
      const parent = card.closest('.checklist-editor');
      card.remove();
      parent?.dispatchEvent(new Event('candidateschange'));
    } }),
  ]);
  return { card, observation, ref, auditRetail, source1688: auto ? source1688 : null, showPlan, value: () => ({ ...ref,
    fields: Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, item.input.value])) }) };
}

function automaticAudit(candidates, prepareTarget, write) {
  const retail = el('input', { type: 'checkbox', disabled: !candidates.some(({ observation }) => observation) });
  const sourcing = el('input', { type: 'checkbox', disabled: retail.disabled });
  const suggest = el('input', { type: 'checkbox', disabled: retail.disabled });
  const target = el('input', { type: 'checkbox' });
  const feedback = el('p', { role: 'status' });
  const adviceStatus = el('p', { role: 'status' });
  const limits = el('p', { class: 'hint' });
  let running = false;
  async function execute(all) {
    if (running) return;
    const visible = candidates.filter(({ card, observation }) => card.isConnected && observation);
    const steps = [
      ...(all || retail.checked ? visible.map(({ auditRetail }) => auditRetail) : []),
      ...(all || sourcing.checked ? visible.filter(({ source1688 }) => source1688).map(({ source1688 }) => () => source1688(true)) : []),
      ...(target.checked ? [prepareTarget()] : []),
      ...((all || suggest.checked) && visible.length ? [async () => {
        adviceStatus.textContent = '正在生成核验、询价与买样建议…';
        try {
          const plans = await write('/api/decision-checklists/audit-plan', { candidates: visible.map(({ ref }) => ref) });
          for (const { snapshotId, plan } of plans) visible.find(({ ref }) => ref.snapshotId === snapshotId)?.showPlan(plan, true);
          adviceStatus.textContent = `已保存 ${plans.length} 份核验建议。`;
          return plans.length === visible.length;
        } catch (error) {
          adviceStatus.textContent = error.message;
          return false;
        }
      }] : []),
    ];
    running = true;
    panel.dispatchEvent(new Event('auditbusy', { bubbles: true }));
    [full, run, retail, sourcing, target, suggest].forEach((node) => { node.disabled = true; });
    let completed = 0;
    try {
      for (const [index, step] of steps.entries()) {
        if (!feedback.isConnected) break;
        feedback.textContent = `正在核对第 ${index + 1} / ${steps.length} 项…`;
        if (await step()) completed++;
      }
      feedback.textContent = steps.length ? `本轮得到 ${completed} / ${steps.length} 项可用证据或建议。各商品的核对状态以已填写字段为准。` : '当前没有选中的可核对项目。';
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      running = false;
      panel.dispatchEvent(new Event('auditidle', { bubbles: true }));
      target.disabled = false;
      update();
    }
  }
  const run = el('button', { type: 'button', class: 'ghost', text: '运行所选项', disabled: true, onclick: () => void execute(false) });
  const full = el('button', { type: 'button', text: '查找核对证据', disabled: retail.disabled, onclick: () => void execute(true) });
  function update() {
    if (running) return;
    const count = candidates.filter(({ card, observation }) => card.isConnected && observation).length;
    retail.disabled = !count;
    sourcing.disabled = !candidates.some(({ card, source1688 }) => card.isConnected && source1688);
    suggest.disabled = full.disabled = !count;
    run.disabled = !(target.checked || (count && (retail.checked || sourcing.checked || suggest.checked)));
    limits.textContent = !sourcing.disabled
      ? `1688 每款最多查一页和一条货源详情，按官方说明合计约 10 算力/款。` : '';
  }
  for (const input of [retail, sourcing, target, suggest]) input.addEventListener('change', update);
  const panel = el('details', { class: 'checklist-task-card' }, [
    el('summary', { text: '批量查找证据' }),
    el('div', { class: 'inline-actions' }, [
      el('label', {}, [retail, ' 核对已采零售观察']),
      el('label', {}, [sourcing, ' 查询 1688 货源']),
      el('label', {}, [suggest, ' 生成询价和买样建议']),
      el('label', {}, [target, ' 查询目标站竞品']),
    ]), limits, el('div', { class: 'inline-actions' }, [full, run]), feedback, adviceStatus]);
  return { panel, update };
}

function decisionPanel(record, commit) {
  const layer = record.decision_layer;
  const snapshot = record.decision_stale ? null : layer?.snapshots.at(-1);
  const policy = record.decision_policy;
  const button = (text, payload) => el('button', { type: 'button', class: 'ghost', text, onclick: () => commit(payload) });
  if (!record.id) return el('p', { class: 'hint', text: '保存核对清单后，可以开始方向评估。' });
  const kind = pick({ listing_display: '目标站商品展示', repeat_complaint: '重复反馈', monthly_search_volume: '授权工具月搜索量',
    ...(policy && { margin_cost: '同 SKU 售价与单件费用', market_share: '头部份额', return_cohort: '履约与退货',
      supply_difference: '供给差异与依据', sample_plan: '买样验证条件' }) }, 'listing_display');
  const source = field('来源链接或导出文件定位');
  const date = el('input', { type: 'date', required: '' });
  const note = field('商品展示或反馈摘要', '', true);
  const tool = field('工具名称');
  const keyword = field('代表关键词');
  const basis = field('搜索口径（例如精确匹配）');
  const month = el('input', { type: 'month', required: '' });
  const count = el('input', { type: 'number', min: '0', step: '1', required: '' });
  const authorized = el('input', { type: 'checkbox' });
  const subjectSku = field('评估 SKU', layer?.subject?.sku);
  const subjectKeyword = field('代表关键词', layer?.subject?.keyword);
  const subjectBasis = field('搜索口径', layer?.subject?.search_basis);
  const windowStart = el('input', { type: 'date' });
  const windowEnd = el('input', { type: 'date' });
  const verified = el('input', { type: 'checkbox' });
  const number = () => el('input', { type: 'number', min: '0', step: 'any' });
  const price = number();
  const numerator = number();
  const denominator = number();
  const currency = field('统一币种（三字母代码）');
  const costInputs = Object.fromEntries((policy?.margin.costs || []).map((key) => [key, number()]));
  const costLabels = { purchase: '采购', freight: '头程', packaging: '包装', commission: '佣金', advertising: '广告',
    return_loss: '退货损耗', other: '其他成本' };
  const marginFields = el('fieldset', { hidden: '' }, [
    currency.label, el('label', {}, ['同 SKU 单件售价', price]),
    ...Object.entries(costInputs).map(([key, input]) => el('label', {}, [`单件费用 · ${costLabels[key] || key}`, input])),
  ]);
  const ratioFields = el('fieldset', { hidden: '' }, [
    el('label', {}, ['分子（头部数或退货数）', numerator]), el('label', {}, ['分母（总量或已履约数）', denominator]),
  ]);
  const metricFields = el('fieldset', { hidden: '' }, [
    el('label', {}, ['统计期起日', windowStart]), el('label', {}, ['统计期止日', windowEnd]),
    el('label', {}, [verified, '确认来源、评估对象和口径匹配；退货材料已过售后观察期']),
    marginFields, ratioFields,
  ]);
  const monthly = el('fieldset', { hidden: '' }, [el('div', { class: 'professional-plan-form' }, [
    tool.label, keyword.label, basis.label, el('label', {}, ['统计月份', month]),
    el('label', {}, ['月搜索次数', count]), el('label', {}, [authorized, '已获授权并保留导出材料']),
  ])]);
  kind.onchange = () => {
    monthly.hidden = kind.value !== 'monthly_search_volume';
    marginFields.hidden = kind.value !== 'margin_cost';
    ratioFields.hidden = !['market_share', 'return_cohort'].includes(kind.value);
    metricFields.hidden = marginFields.hidden && ratioFields.hidden;
    note.label.hidden = !monthly.hidden || !metricFields.hidden;
  };
  const add = el('button', { type: 'button', class: 'ghost', text: '追加证据', onclick: () => commit({
    operation: 'add',
    evidence: { kind: kind.value, sourceRef: source.input.value, observedAt: date.value, note: note.input.value,
      ...(metricFields.hidden ? { tool: tool.input.value, keyword: keyword.input.value, basis: basis.input.value, month: month.value,
        value: count.valueAsNumber, authorized: authorized.checked } : {
        sku: layer?.subject?.sku, keyword: layer?.subject?.keyword, windowStart: windowStart.value,
        windowEnd: windowEnd.value, verified: verified.checked,
        basis: { margin_cost: policy?.margin.priceBasis, market_share: policy?.evidence.monopolyBasis,
          return_cohort: policy?.evidence.returnBasis }[kind.value],
        price: price.valueAsNumber, currency: currency.input.value, numerator: numerator.valueAsNumber, denominator: denominator.valueAsNumber,
        costs: Object.fromEntries(Object.entries(costInputs).map(([key, input]) => [key, input.valueAsNumber])),
      }) },
  }) });
  const signal = { drop: '触发红线，建议暂缓', hold: '关键证据未齐，建议先补证',
    proceed_to_verify: '证据支持继续验证', undecided: '当前证据不足以给出方向信号' };
  const states = { proposed: '待采纳', adopted: '已采纳', skipped: '已跳过', not_started: '未开始',
    in_progress: '进行中', done: '已完成', blocked: '受阻' };
  return el('section', { class: 'checklist-task-card', 'aria-label': '方向评估', 'data-decision-layer': '' }, [
    el('h3', { text: '方向评估' }),
    record.decision_stale ? el('p', { class: 'hint', text: '设置中的口径或启用状态已变化。请重新评估，旧结果仍可在历史中查看。' }) : null,
    snapshot ? el('p', { text: `${snapshot.level} · ${signal[snapshot.signal]} · 红线已核对 ${snapshot.gates.filter(({ verdict }) => verdict !== 'pending').length}/4` }) : null,
    policy && !policy.enabled ? el('p', { class: 'hint',
      text: `${policy.version} 仅用于试算。可在设置中确认启用正式判定。` }) : null,
    snapshot ? el('ul', {}, snapshot.gates.map(({ label, verdict, reason, gap }) =>
      el('li', { text: `${label} · ${({ pass: '通过', fail: '触线', pending: '待核对' })[verdict]} · ${reason} ${gap}` }))) : null,
    snapshot?.preview ? el('p', { class: 'hint', text: `需求试算（示例值待确认） · ${snapshot.preview.keyword} · ${snapshot.preview.month} · ${snapshot.preview.value} 次/月 · ${snapshot.preview.verdict === 'pass' ? '达到' : '低于'}示例阈值 ${snapshot.preview.threshold}` }) : null,
    snapshot?.preview_gates && !policy?.enabled ? el('details', {}, [el('summary', { text: `四条红线试算 · ${snapshot.preview_version}` }),
      el('ul', {}, snapshot.preview_gates.map(({ id, label, verdict, value, threshold, reason }) => {
        const format = (number) => id === 'demand' ? `${number} 次/月` : `${Number((number * 100).toFixed(2))}%`;
        return el('li', { text: verdict === 'pending' ? `${label} · ${reason}`
          : `${label} · ${verdict === 'pass' ? '达到试算要求' : '触发试算红线'} · 指标 ${format(value)}，阈值 ${format(threshold)}` });
      }))]) : null,
    button(snapshot || record.decision_stale ? '重新评估' : '计算方向信号', { operation: 'evaluate' }),
    policy && record.platform && record.market ? el('details', {}, [el('summary', { text: '评估 SKU 和检索范围' }),
      subjectSku.label, subjectKeyword.label, subjectBasis.label,
      el('button', { type: 'button', class: 'ghost', text: '保存评估范围', onclick: () => commit({ operation: 'set_scope',
        subject: { sku: subjectSku.input.value, keyword: subjectKeyword.input.value, searchBasis: subjectBasis.input.value } }) }),
    ]) : null,
    record.platform && record.market ? el('details', {}, [el('summary', { text: '补录目标站证据' }),
      el('div', { class: 'professional-plan-form' }, [el('label', {}, ['证据类型', kind]), source.label,
        el('label', {}, ['观察或导出日期', date]), note.label]), monthly, metricFields, add,
    ]) : el('p', { class: 'hint', text: '保存目标平台和市场后即可录入证据。' }),
    ...(layer?.evidence || []).filter((row) => row.scope_revision === layer.scope_revision && !row.withdrawn_at).map((row) =>
      el('p', {}, [`${row.observed_at} · ${row.note || (row.kind === 'monthly_search_volume' ? `${row.keyword}（${row.month}，${row.value} 次/月）`
        : row.kind === 'margin_cost' ? `${row.sku} 售价 ${row.price} ${row.currency}` : `${row.sku || row.keyword} · ${row.numerator}/${row.denominator}`)} · ${row.source_ref} `,
        button('撤回', { operation: 'withdraw', evidenceId: row.id })])),
    ...(record.decision_tasks || []).map(([gateId, task]) => {
      const options = task.adoption === 'proposed' ? ['adopted', 'skipped']
        : task.adoption === 'adopted' && task.execution !== 'done'
          ? ['in_progress', 'done', 'blocked'].filter((state) => state !== task.execution) : [];
      return el('article', { class: 'checklist-task-card' }, [
        el('p', { text: task.text }),
        el('p', { class: 'hint', text: `${states[task.adoption]} · ${states[task.execution]} · ${({ closed: '缺口已关闭', still_open: '缺口仍在' })[task.effect] || '效果待复核'}` }),
        ...options.map((state) => button(states[state], { operation: 'task', gateId, state })),
      ]);
    }),
    layer?.snapshots.length ? el('details', {}, [el('summary', { text: '评估历史' }), el('ul', {},
      layer.snapshots.slice().reverse().map((entry) => el('li', { text: `第 ${entry.revision} 版 · ${entry.evaluated_at} · ${entry.preview_version || entry.policy_version} · ${entry.policy_version === 'pending-approval-v1' ? '试算' : '正式判定'} · ${entry.level} · ${signal[entry.signal]} · ${entry.evidence_ids.length} 条材料` })))]) : null,
  ]);
}

export async function renderSavedChecklists(container, request, write, assistantSessionId) {
  const status = el('p', { role: 'status', text: '正在读取已保存的核对清单…' });
  const rows = el('tbody');
  const columns = ['图片', '商品名称', '选品关键词', '平台', '商品链接', '规格', '价格 / 报价', '起订量', '商品核对状态', '样品结果', '清单决定', '所属清单', '操作'];
  const table = el('table', { class: 'saved-products-table', 'aria-label': '已保存商品明细' }, [
    el('thead', {}, [el('tr', {}, columns.map((text) => el('th', { scope: 'col', text })))]), rows,
  ]);
  const wrap = el('div', { class: 'checklist-table-wrap', tabindex: '0', 'aria-label': '横向滚动查看商品明细' }, [table]);
  container.replaceChildren(status, wrap);
  const records = await request('/api/decision-checklists').catch((error) => {
    status.textContent = error.message || '暂时无法读取核对清单。';
    return null;
  });
  if (!records || !status.isConnected) return;
  const cell = (text) => el('td', { text: text == null || text === '' ? '—' : text });
  function draw() {
    rows.replaceChildren(...records.flatMap((record) => {
      const params = new URLSearchParams({ checklist: record.id });
      const session = record.assistant_session_id || assistantSessionId;
      if (session) params.set('assistant', session);
      const candidates = record.candidates || [];
      const remove = el('button', { type: 'button', class: 'ghost danger', text: '删除清单', 'aria-label': `删除 ${record.title}`,
        onclick: () => confirmRemoval('删除这份核对清单？', `清单「${record.title}」及其中保存的核对记录会从列表移除。`, remove, async () => {
          await write('/api/decision-checklists/delete', { id: record.id, expectedVersion: record.version });
          records.splice(records.indexOf(record), 1);
          draw();
          status.textContent = '已删除核对清单。';
          return rows.querySelector('a') || container;
        }) });
      return (candidates.length ? candidates : [null]).map((candidate, index) => {
        const observation = candidate?.observation;
        const fields = candidate?.fields;
        const platform = observation?.site;
        const observedPrice = observation?.price == null ? '' : [observation.price, observation.currency].filter(Boolean).join(' ');
        const url = observation?.url;
        return el('tr', {}, [
          observation ? el('td', {}, [productThumbnail(observation)]) : cell(null),
          el('th', { scope: 'row', text: observation?.title || (candidate ? '原观察已不可见' : '暂无候选商品') }),
          cell(observation?.keyword),
          cell(names[platform] || platform),
          /^https:\/\//iu.test(url || '') ? el('td', {}, [el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: '打开原页' })]) : cell(null),
          cell(fields?.spec || observation?.spec),
          cell([fields?.retail_price || observedPrice, fields?.supplier_quote].filter(Boolean).join(' / ')),
          cell(fields?.minimum_order || (observation?.minimumOrder == null ? '' : [observation.minimumOrder, observation.unit].filter(Boolean).join(' '))),
          cell(candidate ? candidateReviewStatus(fields) : null),
          cell(fields?.sample_result),
          cell(decisions[record.decision] || '尚未决定'),
          cell(record.title),
          el('td', {}, [el('div', { class: 'inline-actions' }, [
            el('a', { href: `/?${params}#checklists`, text: '详情 / 编辑' }), index === 0 ? remove : null,
          ])]),
        ]);
      });
    }));
    table.hidden = !records.length;
    const count = records.reduce((sum, item) => sum + (item.candidates?.length || 0), 0);
    status.textContent = records.length ? `已保存 ${count} 件商品，来自 ${records.length} 份核对清单。` : '暂无已保存的核对清单。';
  }
  draw();
}

export async function renderChecklists(container, request, write, seed = {}) {
  const status = el('p', { role: 'status', 'data-checklists-loading': '', text: '正在读取核对清单…' });
  container.replaceChildren(status);
  try {
    const [records, reports, connection] = await Promise.all([
      request('/api/decision-checklists'), request('/api/provider-research').catch(() => []), request('/api/direct-research/connection').catch(() => null),
    ]);
    if (!status.isConnected) return;
    const history = el('div', { class: 'inline-actions checklist-history' });
    const editor = el('div', { class: 'checklist-editor' });
    let stepEvents = new AbortController();
    let dirty = false;
    let busy = false;
    function openRecord(record) {
      if (busy || (dirty && !window.confirm('当前清单有未保存的修改。确定切换吗？'))) return;
      draw(record);
    }
    function showList() {
      history.replaceChildren(el('button', { type: 'button', class: 'ghost', text: '新建方向', onclick: () => openRecord({}) }),
        ...records.map((record) => el('button', { type: 'button', class: 'ghost',
          text: record.title, onclick: () => openRecord(record) })));
    }
    function draw(record, initialStep = 0) {
      stepEvents.abort();
      stepEvents = new AbortController();
      dirty = false;
      const candidates = (record.candidates || []).map((candidate) => candidateEditor(candidate, write, connection?.linkfox));
      const title = field('商品方向', record.title);
      const dismissedStopDrafts = new Set(record.dismissed_stop_drafts || []);
      title.input.maxLength = 160;
      const platform = pick({ '': '待核对', ...names }, record.platform || '');
      const market = field('目标站点代码', record.market);
      market.input.placeholder = '例如 US。未知可留空';
      const reportChoices = { '': '暂不关联报告', ...Object.fromEntries(reports.map((report) =>
        [report.id, `${names[report.platform] || report.platform} · ${report.market} · ${report.query} · ${report.window}`])) };
      if (record.report && !reportChoices[record.report.id]) reportChoices[record.report.id] = `${record.report.platform} · ${record.report.market} · ${record.report.window}`;
      const report = pick(reportChoices, record.report?.id || '');
      const targetStatus = el('p', { role: 'status' });
      function prepareTarget() {
        const selectedPlatform = platform.value;
        const selectedMarket = market.input.value.trim().toUpperCase();
        const query = title.input.value.trim();
        return async function runTarget() {
          if (!['amazon', 'tiktok_shop', 'ozon'].includes(selectedPlatform) || !selectedMarket || !query || query.length > 80) {
            targetStatus.textContent = '查询目标站前，请填写商品方向、目标平台和站点代码。';
            return false;
          }
          targetStatus.textContent = '正在查询目标站竞品…';
          try {
            const result = await write('/api/direct-research/search', {
              platform: selectedPlatform, market: selectedMarket, query, limit: 10,
            });
            if (!result) {
              targetStatus.textContent = '目标站返回空结果，未改变报告关联。';
              return true;
            }
            if (!reports.some((item) => item.id === result.id)) reports.unshift(result);
            const label = `${names[result.platform]} · ${result.market} · ${result.query} · ${result.window}`;
            if (![...report.options].some((item) => item.value === result.id)) report.append(el('option', { value: result.id, text: label }));
            const fill = !report.value && platform.value === selectedPlatform && market.input.value.trim().toUpperCase() === selectedMarket;
            if (fill) {
              report.value = result.id;
              dirty = true;
            }
            targetStatus.textContent = `${result.tool} · ${result.window} · ${result.coverage || '查询报告已保存'}。${fill ? '已选中新报告，保存清单后生效。' : '已有选择已保留，可手动关联新报告。'}`;
            return true;
          } catch (error) {
            targetStatus.replaceChildren(error.message, ' ', el('a', { href: '/?view=config#connections', target: '_blank', rel: 'noopener', text: '查看基础配置' }));
            return false;
          }
        };
      }
      const source = field('补充证据与来源', record.source_note, true);
      source.input.placeholder = '可记录商品原页、供应商报价来源、日期或试样结果';
      // W2：三选一是主判定入口；原下拉保留为第四种既有值（准备买样）与历史兼容，二者双向同步。
      const decision = pick({ '': '尚未决定', ...decisions }, record.decision || '');
      const decisionState = { value: record.decision || '' };
      const setDecision = (value) => {
        decisionState.value = value;
        decision.value = value;
        group.querySelectorAll('.w2-choice').forEach((btn) =>
          btn.setAttribute('aria-pressed', String(btn.dataset.value === value)));
        decisionHint.textContent = value && fields.decision_reason.input.value.trim()
          ? '可以保存这条决定了。保存后就留痕，改动判定或理由会再追加一条、不覆盖旧的；重复保存不新增。'
          : '选一个判定并写下理由，才能保存这条决定。';
        dirty = true;
      };
      const group = decisionChoiceGroup(record.decision || '', setDecision);
      decision.addEventListener('change', () => setDecision(decision.value));
      // W2：决定理由升级为多行文本域（原型屏 6），理由写给自己看。
      const fields = Object.fromEntries(Object.entries({ ...opportunities, ...costs }).map(([key, label]) =>
        [key, field(label, record.fields?.[key], key === 'decision_reason')]));
      fields.decision_reason.input.setAttribute('aria-label', '决定理由');
      fields.decision_reason.input.addEventListener('input', () => {
        decisionHint.textContent = decisionState.value && fields.decision_reason.input.value.trim()
          ? '可以保存这条决定了。保存后就留痕，改动判定或理由会再追加一条、不覆盖旧的；重复保存不新增。'
          : '选一个判定并写下理由，才能保存这条决定。';
      });
      const decisionHint = el('p', { class: 'hint', role: 'status',
        text: '选一个判定并写下理由，才能保存这条决定。' });
      const sceneKeys = ['buyer', 'trigger', 'alternative', 'gap'];
      const sceneStatus = el('p', { class: 'hint', role: 'status' });
      const fillScene = el('button', { type: 'button', text: 'AI 一键补全', onclick: async () => {
        if (sceneKeys.every((key) => fields[key].input.value.trim())) {
          sceneStatus.textContent = '四项都已有内容，已保留。';
          return;
        }
        const direction = title.input.value.trim();
        const candidate = candidates.find(({ card, observation }) => card.isConnected && observation);
        if (!direction && !candidate) {
          sceneStatus.textContent = '请先填写商品方向，或从商品明细加入候选。';
          title.input.focus();
          return;
        }
        fillScene.disabled = true;
        sceneStatus.textContent = '正在生成购买场景…';
        try {
          const result = await write('/api/decision-checklists/audit-plan', {
            title: direction, candidates: candidate ? [candidate.ref] : [],
          });
          if (!sceneStatus.isConnected) return;
          if (title.input.value.trim() !== direction || (candidate && !candidate.card.isConnected)) {
            sceneStatus.textContent = '商品方向或候选已变化，请按当前内容重新生成。';
            return;
          }
          const plan = result[0]?.plan;
          if (!plan) throw new Error('没有得到购买场景建议。');
          let count = 0;
          for (const key of sceneKeys) {
            if (plan[key] && !fields[key].input.value.trim()) {
              fields[key].input.value = plan[key];
              count++;
            }
          }
          if (count) dirty = true;
          sceneStatus.textContent = `${plan.source === 'codex' ? 'Codex 建议' : '本机规则草案'} · 补全 ${count} 项，均为待验证假设。`;
        } catch (error) {
          sceneStatus.textContent = error.message;
        } finally {
          fillScene.disabled = false;
        }
      } });
      const summary = el('p', { class: 'hint', text: record.demand === 'target_market_signal'
        ? `已关联目标站点报告，可用于核对供给${record.report?.sales_signal ? '和有口径的成交线索' : ''}。细分需求仍待验证。`
        : record.report?.scope === 'reference' ? '关联报告仅供规格或找货参考。目标站点需求待验证。' : '目标站点需求待验证。' });
      const save = el('button', { type: 'button', text: '保存核对清单', onclick: async () => {
        // W2：走到记决定这一步时，要求三选一判定 + 理由都具备才保存（判据：三选一+理由才能保存）。
        if (step === 2) {
          if (!decisionState.value) {
            decisionHint.textContent = '请先选一个判定：继续核对 / 暂缓 / 放弃。';
            group.querySelector('.w2-choice')?.focus();
            return;
          }
          if (!fields.decision_reason.input.value.trim()) {
            decisionHint.textContent = '请写下理由，这一步只记录判断依据，不生成利润数字。';
            fields.decision_reason.input.focus();
            return;
          }
        }
        busy = true;
        save.disabled = true;
        try {
          const saved = await write('/api/decision-checklists', {
            id: record.id, expectedVersion: record.version || 0, title: title.input.value,
            assistantSessionId: record.assistant_session_id || (!record.id ? seed.assistantSessionId : undefined), platform: platform.value, batchId: record.batch_id,
            market: market.input.value, sourceNote: source.input.value, decision: decision.value, reportId: report.value,
            fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value.input.value])),
            dismissedStopDrafts: [...dismissedStopDrafts],
            candidates: candidates.filter(({ card }) => card.isConnected).map(({ value }) => value()),
          });
          const index = records.findIndex(({ id }) => id === saved.id);
          if (index < 0) records.unshift(saved);
          else records[index] = saved;
          showList();
          draw(saved, step);
          editor.querySelector('.checklist-actions button:last-child').focus();
          status.replaceChildren('核对清单已保存。 ', el('a', { href: '#saved-checklists', text: '查看已保存的核对清单',
            onclick: (event) => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              document.querySelector('[data-workspace-link="saved-checklists"]')?.click();
            } }));
        } catch (error) { status.textContent = error.message; }
        finally { busy = false; save.disabled = false; }
      } });
      const reportLink = record.report && el('a', {
        href: `/?report=${encodeURIComponent(record.report.id)}#${({ tiktok_shop: 'tiktok_shop', amazon: 'amazon', ozon: 'ozon', '1688': '1688' })[record.report.platform] || 'retail-research'}`,
        target: '_blank', rel: 'noopener', text: '打开已关联报告',
      });
      const evidenceLabel = record.demand === 'target_market_signal'
        ? record.report?.sales_signal ? '目标站点供给及有口径的成交线索' : '目标站点供给线索'
        : record.report?.scope === 'reference' ? '规格与找货参考' : '尚未关联可核对的报告';
      const nextHint = record.demand === 'target_market_signal'
        ? '核对同规格竞品、用户使用场景和替代品，记录会推翻这个方向的证据。'
        : '先在目标站点找可核对的商品或用户需求，再核对同规格货源。';
      let step = initialStep;
      const decisionRequests = new Map();
      const comparison = el('div');
      const falsifications = el('div');
      const stopDrafts = el('div');
      if (record.falsifications) showFalsifications(record.falsifications);
      else {
        const ids = [...new Set([record.batch_id, ...(record.candidates || []).map(({ batchId }) => batchId)].filter(Boolean))];
        if (ids.length) {
          falsifications.append(el('p', { role: 'status', text: '正在读取本轮证伪结论…' }));
          void Promise.all(ids.map((id) => request(`/api/decision-checklists/falsification?batchId=${encodeURIComponent(id)}`)))
            .then((items) => showFalsifications(items.filter(Boolean)))
            .catch(() => falsifications.replaceChildren(el('p', { role: 'status', text: '暂时无法读取证伪结论。' })));
        }
      }
      function showFalsifications(items) {
        const labels = { supported: '已有证据支持证伪', insufficient: '本轮无足够证据核对', no_falsifier: '本轮未设定证伪条件' };
        falsifications.replaceChildren(...items.map(({ batchId, status, falsifier, evidence, stop_draft }) => {
          if (stop_draft && !dismissedStopDrafts.has(batchId) && !fields.stop_condition.input.value.trim()) stopDrafts.append(el('div', { class: 'inline-actions' }, [
            el('p', { class: 'hint', text: `本机生成的停止条件草稿：${stop_draft.text}` }),
            el('button', { type: 'button', class: 'ghost', text: '填入并编辑', onclick: () => {
              const input = fields.stop_condition.input;
              if (!input.value.trim()) { input.value = stop_draft.text; dirty = true; }
              input.focus();
            } }),
            el('button', { type: 'button', class: 'ghost', text: '移除草稿', onclick: (event) => {
              dismissedStopDrafts.add(batchId);
              dirty = true;
              event.currentTarget.parentElement.remove();
              fields.stop_condition.input.focus();
            } }),
          ]));
          return el('section', { class: 'checklist-task-card' }, [
            el('h3', { text: '本轮证伪结论' }), el('p', { text: labels[status] }),
            falsifier && el('p', { text: falsifier.text }),
            evidence.length > 0 && el('details', {}, [
              el('summary', { text: `查看引用的 ${evidence.length} 条观察` }),
              el('ul', {}, evidence.map(({ id, title }) => el('li', {}, [
                el('a', { href: `/?${new URLSearchParams({ batch: batchId, observation: id })}#results`,
                  target: '_blank', rel: 'noopener', text: title || '未获取标题' }),
              ]))),
            ]),
          ]);
        }));
      }
      const audit = automaticAudit(candidates, prepareTarget, write);
      const reportFields = el('details', {}, [el('summary', { text: '管理报告关联与证据备注' }),
        el('div', { class: 'professional-plan-form' }, [el('label', {}, ['关联调研报告', report]), source.label])]);
      const stageNames = ['选方向', '核对证据', '记决定'];
      const headings = stageNames.map((name) => el('h2', { text: name, tabindex: '-1' }));
      const panels = [
        el('section', { class: 'checklist-step' }, [
          headings[0],
          el('div', { class: 'professional-plan-form' }, [title.label]),
          comparison,
          el('details', {}, [el('summary', { text: '补充购买场景（可选）' }),
            el('div', { class: 'inline-actions' }, [fillScene, sceneStatus]),
            el('div', { class: 'professional-plan-form' }, sceneKeys.map((key) => fields[key].label))]),
        ]),
        el('section', { class: 'checklist-step' }, [
          headings[1],
          el('div', { class: 'professional-plan-form checklist-market' }, [el('label', {}, ['目标平台', platform]), market.label]),
          audit.panel, targetStatus, summary, reportLink, reportFields,
          el('a', { href: '/?demandSignal=latest#results', target: '_blank', rel: 'noopener', text: '查看需求侧线索（二手转述）' }),
          ...(candidates.length ? [el('section', { 'aria-label': '候选对照' }, [
            el('h3', { text: '候选商品' }),
            el('div', { class: 'candidate-grid' }, candidates.map(({ card }) => card)),
          ])] : []),
        ]),
        el('section', { class: 'checklist-step w2-decide-step' }, [
          headings[2],
          el('p', { class: 'hint', text: '这一步只是记录，不隐藏任何数据，也不生成综合分或利润数字。理由写给自己看；保存后就留痕，改动判定或理由会再追加一条、不覆盖旧的。' }),
          // 待核对清单：从候选缺口带出（现有候选已支持带入），只列待补项，不删数据、不填 0。
          (() => {
            const pending = candidates.filter(({ value }) => {
              const f = value().fields || {};
              return !f.spec?.trim() || !f.retail_price?.trim() || !f.supplier_quote?.trim();
            });
            const list = el('ul', { class: 'w2-checklist' });
            if (!candidates.length) {
              list.appendChild(el('li', { class: 'w2-checklist-empty', text: '本方向还没有带入候选。可在「核对证据」步骤从商品明细加入候选。' }));
            } else if (!pending.length) {
              list.appendChild(el('li', { class: 'w2-checklist-done', text: `✓ 已带入 ${candidates.length} 个候选，规格/零售价/报价三项均已核对。` }));
            } else {
              for (const item of pending) {
                const f = item.value().fields || {};
                const gaps = [!f.spec?.trim() && '规格', !f.retail_price?.trim() && '零售价', !f.supplier_quote?.trim() && '报价'].filter(Boolean);
                list.appendChild(el('li', { text: `${item.value().title || '未取得标题'} · 待核对：${gaps.join(' / ')}` }));
              }
            }
            return el('section', { class: 'w2-card' }, [
              el('h3', { text: '待核对清单' }),
              el('p', { class: 'hint', text: '从上一屏的缺口带出。核对进度跟随这条决定一起保存。' }),
              list,
            ]);
          })(),
          el('section', { class: 'w2-card' }, [
            el('h3', { text: '基于以上证据，这一步怎么定？' }),
            decisionHint,
            group,
            el('label', { class: 'w2-reason-label' }, ['决定理由', fields.decision_reason.input]),
            el('div', { class: 'w2-subtle' }, [
              el('span', { class: 'hint', text: '“准备买样”等其它既有判定仍可在下方选择：' }),
              decision,
            ]),
          ]),
          decisionPanel(record, async (payload) => {
            if (busy) return;
            if (dirty) {
              status.textContent = '请先保存核对清单中的修改，再更新方向评估。';
              return;
            }
            busy = save.disabled = true;
            try {
              const key = JSON.stringify(payload);
              const requestId = decisionRequests.get(key) || crypto.randomUUID();
              decisionRequests.set(key, requestId);
              const saved = await write('/api/decision-checklists/decision-layer', { ...payload, requestId, id: record.id, expectedVersion: record.version });
              const index = records.findIndex(({ id }) => id === saved.id);
              if (index >= 0) records[index] = saved;
              draw(saved, step);
              status.textContent = payload.operation === 'evaluate' && saved.version === record.version
                ? '重新评估完成，证据与判定口径均无变化，已保留当前版本。'
                : '方向评估已更新。';
            } catch (error) { status.textContent = error.message; }
            finally { busy = save.disabled = false; }
          }),
          el('p', { class: 'hint', text: `现有依据：${evidenceLabel}` }),
          falsifications,
          el('div', { class: 'professional-plan-form' }, [
            fields.next_action.label, fields.stop_condition.label,
          ]),
          stopDrafts,
          !record.fields?.next_action ? el('button', { type: 'button', class: 'ghost', text: '填入下一步核对建议', onclick: () => {
            if (!fields.next_action.input.value.trim()) fields.next_action.input.value = nextHint;
            dirty = true;
            fields.next_action.input.focus();
          } }) : null,
          el('details', {}, [el('summary', { text: '补充试单记录（可选，不测算利润）' }),
            el('div', { class: 'professional-plan-form' }, Object.keys(costs).filter((key) => key !== 'decision_reason').map((key) => fields[key].label))]),
          el('section', { class: 'w2-card' }, [
            el('h3', { text: '本方向的决定记录' }),
            el('p', { class: 'hint', text: '只读时间线，记录你保存的判定：第一次保存就留一条，之后改动判定或依据时追加一条、不覆盖旧的，重复保存不新增。' }),
            decisionTimeline(record),
          ]),
          el('section', { class: 'w2-honesty' }, [
            el('b', { text: '一个诚实提醒' }),
            el('p', { class: 'hint', text: '没有可核对的供应商报价和到手成本时，这一步不出现利润数字。先补上报价与费用，测算留给后面。' }),
          ]),
        ]),
      ];
      const nav = stageNames.map((name, index) => el('button', { type: 'button', class: 'ghost', text: `${index + 1}. ${name}`, onclick: () => showStep(index) }));
      const back = el('button', { type: 'button', class: 'ghost', text: '上一步', onclick: () => showStep(step - 1) });
      const next = el('button', { type: 'button', text: '下一步', onclick: () => showStep(step + 1) });
      function showStep(index, focus = true) {
        step = index;
        panels.forEach((panel, n) => { panel.hidden = n !== index; });
        nav.forEach((button, n) => {
          if (n === index) button.setAttribute('aria-current', 'step');
          else button.removeAttribute('aria-current');
        });
        back.hidden = index === 0;
        next.hidden = index === panels.length - 1;
        if (!next.hidden) next.textContent = `下一步：${stageNames[index + 1]}`;
        if (focus) headings[index].focus();
      }
      function renderComparison() {
        const rows = candidates.filter(({ card }) => card.isConnected);
        comparison.replaceChildren(...(rows.length ? [el('div', { class: 'checklist-table-wrap' }, [
          el('table', { 'aria-label': '候选商品对照' }, [
            el('thead', {}, [el('tr', {}, ['候选商品', '商品核对状态', '采集展示价', '已核对规格', '同规格零售价', '已核对货源报价']
              .map((label) => el('th', { scope: 'col', text: label })))]),
            el('tbody', {}, rows.map(({ observation, value, card }) => {
              const current = value().fields;
              const price = observation?.price;
              const searchCard = ['taobao', '淘宝'].includes(observation?.site) && observation.pageKind === 'PG-2';
              return el('tr', {}, [
                el('th', { scope: 'row' }, [el('button', { type: 'button', class: 'product-link', text: observation?.title || '候选商品', onclick: () => {
                  showStep(1);
                  const detail = card.querySelector('details');
                  detail.open = true;
                  detail.querySelector('input').focus();
                } })]),
                el('td', { text: candidateReviewStatus(current) }),
                el('td', { text: price == null ? '未获取' : `${price}${searchCard ? '（整数部分）' : ''}` }),
                el('td', { text: current.spec || '待核对' }),
                el('td', { text: current.retail_price || '待核对' }),
                el('td', { text: current.supplier_quote || '待核对' }),
              ]);
            })),
          ]),
        ])] : [el('p', { class: 'hint', text: '还没有候选商品。也可以先保存方向，或从商品明细勾选候选加入对照。' })]));
      }
      editor.oninput = (event) => {
        if (event.target.closest('[data-decision-layer]')) return;
        dirty = true;
        if (event.target.closest('.candidate-card')) renderComparison();
      };
      editor.addEventListener('candidateschange', () => { dirty = true; renderComparison(); audit.update(); }, { signal: stepEvents.signal });
      editor.addEventListener('auditbusy', () => { busy = save.disabled = true; }, { signal: stepEvents.signal });
      editor.addEventListener('auditidle', () => { busy = save.disabled = false; }, { signal: stepEvents.signal });
      editor.replaceChildren(el('nav', { class: 'checklist-steps', 'aria-label': '核对清单步骤' }, nav), ...panels,
        el('div', { class: 'inline-actions checklist-actions' }, [back, next, save]));
      showStep(step, false);
      renderComparison();
      audit.update();
      // W2：已有判定+理由时给出可保存提示，不覆盖用户即将输入的动作。
      if (decisionState.value && fields.decision_reason.input.value.trim()) {
        decisionHint.textContent = '可以保存这条决定了。保存后就留痕，改动判定或理由会再追加一条、不覆盖旧的；重复保存不新增。';
      }
    }
    showList();
    status.textContent = '';
    container.replaceChildren(history, editor, status);
    const selected = seed.id ? records.find(({ id }) => id === seed.id) : null;
    draw(selected || (seed.title ? seed : records[0]) || {}, seed.candidates?.length ? 1 : 0);
    if (seed.id && !selected) status.textContent = '找不到链接所指的核对清单。';
  } catch (error) {
    status.removeAttribute('data-checklists-loading');
    status.textContent = error.message;
  }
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
