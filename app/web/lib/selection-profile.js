import { el } from './render.js';

function checkbox(text, checked = true) {
  const input = el('input', { type: 'checkbox' });
  input.checked = checked;
  return { input, label: el('label', {}, [input, ` ${text}`]) };
}

const kindField = (kind = 'prioritize') => {
  const select = el('select', { 'aria-label': '偏好类型' }, [
    el('option', { value: 'prioritize', text: '优先研究' }),
    el('option', { value: 'exclude', text: '直接排除' }),
  ]);
  select.value = kind;
  return select;
};

function survey(profile, save, { allowRevisit = false } = {}) {
  if (profile.surveyed && !allowRevisit) return null;
  const choices = [];
  const groups = [
    ['愿意怎么试卖', [['video', '拍短视频展示效果'], ['samples', '少量打样、验证规格'],
      ['small_stock', '先小批量试卖'], ['bundle', '做配件组合或套装']]],
    ['想避开哪些麻烦', [['no_electric', '避开带电产品'], ['easy_shipping', '优先轻小、耐运输'],
      ['simple_returns', '优先规格清晰、售后简单'], ['avoid_price_war', '避开低价同款竞争']]],
    ['想往哪里找机会', [['replacement', '维修替换件或补充耗材'], ['underserved', '特定人群的刚需，通用款不好用'],
      ['underserved_by_brands', '大品牌覆盖较少的细分规格']]],
  ].map(([title, options]) => el('fieldset', { class: 'profile-survey-group' }, [
    el('legend', { text: title }),
    ...options.map(([id, text]) => {
      const option = checkbox(text, false);
      choices.push({ id, input: option.input });
      return option.label;
    }),
  ]));
  const submit = el('button', { type: 'button', text: '保存选择', onclick: () =>
    save({ action: 'survey', answers: choices.filter(({ input }) => input.checked).map(({ id }) => id) }) });
  submit.disabled = true;
  for (const { input } of choices) {
    input.addEventListener('change', () => { submit.disabled = !choices.some((choice) => choice.input.checked); });
  }
  return el('details', { class: 'profile-survey', open: !profile.surveyed }, [
    el('summary', { text: profile.surveyed ? '补充选品调研' : '第一次选品，选几个你想尝试的方向' }),
    el('p', { class: 'hint', text: '选你现在有把握的，其他可以留空。勾选项会成为待确认偏好。' }),
    ...groups,
    el('div', { class: 'inline-actions' }, [
      submit, !profile.surveyed ? el('button', { type: 'button', class: 'ghost', text: '还不确定，先跳过',
        onclick: () => save({ action: 'survey', answer: 'unknown' }) }) : null,
    ]),
  ]);
}

