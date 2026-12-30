import { CONFIG } from './config.js';
import { GitHub } from './github.js';
import { seal, open, passwordProblem, passwordAdvice, packJson } from './vault.js';
import { download } from './transfer.js';
import { createBeam } from './beam.js';
import { createUploads } from './uploads.js';
import { createPersonal } from './personal.js';
import { createAlerts } from './alerts.js';
import { zipFolder, readEntry } from './zip.js';
import { MAX_FILE } from './transfer.js';
import { $, h, icon, formatSize, formatDate, fileKind, toast, onSubmit, quoted } from './dom.js';

const STORE = 'aluma-session';
const REFRESH_MS = 30_000;
const WARN_BYTES = 1024 ** 3;

let session = null; // { token, names, name, gh }
let files = []; // everything in the repo; visible() picks what the open tab shows
let view = 'shared'; // or 'mine'
const downloads = new Set(); // ids of files being downloaded
const beam = createBeam($('beam'));
const POWER = { idle: 0.12, busy: 0.5, drag: 1 };

/* ---------- entrance ---------- */

const GATES = ['gate-loading', 'gate-offline', 'login', 'pick', 'setup'];
function showGate(id) {
  for (const g of GATES) $(g).hidden = g !== id;
  $(id).querySelector('input:not([hidden]), h2')?.focus();
}

function readStore() {
  try { return JSON.parse(sessionStorage.getItem(STORE) ?? localStorage.getItem(STORE)); } catch { return null; }
}
function writeStore({ token, names, name }, remember) {
  const value = JSON.stringify({ token, names, name });
  sessionStorage.setItem(STORE, value);
  if (remember) localStorage.setItem(STORE, value);
}

async function start() {
  const saved = readStore();
  if (saved?.token && saved.name) return enter(saved);
  showGate('gate-loading');
  try {
    showGate(await new GitHub(CONFIG).readKey() ? 'login' : 'setup');
  } catch (e) {
    showGate('gate-offline');
    $('gate-offline').querySelector('.error').textContent = e.message;
  }
}

async function unlock(password) {
  const box = await new GitHub(CONFIG).readKey();
  if (!box) throw new Error('עוד לא הוגדרה סיסמה לאתר.');
  return open(password, box);
}

function pickName(secret, remember) {
  $('names').replaceChildren(...secret.names.map((name, i) => h('button', {
    type: 'button', className: 'name-btn',
    onclick: () => { const s = { ...secret, name }; writeStore(s, remember); enter(s); },
  }, badge(name, i), name)));
  showGate('pick');
}

function enter(secret) {
  session = { ...secret, gh: new GitHub(CONFIG, secret.token) };
  $('who').textContent = secret.name;
  $('app').inert = false;
  $('gate').inert = true;
  document.body.classList.add('inside');
  beam.landOn($('landing'));
  beam.setPower(1);
  setTimeout(updateBeam, 700);
  showView('shared');
  refresh();
  setInterval(() => (document.visibilityState === 'visible' || alerts.needsPage()) && refresh(true), REFRESH_MS);
  alerts.render();
}

/* ---------- password, names and token ---------- */

const readNames = (id) => [...new Set($(id).value.split('\n').map((s) => s.trim()).filter(Boolean))];

function checkSecret(password, confirm, names) {
  if (!names.length) throw new Error('צריך לפחות שם אחד.');
  if (password === null) return;
  const problem = passwordProblem(password, names);
  if (problem) throw new Error(problem);
  if (password !== confirm) throw new Error('שתי הסיסמאות לא זהות.');
}

async function saveSecret(password, secret) {
  const gh = new GitHub(CONFIG, secret.token);
  await gh.prepareFilesRepo();
  const box = await seal(password, secret);
  await gh.writeKey(box, packJson(box));
}

onSubmit($('login'), 'פותח…', async () => {
  const secret = await unlock($('login-password').value);
  // Read the box itself: a browser can restore a tick without a change event.
  // The form is hidden before it is cleared, so the browser can offer to save the password.
  pickName(secret, $('remember').checked);
  setTimeout(() => $('login').reset(), 1000);
});
$('remember').addEventListener('change', (e) => { $('remember-hint').hidden = !e.target.checked; });

onSubmit($('setup'), 'שומר…', async () => {
  const names = readNames('setup-names');
  const password = $('setup-password').value;
  checkSecret(password, $('setup-confirm').value, names);
  const secret = { token: $('setup-token').value.trim(), names };
  await saveSecret(password, secret);
  $('setup').reset();
  pickName(secret, false);
});

