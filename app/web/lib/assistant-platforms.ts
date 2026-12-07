import { el } from './render.js';

export const platforms = {
  taobao: { name: '淘宝', role: '国内零售', markets: ['CN'] },
  '1688': { name: '1688', role: '批发货源', markets: ['CN'] },
  pinduoduo: { name: '拼多多', role: '国内网页采集', markets: ['CN'] },
  douyin: { name: '抖音', role: '国内网页采集', markets: ['CN'] },
  xiaohongshu: { name: '小红书', role: '国内网页采集', markets: ['CN'] },
  amazon: { name: 'Amazon', role: '目标站竞品', markets: ['US', 'GB', 'DE', 'JP'] },
  tiktok_shop: { name: 'TikTok Shop', role: '目标站成交线索', markets: ['US', 'GB', 'DE', 'FR', 'IT', 'ES', 'JP', 'TH', 'ID', 'MY', 'SG', 'PH', 'VN', 'MX', 'BR'] },
  ozon: { name: 'Ozon', role: '俄罗斯站竞品', markets: ['RU'] },
};
const regions = { US: '美国', GB: '英国', DE: '德国', JP: '日本', RU: '俄罗斯', CN: '中国',
  FR: '法国', IT: '意大利', ES: '西班牙', TH: '泰国', ID: '印度尼西亚', MY: '马来西亚', SG: '新加坡', PH: '菲律宾', VN: '越南', MX: '墨西哥', BR: '巴西' };

export function platformPicker(initial, change, request) {
  const controls = Object.entries(platforms).map(([platform, { name, role, markets }]) => {
    const previous = initial.find((row) => row.platform === platform);
    const check = el('input', { type: 'checkbox' });
    check.checked = Boolean(previous);
    const market = el('select', { 'aria-label': `${name} 站点` }, markets.map((code) =>
      el('option', { value: code, text: `${regions[code]}（${code}）` })));
    market.value = markets.includes(previous?.market) ? previous.market : markets[0];
    market.hidden = markets.length === 1 || !check.checked;
    check.addEventListener('change', () => {
      market.hidden = markets.length === 1 || !check.checked;
      change(value());
    });
    market.addEventListener('change', () => change(value()));
    const readiness = el('span', { class: 'hint' });
    const row = el('div', { class: 'assistant-platform-choice' }, [
      el('label', {}, [check, el('strong', { text: name }), el('span', { class: 'hint', text: role })]), readiness, market,
    ]);
    return { platform, check, market, row, readiness };
  });
  if (request) {
    void request('/api/direct-research/connection').then((connection) => {
      for (const { platform, readiness } of controls) {
        if (['taobao', 'pinduoduo', 'douyin', 'xiaohongshu'].includes(platform)) continue;
        readiness.textContent = platform === 'tiktok_shop'
          ? connection.fastmoss ? '已配置接口，权限以查询结果为准' : '将检查本机 FastMoss 授权'
          : connection.linkfox ? '已配置接口，权限以查询结果为准' : platform === '1688' ? '可用网页授权或 LinkFox' : '待连接 LinkFox';
      }
    }).catch(() => {});
    void request('/api/state').then((state) => {
      for (const { platform, readiness } of controls) {
        if (!['taobao', 'pinduoduo', 'douyin', 'xiaohongshu'].includes(platform)) continue;
        readiness.textContent = state.authStates?.[platform]?.status === 'valid' ? '已记录网页登录态' : '先在基础配置登录';
      }
    }).catch(() => {});
  }
  const value = () => controls.filter(({ check }) => check.checked).map(({ platform, market }) => ({ platform, market: market.value }));
  const disable = (disabled) => controls.forEach(({ check, market }) => { check.disabled = market.disabled = disabled; });
  return {
    value, disable, focus: () => controls[0].check.focus(),
    element: el('fieldset', { class: 'assistant-platform-picker' }, [
      el('legend', { text: '要查询的平台（至少选一个，可多选）' }),
      el('p', { class: 'hint', text: '本轮只查询勾选的平台。' }),
      el('div', { class: 'assistant-platform-grid' }, controls.map(({ row }) => row)),
    ]),
  };
}

function productLink(item) {
  try {
    const href = new URL(item.url || item.source_url);
    if (href.protocol === 'https:' && !href.username && !href.password) return el('a', {
      href: href.href, target: '_blank', rel: 'noopener noreferrer', text: item.title_zh || item.title,
    });
  } catch { /* 仍能查看记录本身 */ }
  return el('strong', { text: item.title_zh || item.title });
}

