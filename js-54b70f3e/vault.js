// Password-based encryption of the GitHub token and the names list.
const ITERATIONS = 1_000_000;
const MIN_ITERATIONS = 600_000;
const MAX_ITERATIONS = 5_000_000;
export const MIN_PASSWORD = 8;
const IV_BYTES = 12;

export class WrongPassword extends Error {}

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const packJson = (value) => toBase64(new TextEncoder().encode(JSON.stringify(value)));
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function deriveKey(password, salt, iterations) {
  const raw = new TextEncoder().encode(password.normalize('NFC'));
  const base = await crypto.subtle.importKey('raw', raw, 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

export async function seal(password, secret) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, ITERATIONS);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(secret)));
  return { v: 1, iterations: ITERATIONS, salt: toBase64(salt), iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}

export async function open(password, box) {
  if (box?.v !== 1 || !(box.iterations >= MIN_ITERATIONS && box.iterations <= MAX_ITERATIONS)) {
    throw new Error('קובץ הסיסמה פגום. צריך להריץ את ההגדרה הראשונה מחדש.');
  }
  const key = await deriveKey(password, fromBase64(box.salt), box.iterations);
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(box.iv) }, key, fromBase64(box.data));
  } catch {
    throw new WrongPassword('הסיסמה שגויה.');
  }
  return JSON.parse(new TextDecoder().decode(plain));
}

/** A personal folder has its own random key. The password only wraps it, so changing the password keeps the files. */
export const newFolderKey = () => toBase64(crypto.getRandomValues(new Uint8Array(32)));
export const importFolderKey = (key) => crypto.subtle.importKey('raw', fromBase64(key), 'AES-GCM', false, ['encrypt', 'decrypt']);

export async function encryptBytes(key, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  const out = new Uint8Array(IV_BYTES + data.length);
  out.set(iv);
  out.set(data, IV_BYTES);
  return out;
}
export async function decryptBytes(key, bytes) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, IV_BYTES) }, key, bytes.subarray(IV_BYTES)));
}
export const sealDetails = async (key, details) => toBase64(await encryptBytes(key, new TextEncoder().encode(JSON.stringify(details))));
export const openDetails = async (key, text) => JSON.parse(new TextDecoder().decode(await decryptBytes(key, fromBase64(text))));

/** Returns a Hebrew explanation when the password is too weak, otherwise ''. */
export function passwordProblem(password, names = []) {
  if (password.length < MIN_PASSWORD) return `צריך לפחות ${MIN_PASSWORD} תווים. חסרים עוד ${MIN_PASSWORD - password.length}.`;
  if (new Set(password).size < 6) return 'יש יותר מדי תווים שחוזרים על עצמם.';
  if (/12345|qwerty|password|סיסמה/i.test(password)) return 'הסיסמה כוללת רצף נפוץ שקל לנחש.';
  const lower = password.toLowerCase();
  const name = names.flatMap((n) => n.split(/\s+/)).find((w) => w.length > 2 && lower.includes(w.toLowerCase()));
  return name ? `הסיסמה כוללת את השם "${name}". עדיף מילים לא קשורות.` : '';
}

const SHIFTED = '!@#$%^&*()';
const KEYBOARD_RUNS = ['1q2w', '2w3e', '3e4r', 'q1w2', 'qwer', 'asdf', 'zxcv', '1qaz', '2wsx', '1234'];

/** Advice for a password that is allowed. The user decides, so this never blocks. */
export function passwordAdvice(password) {
  const plain = password.toLowerCase().replace(/[!@#$%^&*()]/g, (c) => (SHIFTED.indexOf(c) + 1) % 10);
  if (/^(.+)\1+$/.test(plain) || KEYBOARD_RUNS.some((run) => plain.includes(run))) {
    return { good: false, text: 'אפשרי, אבל זה דפוס מקלדת מוכר או חזרה, וקל לנחש אותו.' };
  }
  if (password.length < 12) return { good: false, text: 'אפשרי, אבל סיסמה קצרה קלה יותר לפיצוח.' };
  return { good: true, text: password.length < 18 ? 'סיסמה סבירה. ארוכה יותר תהיה חזקה יותר.' : 'סיסמה חזקה.' };
}