function openSettings(withToken = false) {
  $('settings').querySelector('form').reset();
  $('settings').querySelector('.error').textContent = '';
  $('set-names').value = session.names.join('\n');
  $('set-token-box').open = withToken;
  $('settings').showModal();
}

onSubmit($('settings').querySelector('form'), 'שומר…', async () => {
  const names = readNames('set-names');
  const next = $('set-new').value || null;
  checkSecret(next, $('set-confirm').value, names);
  const current = await unlock($('set-current').value);
  const secret = { token: $('set-token').value.trim() || current.token, names };
  await saveSecret(next ?? $('set-current').value, secret);
  session = { ...session, ...secret, gh: new GitHub(CONFIG, secret.token) };
  writeStore(session, localStorage.getItem(STORE) !== null);
  $('settings').close();
  toast(next ? 'הסיסמה הוחלפה. עדכנו את שאר האנשים.' : 'השינויים נשמרו.');
  refresh();
});

/* ---------- shared and personal tabs ---------- */

const personal = createPersonal({
  getSession: () => session,
  onOpen: async () => { await personal.reveal(files); showView(view); },
  onReset: () => { changes += 1; files = files.filter((f) => f.v !== 2 || f.by !== session.name); renderFiles(); },
});
const alerts = createAlerts({ getSession: () => session });
const isLocked = () => view === 'mine' && !personal.key;
const visible = () => (view === 'mine' ? personal.list(files) : files.filter((f) => f.v === 1));

function showView(next) {
  view = next;
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', b.dataset.view === view);
  const locked = isLocked();
  $('picker').disabled = locked;
  $('folder-picker').disabled = locked;
  $('bay-text').textContent = locked ? 'התיקייה נעולה' : view === 'mine' ? 'העלאה לאישי שלי' : 'העלאה למשותף';
  $('folder-change').hidden = view !== 'mine' || locked;
  $('files').hidden = locked;
  if (locked) personal.ask(); else personal.hide();
  renderFiles();
}
for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => showView(b.dataset.view));

/* ---------- file list ---------- */

function badge(name, index = session?.names.indexOf(name)) {
  const initials = name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('');
  return h('span', { className: 'badge', 'data-tone': index >= 0 ? index % 6 : 'none', 'aria-hidden': 'true' }, initials);
}

function setNotice(text, action) {
  $('notice').hidden = !text;
  $('notice').replaceChildren(text, ...(action ? [h('button', { type: 'button', className: 'btn quiet', onclick: action.run }, action.label)] : []));
}

let refreshing = false;
let loaded = false;
let updated = null; // time of the last list that arrived
let changes = 0; // local uploads and deletions; a list read before one of them is stale
async function refresh(quiet = false) {
  if (refreshing) return;
  refreshing = true;
  const seen = changes;
  $('refresh').disabled = !quiet;
  try {
    const result = await session.gh.list();
    loaded = true;
    updated = new Date();
    alerts.check(result.files);
    await personal.reveal(result.files);
    if (seen === changes) files = result.files;
    const total = files.reduce((sum, f) => sum + f.size, 0);
    if (total > WARN_BYTES) setNotice(`יש כאן ${formatSize(total)}. GitHub ממליץ להישאר מתחת ל-1GB, אז כדאי למחוק קבצים שכבר הורדתם.`);
    else if (result.unreadable) setNotice(`${result.unreadable} פריטים במאגר לא נוצרו דרך האתר ולא מוצגים.`);
    else setNotice('');
  } catch (e) {
    setNotice(e.message, e.kind === 'auth' ? { label: 'הזנת קוד חדש', run: () => openSettings(true) } : { label: 'ניסיון נוסף', run: () => refresh() });
  } finally {
    refreshing = false;
    $('refresh').disabled = false;
    renderFiles();
  }
}

