import { ApiError } from './github.js';
import { toBase64, encryptBytes, decryptBytes, sealDetails } from './vault.js';

const MB = 1024 * 1024;
// Small enough that a dropped phone connection only repeats a few seconds of work.
export const PART_SIZE = 10 * MB;
// shortcut: a download is assembled in memory; use the File System Access API if larger files are needed.
export const MAX_FILE = 500 * MB;
const ATTEMPTS = 4;

const pause = (ms, signal) => new Promise((resolve, reject) => {
  signal?.throwIfAborted();
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('aborted', 'AbortError')); }, { once: true });
});

/** The id git gives this content, so both directions can be checked byte for byte. */
export async function blobSha(bytes) {
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head);
  all.set(bytes, head.length);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', all));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function withRetry(action, { signal, onWait, sleep = pause } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await action();
    } catch (e) {
      const temporary = e instanceof ApiError && ['network', 'server', 'rate'].includes(e.kind);
      if (!temporary || attempt === ATTEMPTS) throw e;
      const seconds = e.kind === 'rate' ? Math.min(e.wait || 60, 120) : 2 ** attempt;
      onWait?.(seconds);
      await sleep(seconds * 1000, signal);
    }
  }
}

/** `done` holds finished parts, so calling again after a failure continues where it stopped.
    With `key` (a personal folder) everything is encrypted before it leaves the browser. */
export async function upload(gh, file, by, done, { key, onProgress, onWait, signal } = {}) {
  const count = Math.max(1, Math.ceil(file.size / PART_SIZE));
  for (let i = done.length; i < count; i += 1) {
    signal?.throwIfAborted();
    const slice = file.slice(i * PART_SIZE, (i + 1) * PART_SIZE);
    let bytes;
    try {
      bytes = new Uint8Array(await slice.arrayBuffer());
    } catch {
      throw new Error('אי אפשר לקרוא את הקובץ. ייתכן שהוא הוזז, נמחק או השתנה.');
    }
    const sent = key ? await encryptBytes(key, bytes) : bytes;
    const base64 = toBase64(sent);
    const expected = await blobSha(sent);
    const report = (part) => onProgress?.(file.size ? (i * PART_SIZE + part * bytes.length) / file.size : part);
    const { sha } = await withRetry(() => gh.createBlob(base64, { onProgress: report, signal }), { signal, onWait });
    if (sha !== expected) throw new Error('הקובץ השתבש בדרך. נסו שוב.');
    done.push({ sha, size: bytes.length });
    report(1);
  }
  // Not retried: a lost reply could otherwise publish the same file twice.
  const details = { name: file.name, parts: done };
  if (!key) return gh.publish({ v: 1, size: file.size, by, ...details }, signal);
  // The sealed list of parts also proves that nobody swapped or reordered them.
  const saved = await gh.publish({ v: 2, size: file.size, by, secret: await sealDetails(key, details) }, signal, done);
  return { ...saved, ...details };
}

export async function download(gh, meta, { key, onProgress, signal } = {}) {
  const chunks = [];
  let received = 0;
  for (const part of meta.parts) {
    const bytes = await withRetry(async () => {
      const res = await gh.readBlob(part.sha, signal);
      try { return new Uint8Array(await res.arrayBuffer()); } catch (e) { throw e.name === 'AbortError' ? e : new ApiError('network'); }
    }, { signal });
    if (await blobSha(bytes) !== part.sha) throw new Error('הקובץ השתבש בדרך. נסו להוריד שוב.');
    // A Blob per part lets the browser move finished parts out of memory.
    const plain = key ? await decryptBytes(key, bytes) : bytes;
    chunks.push(new Blob([plain]));
    received += plain.length;
    onProgress?.(meta.size ? received / meta.size : 1);
  }
  return new Blob(chunks, { type: 'application/octet-stream' });
}