export async function renderSelectionProfile(container, request, update) {
  const status = el('p', { role: 'status' });
  container.replaceChildren(status);
  try {
    let profile = await request();
    if (!status.isConnected) return;
    let busy = false;
    async function save(command) {
      if (busy) return;
      busy = true;
      status.textContent = '正在保存选品设置…';
      const controls = [...container.querySelectorAll('input, select, textarea, button')].filter((control) => !control.disabled);
      for (const control of controls) control.disabled = true;
      try {
        profile = await update({ ...command, expectedVersion: profile.version });
        draw();
        status.textContent = '选品设置已更新。';
      } catch (error) { status.textContent = error.message; }
      finally {
        for (const control of controls) control.disabled = false;
        busy = false;
      }
    }
    function draw() {
      const rows = el('div', { class: 'list' });
      for (const preference of profile.preferences) {
        const text = el('input', { value: preference.text, maxlength: 200, 'aria-label': '偏好内容' });
        const kind = kindField(preference.kind);
        const pending = preference.status === 'pending';
        const enabled = checkbox('纳入选品', pending || preference.enabled);
        const updateRow = () => save({ action: 'edit', id: preference.id, text: text.value, kind: kind.value, enabled: enabled.input.checked });
        if (!pending) enabled.input.addEventListener('change', updateRow);
        rows.append(el('div', { class: 'row' }, [
          text, kind, enabled.label,
          el('span', { class: 'footnote', text: `${pending ? '待确认 · ' : ''}${preference.evidence || ''}` }),
          el('button', { type: 'button', text: pending ? '确认偏好' : '保存修改', onclick: updateRow }),
          el('button', { type: 'button', class: 'ghost', text: '删除', onclick: () => save({ action: 'remove', id: preference.id }) }),
        ]));
      }
      const add = el('input', { maxlength: 200, 'aria-label': '新增偏好', placeholder: '例如：排除带电产品' });
      const kind = kindField();
      const instruction = el('textarea', { rows: 5, maxlength: 2000, 'aria-label': '智能选品指令' });
      instruction.value = profile.instruction.text;
      const include = checkbox('智能选品时纳入指令', profile.instruction.enabled);
      container.replaceChildren(
        survey(profile, save, { allowRevisit: true }),
        el('h2', { text: '我的选品偏好' }), rows,
        el('div', { class: 'inline-actions' }, [add, kind, el('button', { text: '新增偏好', onclick: () =>
          save({ action: 'add', text: add.value, kind: kind.value }) })]),
        el('h2', { text: '智能选品指令' }),
        el('p', { class: 'hint', text: '描述你想找的机会、希望避开的竞争，以及助手需要核对的证据。' }),
        instruction, el('div', { class: 'inline-actions' }, [include.label,
          el('button', { text: '使用示例', class: 'ghost', onclick: () => {
            instruction.value = '优先研究特定人群在维修、耗材补充、尺寸适配或工作场景中必须解决的问题。找大品牌覆盖少、通用款不好用的细分规格。说明谁会买、什么情况下必须买、现有替代品哪里不够好，以及看到什么证据就放弃。证据不足时标为待验证。';
          } }),
          el('button', { text: '保存指令', onclick: () => save({ action: 'instruction', text: instruction.value, enabled: include.input.checked }) }),
        ]), status,
      );
    }
    draw();
  } catch (error) { status.textContent = error.message; }
}

export function selectionOverrides(container, request, update) {
  let readOverrides = () => ({});
  const status = el('p', { role: 'status' });
  const body = el('div');
  container.append(body, status);
  async function load() {
    try {
      const profile = await request('/api/selection-profile');
      const preferences = profile.preferences.filter((p) => p.status === 'confirmed' && p.enabled);
      const options = preferences.map((p) => ({ ...checkbox(`${p.kind === 'exclude' ? '排除' : '优先'} · ${p.text}`), id: p.id }));
      const instruction = checkbox('纳入智能选品指令', profile.instruction.enabled);
      const box = el('textarea', { rows: 3, maxlength: 2000, 'aria-label': '本轮智能选品指令' });
      box.value = profile.instruction.text;
      box.hidden = !instruction.input.checked;
      instruction.input.addEventListener('change', () => { box.hidden = !instruction.input.checked; });
      readOverrides = () => ({ expectedVersion: profile.version, skipIds: options.filter(({ input }) => !input.checked).map(({ id }) => id),
        instructionEnabled: instruction.input.checked,
        ...(box.value !== profile.instruction.text || !profile.instruction.enabled ? { instructionText: box.value } : {}) });
      const questions = survey(profile, async (command) => {
        try { await update('/api/selection-profile', { ...command, expectedVersion: profile.version }); await load(); }
        catch (error) { status.textContent = error.message; }
      });
      body.replaceChildren(...[questions, el('details', { open: Boolean(options.length || box.value) }, [
        el('summary', { text: '本轮选品设置' }),
        ...options.map(({ label }) => el('div', {}, [label])),
        instruction.label, box,
        el('p', { class: 'hint' }, [el('a', { href: '/#profile', text: '管理长期选品偏好' })]),
      ])].filter(Boolean));
    } catch (error) { status.textContent = error.message; }
  }
  const ready = load();
  return async () => { await ready; return readOverrides(); };
}
