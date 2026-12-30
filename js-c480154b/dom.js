export const $ = (id) => document.getElementById(id);

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k in el) el[k] = v; else el.setAttribute(k, v);
  }
  el.append(...children);
  return el;
}

export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

// U+2066..U+2069 are invisible marks that keep left-to-right text in order inside Hebrew.
const ltr = (text) => `\u2066${text}\u2069`;
export const quoted = (name) => `"\u2068${name}\u2069"`;


export function formatSize(bytes) {
  if (bytes < 1024) return ltr(`${bytes} B`);
  const units = ['KB', 'MB', 'GB'];
  let n = bytes / 1024;
  let u = 0;
  while (n >= 1000 && u < 2) { n /= 1024; u += 1; }
  return ltr(`${n < 10 ? Number(n.toFixed(1)) : Math.round(n)} ${units[u]}`);
}

export function formatDate(iso, now = new Date()) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
  const midnight = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const days = Math.round((midnight(now) - midnight(d)) / 86_400_000);
  if (days === 0) return `היום ${time}`;
  if (days === 1) return `אתמול ${time}`;
  return `${d.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: '2-digit' })} ${time}`;
}

const KINDS = {
  doc: 'pdf doc docx txt rtf odt', sheet: 'xls xlsx csv ods', slides: 'ppt pptx odp key',
  image: 'jpg jpeg png gif webp heic svg bmp tif tiff', media: 'mp4 mov avi mkv webm mp3 wav m4a aac', zip: 'zip rar 7z tar gz',
};
export function fileKind(name) {
  const ext = /\.([^.\s]{1,5})$/.exec(name)?.[1].toLowerCase() ?? '';
  const kind = Object.keys(KINDS).find((k) => KINDS[k].split(' ').includes(ext)) ?? 'other';
  return { ext: ext.toUpperCase() || 'קובץ', kind };
}

let timer;
export function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => $('toast').classList.remove('show'), 4000);
}

/** Runs a form action with a busy button and shows any failure inside the form. */
export function onSubmit(form, busyText, action) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button:not([type])');
    const error = form.querySelector('.error');
    const text = button.textContent;
    error.textContent = '';
    button.disabled = true;
    button.textContent = busyText;
    try {
      await action();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      button.disabled = false;
      button.textContent = text;
    }
  });
}
