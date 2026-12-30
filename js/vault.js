// Password-based encryption of the GitHub token and the names list.
const ITERATIONS = 1_000_000;
const MIN_ITERATIONS = 600_000;
const MAX_ITERATIONS = 5_000_000;
export const MIN_PASSWORD = 12;

export class WrongPassword extends Error {}

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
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

/** Returns a Hebrew explanation when the password is too weak, otherwise ''. */
export function passwordProblem(password, names = []) {
  if (password.length < MIN_PASSWORD) return `צריך לפחות ${MIN_PASSWORD} תווים. חסרים עוד ${MIN_PASSWORD - password.length}.`;
  if (new Set(password).size < 6) return 'יש יותר מדי תווים שחוזרים על עצמם.';
  if (/12345|qwerty|password|סיסמה/i.test(password)) return 'הסיסמה כוללת רצף נפוץ שקל לנחש.';
  const lower = password.toLowerCase();
  const name = names.flatMap((n) => n.split(/\s+/)).find((w) => w.length > 2 && lower.includes(w.toLowerCase()));
  return name ? `הסיסמה כוללת את השם "${name}". עדיף מילים לא קשורות.` : '';
}
