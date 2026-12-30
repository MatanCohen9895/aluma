// Packs a folder into one uncompressed ZIP. File contents stay on disk and are read only while uploading.
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const UTF8_NAMES = 0x0800;
const MAX_ENTRIES = 65_534;

async function crc32(file) {
  let crc = ~0;
  for (const reader = file.stream().getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) return ~crc >>> 0;
    for (let i = 0; i < value.length; i += 1) crc = TABLE[(crc ^ value[i]) & 255] ^ (crc >>> 8);
  }
}

function dosTime(ms) {
  const d = new Date(ms);
  const year = Math.min(Math.max(d.getFullYear(), 1980), 2107);
  return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()];
}

/** Little-endian record from [bytes, value] pairs. */
function record(fields) {
  const view = new DataView(new ArrayBuffer(fields.reduce((n, [size]) => n + size, 0)));
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true); else view.setUint32(at, value, true);
    at += size;
  }
  return view.buffer;
}

/** `entries` is [{ path, file }]. shortcut: no ZIP64, so it stays under 4GB; uploads stop at 500MB anyway. */
export async function zipFolder(name, entries) {
  if (entries.length > MAX_ENTRIES) throw new Error('יש בתיקייה יותר מדי קבצים. חלקו אותה לכמה תיקיות.');
  const body = [];
  const index = [];
  let offset = 0;
  for (const { path, file } of entries) {
    const title = new TextEncoder().encode(path);
    let crc;
    try { crc = await crc32(file); } catch { throw new Error(`אי אפשר לקרוא את "${path}". ייתכן שהוא פתוח בתוכנה אחרת או נמחק.`); }
    const [time, date] = dosTime(file.lastModified);
    const common = [[2, 20], [2, UTF8_NAMES], [2, 0], [2, time], [2, date], [4, crc], [4, file.size], [4, file.size], [2, title.length], [2, 0]];
    const local = record([[4, 0x04034b50], ...common]);
    body.push(local, title, file);
    index.push(record([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), title);
    offset += local.byteLength + title.length + file.size;
  }
  const size = index.reduce((n, part) => n + part.byteLength, 0);
  const end = record([[4, 0x06054b50], [2, 0], [2, 0], [2, entries.length], [2, entries.length], [4, size], [4, offset], [2, 0]]);
  return new File([...body, ...index, end], `${name}.zip`, { type: 'application/zip' });
}

/** All files under a dropped folder, with paths that start at the folder's own name. */
export async function readEntry(entry) {
  if (entry.isFile) {
    return [{ path: entry.fullPath.replace(/^\//, ''), file: await new Promise((resolve, reject) => entry.file(resolve, reject)) }];
  }
  const reader = entry.createReader();
  const found = [];
  // readEntries returns at most 100 at a time in Chrome, and an empty list at the end.
  for (let batch; (batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))).length;) found.push(...batch);
  const nested = [];
  for (const child of found) nested.push(...await readEntry(child));
  return nested;
}