export function platformCards(container, selection, request, endpoint, configUrl) {
  const cards = selection.filter(({ platform }) => platform !== 'taobao').map(({ platform, market }) => {
    const { name, role } = platforms[platform];
    const term = el('input', { 'aria-label': `${name} 搜索词`, maxlength: platform === '1688' ? 50 : 80 });
    term.placeholder = platform === 'ozon' ? '填写俄语商品词' : platform === '1688' ? '填写中文商品词' : '填写目标站商品词';
    const status = el('p', { class: 'hint', role: 'status', text: '待查询' });
    const output = el('div');
    const details = el('details', {}, [el('summary', { text: '编辑此平台搜索词' }), term]);
    let edited = false;
    let running = false;
    let answered = false;
    term.addEventListener('input', () => { edited = true; });
    const button = el('button', { type: 'button', class: 'ghost', text: '查询', 'aria-label': `查询 ${name}`, onclick: () => void run() });
    function paint(result) {
      if (!result) return;
      const pending = result.state === 'running';
      if (!pending) answered = true;
      button.disabled = pending;
      if (result.query && !edited) term.value = result.query;
      button.textContent = pending ? '正在查询' : '重新查询';
      status.replaceChildren(result.state === 'done' ? `已返回 ${result.data.items.length} 条`
        : result.state === 'empty' ? '查询完成，平台未返回结果'
          : pending ? '正在查询…' : result.message || '查询未完成');
      if (result.state === 'failed') status.append(' ', el('a', { href: configUrl(platform), target: '_blank', rel: 'noopener', text: '查看授权' }));
      const data = result.data?.items?.length ? result.data : result.previous;
      if (!data?.items?.length) {
        if (!pending) output.replaceChildren();
        return;
      }
      const view = data.provider === 'retail_web' ? platform : platform === '1688' ? 'linkfox-research' : platform;
      output.replaceChildren(
        el('p', { class: 'hint', text: [result.previous ? '上次查询结果' : '', data.tool, data.query || data.keyword, data.window || '首页面', data.coverage].filter(Boolean).join(' · ') }),
        el('ol', {}, data.items.map((item) => el('li', {}, [
          item.thumbnail ? el('img', { class: 'product-thumbnail', src: item.thumbnail, alt: '', loading: 'lazy', width: 52, height: 52 }) : null, productLink(item),
          el('p', { class: 'hint', text: [item.supplier, item.price == null ? '' : `${item.price} ${item.currency || ''}（${item.price_type || '展示批发价'}）`,
            item.minimumOrder == null ? '' : `${item.minimumOrder} ${item.unit || ''}起批`, item.tiers,
            item.sales_basis && item.units_sold != null ? `${item.sales_basis}：${item.units_sold}` : '', item.spec].filter(Boolean).join(' · ') }),
        ]))),
        ...(data.id ? [el('a', { href: `/?report=${encodeURIComponent(data.id)}#${view}`, text: '在工作台查看报告' })] : []),
      );
    }
    async function run() {
      if (running || button.disabled) return;
      const query = term.value.trim();
      if (!query) { details.open = true; term.focus(); status.textContent = '请填写搜索词。'; return; }
      running = true;
      paint({ state: 'running', query });
      try {
        paint(await request(endpoint, { action: 'platform-query', platform, query }));
      } catch (error) {
        status.textContent = error.message;
        button.textContent = '重新查询';
      } finally {
        running = false;
        button.disabled = false;
      }
    }
    const element = el('article', { class: 'assistant-platform-result' }, [
      el('h3', { text: `${name} · ${regions[market] || market}` }),
      el('p', { class: 'hint', text: role }), details, button, status, output,
    ]);
    return { platform, element, paint, runFirst: () => answered ? undefined : run(), seed: (query, force) => {
      if (!edited && !running && !answered && (force || !term.value)) term.value = query.slice(0, term.maxLength);
    } };
  });
  container.replaceChildren(...(cards.length ? [
    el('h2', { text: '其他平台结果' }),
    el('p', { class: 'hint', text: '每个平台用一个可编辑搜索词查询一页。1688 可能消耗 LinkFox 算力。' }),
    el('div', { class: 'assistant-platform-grid' }, cards.map(({ element }) => element)),
  ] : []));
  container.hidden = !cards.length;
  return {
    seed: (query, force = false) => cards.forEach((card) => card.seed(query, force)),
    paint: (results) => cards.forEach((card) => card.paint(results[card.platform])),
    start: () => Promise.allSettled(cards.map((card) => card.runFirst())),
  };
}
