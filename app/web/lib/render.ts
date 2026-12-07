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
  const list = (title, items) => el('section', {}, [
    el('h4', { text: title }), el('ul', {}, items.map((text) => el('li', { text }))),
  ]);
  return el('details', {}, [
    el('summary', { text: '查看样本供给结构' }),
    list('店铺分布（最多展示 10 家）', [...shops.top.map(({ shop, count, share }) => `${shop} · ${count} 条（${Math.round(share * 100)}%）`),
      `缺少店铺归属 · ${shops.unattributed} 条`]),
    list('标题词频（同一条观察内重复词计一次）', tokens.length
      ? tokens.map(({ token, count }) => `${token} · ${count} 条`) : ['无可统计词条']),
    list('展示价分布（示例分箱）', prices.map(({ band, count }) => `${band} · ${count} 条`)),
    list('销量档（页面展示值，非真实成交，示例分档）', sales.map(({ band, count }) => `${band === 'unparsed' ? '未获取或无法解析' : band} · ${count} 条`)),
    list('字段可用情况', fields.map(({ field, count, total }) => `${names[field] || field} · ${count}/${total} 条`)),
  ]);
}
