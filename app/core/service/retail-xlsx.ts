import { readSheet } from 'read-excel-file/node';

export const retailColumns = ['标题', '链接', '商品或内容 ID', '价格', '规格', '数据来源', '观察日期', '备注'];

export async function previewRetailWorkbook(encoded) {
  if (typeof encoded !== 'string' || encoded.length > 350_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error('请选择 250 KB 以内的 .xlsx 文件');
  }
  const file = Buffer.from(encoded, 'base64');
  if (file.length > 250_000) throw new Error('请选择 250 KB 以内的 .xlsx 文件');
  let rows;
  try { rows = await readSheet(file, { trim: false }); }
  catch { throw new Error('无法读取工作簿，请使用下载的 .xlsx 模板'); }
  const [header, ...body] = rows;
  if (!header || !retailColumns.every((column, i) => header[i] === column)) {
    throw new Error('表头与模板不一致，请使用模板中的列顺序');
  }
  const items = [];
  const errors = [];
  let records = 0;
  for (const [index, row] of body.entries()) {
    if (row.every((cell) => cell == null || String(cell).trim() === '')) continue;
    if (++records > 50) throw new Error('每次最多上传 50 行候选');
    const [title, url, id, price, spec, source, date, note] = retailColumns.map((_, i) => String(row[i] ?? '').trim());
    const observedAt = row[6] instanceof Date ? row[6].toISOString().slice(0, 10) : date;
    let link;
    try { link = new URL(url); } catch { link = null; }
    const validUrl = link?.protocol === 'https:' && !link.username && !link.password;
    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(observedAt) && !Number.isNaN(Date.parse(observedAt)) &&
      new Date(observedAt).toISOString().slice(0, 10) === observedAt;
    const problems = [];
    if (!title) problems.push('标题必填');
    if (!id && !url) problems.push('链接和商品或内容 ID 至少填一项');
    if (url && !validUrl) problems.push('链接请填写 HTTPS 商品或内容原页');
    if (price && (!/^\d+(?:\.\d+)?$/.test(price) || !Number.isFinite(Number(price)))) problems.push('价格请填非负数字');
    if (observedAt && !validDate) problems.push('观察日期请填有效日期（YYYY-MM-DD）');
    if (problems.length) errors.push({ row: index + 2, problems });
    else items.push({ title, url, id, price: price ? Number(price) : null, currency: 'CNY',
      price_type: '导入展示价', spec, source, observed_at: observedAt, note });
  }
  return { items, errors };
}