function renderFiles() {
  const shown = visible();
  const total = shown.reduce((sum, f) => sum + f.size, 0);
  $('summary').textContent = isLocked() ? 'נעולה' : !loaded ? 'טוען…' : shown.length === 0 ? 'אין קבצים כרגע' : `${shown.length === 1 ? 'קובץ אחד' : `${shown.length} קבצים`}, ${formatSize(total)}`;
  $('updated').textContent = updated && !isLocked() ? `עודכן ב-${updated.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}` : '';
  $('empty').hidden = !loaded || isLocked() || shown.length > 0;
  $('empty-text').textContent = view === 'mine' ? 'קובץ שתעלו לכאן יוצפן בסיסמה האישית שלכם. אחרים לא יוכלו לפתוח אותו.' : 'קובץ שתעלו מהטלפון או מהמחשב יופיע כאן מיד, לכל מי שנכנס לאתר.';
  $('files').classList.toggle('loading', !loaded && $('notice').hidden);

  // Keep existing rows so focus and running downloads survive a refresh.
  const rows = new Map([...$('files').children].map((el) => [el.dataset.id, el]));
  const wanted = shown.map((f) => rows.get(f.id) ?? createRow(f));
  for (const [id, el] of rows) if (!shown.some((f) => f.id === id)) el.remove();
  wanted.forEach((el, i) => { if ($('files').children[i] !== el) $('files').insertBefore(el, $('files').children[i] ?? null); });
  shown.forEach((f, i) => { wanted[i].querySelector('time').textContent = formatDate(f.date); });
}

function createRow(file) {
  const { ext, kind } = fileKind(file.name);
  const label = h('span', {}, file.locked ? 'נעול' : 'הורדה');
  const get = h('button', { type: 'button', className: 'btn primary get', 'aria-label': `הורדה: ${file.name}`, disabled: Boolean(file.locked) }, icon('download'), label);
  get.addEventListener('click', () => save(file, get, label));
  return h('li', { className: 'file', 'data-id': file.id },
    h('span', { className: 'ext', 'data-kind': kind, 'aria-hidden': 'true' }, ext),
    h('div', { className: 'file-main' },
      h('bdi', { className: 'file-name', title: file.name }, file.name),
      h('p', { className: 'file-meta' }, h('span', {}, formatSize(file.size)), h('time', { dateTime: file.date }, formatDate(file.date)))),
    h('p', { className: 'file-by' }, ...(file.v === 2 ? [icon('lock'), 'מוצפן'] : [badge(file.by), file.by])),
    get,
    h('button', { type: 'button', className: 'icon-btn del', title: 'מחיקה', 'aria-label': `מחיקה: ${file.name}`, onclick: () => askRemove(file) }, icon('trash')));
}

async function save(file, button, label) {
  if (downloads.has(file.id)) return;
  downloads.add(file.id);
  button.setAttribute('aria-busy', 'true');
  label.textContent = '0%';
  try {
    const blob = await download(session.gh, file, { key: file.v === 2 ? personal.key : null, onProgress: (p) => { label.textContent = `${Math.floor(p * 100)}%`; button.style.setProperty('--p', p); } });
    const url = URL.createObjectURL(blob);
    const link = h('a', { href: url, download: file.name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    toast(`${quoted(file.name)} ירד למחשב.`);
  } catch (e) {
    setNotice(e.kind === 'missing' ? `${quoted(file.name)} כבר נמחק.` : `ההורדה של ${quoted(file.name)} נכשלה. ${e.message}`);
  } finally {
    downloads.delete(file.id);
    button.removeAttribute('aria-busy');
    button.style.removeProperty('--p');
    label.textContent = 'הורדה';
  }
}

function askRemove(file) {
  $('confirm-name').textContent = file.name;
  $('confirm-hint').textContent = file.v === 2 ? 'אי אפשר לשחזר אותו אחר כך.' : 'הקובץ ייעלם אצל כולם, ואי אפשר לשחזר אותו.';
  $('confirm').returnValue = 'no';
  $('confirm').onclose = async () => {
    if ($('confirm').returnValue !== 'yes') return;
    try {
      await session.gh.remove(file.id);
      changes += 1;
      files = files.filter((f) => f.id !== file.id);
      renderFiles();
      toast(`${quoted(file.name)} נמחק.`);
    } catch (e) {
      setNotice(`המחיקה של ${quoted(file.name)} נכשלה. ${e.message}`);
    }
  };
  $('confirm').showModal();
}

/* ---------- uploads ---------- */

const uploads = createUploads({
  getSession: () => session,
  onChange: updateBeam,
  onSharedDone: (count) => alerts.announce(count),
  onUploaded: (file) => { changes += 1; alerts.seen(file); if (file.v === 2) personal.remember(file); files = [file, ...files]; renderFiles(); },
});
$('picker').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });

