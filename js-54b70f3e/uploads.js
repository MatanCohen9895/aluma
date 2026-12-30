import { $, h, icon, formatSize } from './dom.js';
import { upload, MAX_FILE } from './transfer.js';

const DONE_MS = 3000;

/** One file at a time, as GitHub asks. A failed file never stops the ones after it. */
export function createUploads({ getSession, onUploaded, onSharedDone, onChange }) {
  const tasks = new Set();
  let running = false;

  /** `key` is the open personal folder, or null for the shared one. It stays with the task. */
  function add(files, key) {
    for (const file of files) {
      const task = { file, key, done: [], status: 'waiting', view: null };
      task.view = createView(task);
      tasks.add(task);
      $('tasks').append(task.view.root);
      if (file.size > MAX_FILE) set(task, 'rejected', `גדול מדי: ${formatSize(file.size)}. המקסימום הוא 500MB.`);
      else set(task, 'waiting', 'ממתין');
    }
    $('tasks-box').hidden = tasks.size === 0;
    run();
  }

  async function run() {
    if (running) return;
    running = true;
    let task;
    let shared = 0; // one notification for the whole batch
    while ((task = [...tasks].find((t) => t.status === 'waiting'))) if (await send(task) && !task.key) shared += 1;
    running = false;
    if (shared) onSharedDone(shared);
  }

  async function send(task) {
    task.abort = new AbortController();
    set(task, 'active', 'מעלה…');
    try {
      const { gh, name } = getSession();
      const file = await upload(gh, task.file, name, task.done, {
        key: task.key,
        signal: task.abort.signal,
        onWait: (s) => set(task, 'active', `החיבור נקטע. מנסה שוב בעוד ${s} שניות`),
        onProgress: (p) => { task.view.bar.value = p; set(task, 'active', p < 1 ? `${Math.floor(p * 100)}%` : 'מסיים…'); },
      });
      task.view.bar.value = 1;
      set(task, 'done', task.key ? 'עלה לתיקייה האישית' : 'עלה למשותף');
      onUploaded(file);
      setTimeout(drop, DONE_MS, task); // the file is in the list below by now
      return true;
    } catch (e) {
      if (e.name === 'AbortError') drop(task);
      else set(task, 'failed', e.message, e);
      return false;
    }
  }

  function drop(task) {
    tasks.delete(task);
    task.view.root.remove();
    $('tasks-box').hidden = tasks.size === 0;
  }

  function set(task, status, text) {
    task.status = status;
    const { root, note, retry, cancel } = task.view;
    root.dataset.status = status;
    if (note.textContent !== text) note.textContent = text;
    retry.hidden = status !== 'failed';
    cancel.hidden = status === 'done';
    onChange();
  }

  function createView(task) {
    const name = task.file.name;
    const bar = h('progress', { max: 1, value: 0, 'aria-label': `התקדמות ${name}` });
    const note = h('span', { className: 'task-note' });
    const retry = h('button', { type: 'button', className: 'icon-btn', title: 'ניסיון חוזר', 'aria-label': `ניסיון חוזר: ${name}`,
      onclick: () => { set(task, 'waiting', 'ממתין'); run(); } }, icon('retry'));
    const cancel = h('button', { type: 'button', className: 'icon-btn', title: 'הסרה', 'aria-label': `הסרה: ${name}`,
      onclick: () => (task.status === 'active' ? task.abort.abort() : drop(task)) }, icon('close'));
    const root = h('li', { className: 'task' }, h('bdi', { className: 'task-name', title: name }, name), h('div', { className: 'task-btns' }, retry, cancel), bar, note);
    return { root, bar, note, retry, cancel };
  }

  return {
    add,
    isBusy: () => [...tasks].some((t) => t.status === 'active' || t.status === 'waiting'),
  };
}
