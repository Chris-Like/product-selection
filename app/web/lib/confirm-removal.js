import { el } from './render.js';

export function confirmRemoval(title, description, opener, remove) {
  const notice = el('p', { role: 'alert' });
  const cancel = el('button', { type: 'button', class: 'ghost', text: '取消' });
  const commit = el('button', { type: 'button', class: 'danger', text: '确认删除' });
  const dialog = el('dialog', { role: 'alertdialog', 'aria-labelledby': 'removal-title', 'aria-describedby': 'removal-description' }, [
    el('h2', { id: 'removal-title', text: title }),
    el('p', { id: 'removal-description', text: description }),
    notice, el('div', { class: 'inline-actions' }, [cancel, commit]),
  ]);
  let nextFocus;
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => { if (commit.disabled) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (nextFocus?.isConnected) nextFocus.focus();
    else if (opener?.isConnected) opener.focus();
  });
  commit.addEventListener('click', async () => {
    cancel.disabled = commit.disabled = true;
    try {
      nextFocus = await remove();
      dialog.close();
    } catch (error) {
      notice.textContent = error.message || '删除失败，请重试。';
      cancel.disabled = commit.disabled = false;
      cancel.focus();
    }
  });
  document.body.append(dialog);
  dialog.showModal();
  cancel.focus();
}
