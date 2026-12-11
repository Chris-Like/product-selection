/** 唯一安全渲染入口：动态文本一律 textContent，禁直接写入 HTML 字符串。 */

/** @param {string} tag @param {Object} props @param {Array<Node|string>} children */
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'text') node.textContent = String(value);
    else if (key === 'class') node.className = String(value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child == null || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

/** 单元格统一走这里；属性用 setAttribute，不拼 HTML。 */
export function renderCell(tag, text, attrs = {}) {
  return el(tag, { ...attrs, text: text == null || text === '' ? '未获取' : String(text) });
}

export function productThumbnail(item) {
  const original = typeof item.image_url === 'string' && /^https:\/\//iu.test(item.image_url) ? item.image_url : null;
  const src = item.thumbnail || original;
  const unavailable = (text) => el('span', { class: 'footnote', text });
  if (!src) return unavailable('未取得商品图');
  const image = el('img', { class: 'product-thumbnail', src, alt: '', loading: 'lazy', width: 52, height: 52,
    referrerpolicy: 'no-referrer', onerror: () => {
      if (original && image.getAttribute('src') !== original) image.src = original;
      else image.replaceWith(unavailable('图片暂无法加载'));
    } });
  return image;
}

export function priceTiers(value, { currency, unit } = {}) {
  if (!value) return null;
  let rows = value;
  if (typeof value === 'string') {
    try { rows = JSON.parse(value.replaceAll('\\~', '~')); }
    catch { return el('p', { class: 'hint', text: value }); }
  }
  if (!Array.isArray(rows)) return typeof value === 'string' ? el('p', { class: 'hint', text: value }) : null;
  const tiers = rows.flatMap((row) => {
    const { quantity, value: amount, price } = row || {};
    const cost = amount ?? price;
    const count = String(quantity ?? '').trim().replace(/\s*[~～]\s*/gu, '–');
    return count && cost != null && String(cost).trim() ? [{ count, cost: String(cost) }] : [];
  });
  if (!tiers.length) return null;
  return el('table', { class: 'price-tier-table', 'aria-label': '阶梯价' }, [
    el('thead', {}, [el('tr', {}, [
      el('th', { scope: 'col', text: unit ? `采购数量（${unit}）` : '采购数量' }),
      el('th', { scope: 'col', text: currency ? `单价（${currency}）` : '单价' }),
    ])]),
    el('tbody', {}, tiers.map(({ count, cost }) => el('tr', {}, [
      el('td', { text: count }), el('td', { text: cost }),
    ]))),
  ]);
}

export function clearNode(node) {
  while (node && node.firstChild) node.removeChild(node.firstChild);
}

/** 小字四要素：分母 / 时间范围 / 截止日 / 样本量 / 口径类型，重要信息不只放 tooltip。 */
export function footnote(parts = []) {
  return el('span', { class: 'footnote', text: parts.filter(Boolean).join(' · ') });
}

export function renderSupplyFacts(facts) {
  const { shop_concentration: shops, title_token_frequency: tokens, price_bands: prices,
    sales_band_distribution: sales, field_availability: fields } = facts;
  if (!shops || !facts.raw_observation_count) return null;
  const names = { title: '标题', shop: '店铺', price: '价格', price_type: '价格类型',
    sales_display_band: '展示销量', review_count: '评价数', spec: '规格' };
  const chart = (title, items, maximum = Math.max(1, ...items.map(({ count }) => count))) => el('section', { class: 'supply-chart' }, [
    el('h4', { text: title }),
    items.length ? el('ul', { class: 'supply-chart-bars', role: 'list' }, items.map(({ label, count, value, missing }) =>
      el('li', { class: 'supply-chart-row' }, [
        el('span', { class: 'supply-chart-label', text: label }),
        el('span', { class: 'supply-chart-track', 'aria-hidden': 'true' }, [
          el('span', { class: missing ? 'supply-chart-fill is-missing' : 'supply-chart-fill',
            style: `width:${Math.max(0, Math.min(100, 100 * count / maximum))}%` }),
        ]),
        el('span', { class: 'supply-chart-value', text: value || `${count} 条` }),
      ]))) : el('p', { class: 'hint', text: '本轮无可统计项。' }),
  ]);
  return el('details', { class: 'supply-facts' }, [
    el('summary', { text: '查看样本供给结构' }),
    el('p', { class: 'hint', text: `本轮共 ${facts.raw_observation_count} 条便利样本。柱长按各组最大条数计算，字段可用情况按本轮样本总数计算。` }),
    el('div', { class: 'supply-chart-grid' }, [
      chart('店铺分布（最多展示 10 家）', [
        ...shops.top.map(({ shop, count, share }) => ({ label: shop, count, value: `${count} 条（${Math.round(share * 100)}%）` })),
        { label: '缺少店铺归属', count: shops.unattributed, missing: true },
      ]),
      chart('标题词频（同一条观察内重复词计一次）', tokens.map(({ token, count }) => ({ label: token, count }))),
      chart('展示价分布（元，示例分箱）', prices.map(({ band, count }) => ({ label: band, count }))),
      chart('销量档（页面展示值，非真实成交，示例分档）', sales.map(({ band, count }) => ({
        label: band === 'unparsed' ? '未获取或无法解析' : band, count, missing: band === 'unparsed',
      }))),
      chart('字段可用情况', fields.map(({ field, count, total }) => ({
        label: names[field] || field, count, value: `${count}/${total} 条`,
      })), facts.raw_observation_count),
    ]),
  ]);
}
