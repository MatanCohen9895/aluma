// The personal folder: its password screens, and the names of its files once it is open.
import { $, onSubmit, toast } from './dom.js';
import { validDetails } from './github.js';
import { seal, open, newFolderKey, importFolderKey, openDetails, passwordProblem, toBase64, WrongPassword } from './vault.js';

const PANELS = ['folder-loading', 'folder-create', 'folder-open'];
const pack = (box) => toBase64(new TextEncoder().encode(JSON.stringify(box)));

/** The key lives only in this page's memory, so a reload locks the folder again. */
export function createPersonal({ getSession, onOpen, onReset }) {
  let key = null;
  let asking = 0; // a slow answer must not open a form after the user left the tab
  const details = new Map(); // file id -> { name, parts } or { locked }

  function panel(id) {
    for (const p of PANELS) $(p).hidden = p !== id;
    $(id)?.querySelector('input:not([hidden])')?.focus();
  }

  async function ask() {
    const turn = asking += 1;
    $('folder-loading').textContent = 'טוען…';
    panel('folder-loading');
    try {
      const { gh, name } = getSession();
      // A user name keeps the personal password apart from the site password in the browser's password list.
      for (const field of document.querySelectorAll('[data-folder-user]')) field.defaultValue = name;
      const box = await gh.readFolder(name);
      if (turn === asking) panel(box ? 'folder-open' : 'folder-create');
    } catch (e) {
      $('folder-loading').textContent = `${e.message} לחצו שוב על "האישי שלי" כדי לנסות שוב.`;
    }
  }

  /** A personal password equal to the site password would protect nothing. */
  async function checkNew(password, confirm) {
    const { gh, names } = getSession();
    const problem = passwordProblem(password, names);
    if (problem) throw new Error(problem);
    if (password !== confirm) throw new Error('שתי הסיסמאות לא זהות.');
    const site = await gh.readKey();
    if (!site) return;
    const same = await open(password, site).then(() => true, (e) => { if (e instanceof WrongPassword) return false; throw e; });
    if (same) throw new Error('זו הסיסמה של האתר, וכולם מכירים אותה. בחרו סיסמה אחרת.');
  }

  async function unlock(secret) {
    key = await importFolderKey(secret.key);
    panel(null);
    await onOpen();
  }

  onSubmit($('folder-create'), 'יוצר…', async () => {
    const { gh, name } = getSession();
    const password = $('folder-new').value;
    await checkNew(password, $('folder-confirm').value);
    const secret = { key: newFolderKey() };
    try {
      await gh.writeFolder(name, pack(await seal(password, secret)), { create: true });
    } catch (e) {
      if (e.kind === 'conflict' && await gh.readFolder(name)) throw new Error('כבר הוגדרה סיסמה לתיקייה הזאת. רעננו את הדף כדי לפתוח אותה.');
      throw e;
    }
    await unlock(secret);
    setTimeout(() => $('folder-create').reset(), 1000);
    toast('התיקייה האישית מוכנה.');
  });

  onSubmit($('folder-open'), 'פותח…', async () => {
    const { gh, name } = getSession();
    const secret = await open($('folder-password').value, await gh.readFolder(name));
    await unlock(secret);
    setTimeout(() => $('folder-open').reset(), 1000);
  });

  const resetDialog = $('folder-reset');
  $('folder-forgot').addEventListener('click', () => {
    resetDialog.querySelector('form').reset();
    resetDialog.querySelector('.error').textContent = '';
    $('folder-reset-name').textContent = getSession().name;
    resetDialog.showModal();
  });
  onSubmit(resetDialog.querySelector('form'), 'מוחק…', async () => {
    const { gh, name } = getSession();
    const { files } = await gh.list();
    // The password goes last, so a failure midway leaves a folder that can be reset again.
    for (const f of files) if (f.v === 2 && f.by === name) await gh.remove(f.id);
    await gh.removeFolder(name);
    resetDialog.close();
    onReset();
    $('folder-open').reset();
    panel('folder-create');
    toast('התיקייה נמחקה. עכשיו בוחרים סיסמה חדשה.');
  });

  const dialog = $('folder-settings');
  $('folder-change').addEventListener('click', () => {
    dialog.querySelector('form').reset();
    dialog.querySelector('.error').textContent = '';
    dialog.showModal();
  });
  onSubmit(dialog.querySelector('form'), 'שומר…', async () => {
    const { gh, name } = getSession();
    const secret = await open($('folder-current').value, await gh.readFolder(name));
    await checkNew($('folder-next').value, $('folder-next-confirm').value);
    await gh.writeFolder(name, pack(await seal($('folder-next').value, secret)), { create: false });
    dialog.close();
    toast('הסיסמה האישית הוחלפה.');
  });

  return {
    ask,
    hide: () => { asking += 1; panel(null); },
    get key() { return key; },
    remember: (file) => details.set(file.id, { name: file.name, parts: file.parts }),
    /** Opens names that were not opened yet. A file from a lost password stays listed so it can be deleted. */
    async reveal(files) {
      if (!key) return;
      await Promise.all(files.filter((f) => f.v === 2 && f.by === getSession().name && !details.has(f.id)).map(async (f) => {
        const found = await openDetails(key, f.secret).catch(() => null);
        details.set(f.id, validDetails(found) ? { name: found.name, parts: found.parts } : { name: 'קובץ מסיסמה קודמת', locked: true });
      }));
    },
    list: (files) => files.filter((f) => f.v === 2 && f.by === getSession().name && details.has(f.id)).map((f) => ({ ...f, ...details.get(f.id) })),
  };
}