function addFiles(list) {
  if (isLocked()) return toast('קודם פותחים את התיקייה האישית.');
  uploads.add(list, view === 'mine' ? personal.key : null);
}

/** `read` returns [{ path, file }]. The destination is fixed now, even if the tab changes while packing. */
async function addFolder(name, read) {
  if (isLocked()) return toast('קודם פותחים את התיקייה האישית.');
  const key = view === 'mine' ? personal.key : null;
  try {
    const entries = await read();
    if (!entries.length) throw new Error('אין בה קבצים.');
    const size = entries.reduce((sum, e) => sum + e.file.size, 0);
    if (size > MAX_FILE) throw new Error(`היא גדולה מדי: ${formatSize(size)}. המקסימום הוא 500MB.`);
    toast(`אורז את ${quoted(name)}…`);
    uploads.add([await zipFolder(name, entries)], key);
  } catch (e) {
    setNotice(`התיקייה ${quoted(name)} לא עלתה. ${e.message}`);
  }
}
$('folder-picker').addEventListener('change', (e) => {
  const entries = [...e.target.files].map((file) => ({ path: file.webkitRelativePath, file }));
  e.target.value = '';
  if (entries.length) addFolder(entries[0].path.split('/')[0], async () => entries);
});
$('folder-bay').hidden = !('webkitdirectory' in $('folder-picker'));

let dragDepth = 0;
function updateBeam() { beam.setPower(dragDepth ? POWER.drag : uploads.isBusy() ? POWER.busy : POWER.idle); }
const isFileDrag = (e) => session && !document.querySelector('dialog[open]') && e.dataTransfer?.types.includes('Files');
const setDrag = (depth) => { dragDepth = Math.max(0, depth); document.body.classList.toggle('dragging', dragDepth > 0); updateBeam(); };
addEventListener('dragenter', (e) => isFileDrag(e) && setDrag(dragDepth + 1));
addEventListener('dragleave', (e) => isFileDrag(e) && setDrag(dragDepth - 1));
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  if (!isFileDrag(e)) return;
  setDrag(0);
  const items = [...e.dataTransfer.items].filter((i) => i.kind === 'file');
  // Everything must be taken from the event now; it is empty after the first await.
  const folders = items.map((i) => i.webkitGetAsEntry?.()).filter((entry) => entry?.isDirectory);
  const picked = items.filter((i) => !i.webkitGetAsEntry?.()?.isDirectory).map((i) => i.getAsFile());
  if (picked.length) addFiles(picked);
  for (const folder of folders) addFolder(folder.name, () => readEntry(folder));
});

/* ---------- wiring ---------- */

$('gate-offline').querySelector('button').addEventListener('click', start);
$('refresh').addEventListener('click', () => refresh());
$('open-settings').addEventListener('click', () => openSettings());
$('logout').addEventListener('click', async () => {
  if (uploads.isBusy() && !confirm('יש העלאה באמצע. לצאת ולבטל אותה?')) return;
  leaving = true;
  await alerts.disable().catch(() => {}); // leaving must work offline too
  sessionStorage.removeItem(STORE);
  localStorage.removeItem(STORE);
  location.reload();
});
let leaving = false;
addEventListener('beforeunload', (e) => { if (!leaving && (uploads.isBusy() || downloads.size)) e.preventDefault(); });
document.addEventListener('visibilitychange', () => session && document.visibilityState === 'visible' && refresh(true));

for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
for (const box of document.querySelectorAll('[data-reveal]')) {
  const sync = () => box.dataset.reveal.split(' ').forEach((id) => { $(id).type = box.checked ? 'text' : 'password'; });
  box.addEventListener('change', sync);
  box.form.addEventListener('reset', () => setTimeout(sync));
}
for (const hint of document.querySelectorAll('[data-strength]')) {
  const idle = hint.textContent;
  const input = $(hint.dataset.strength);
  const show = () => {
    const problem = input.value && passwordProblem(input.value, session?.names);
    const advice = problem ? { good: false, text: problem } : passwordAdvice(input.value);
    hint.dataset.state = !input.value ? '' : advice.good ? 'good' : 'weak';
    hint.textContent = input.value ? advice.text : idle;
  };
  input.addEventListener('input', show);
  input.form.addEventListener('reset', () => setTimeout(show));
}

// A page that frames this one could trick people into clicking, so it does not start inside a frame.
if (window.top === window.self) {
  beam.landOn($('brand'));
  start();
}
