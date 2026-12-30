// Notifications about new shared files, switched on separately for each device.
import { CONFIG } from './config.js';
import { $, onSubmit, toast } from './dom.js';
import { packJson } from './vault.js';

const MODE = 'aluma-alerts'; // 'push', or 'page' when the network blocks push services
const TEXT = {
  install: 'באייפון ובאייפד צריך קודם להוסיף את האתר למסך הבית: לוחצים על "שיתוף", אחר כך על "הוספה למסך הבית", ופותחים את אלומה משם.',
  unsupported: 'הדפדפן הזה לא תומך בהתראות.',
  denied: 'ההתראות חסומות בדפדפן. פותחים את הגדרות האתר ליד שורת הכתובת, מאשרים התראות ומנסים שוב.',
  off: 'תקבלו התראה במכשיר הזה כשמישהו מעלה קובץ למשותף. העלאה לתיקייה אישית לא שולחת התראה.',
  push: 'ההתראות פעילות במכשיר הזה. הן מגיעות בדרך כלל תוך דקה בערך, גם כשהאתר סגור.',
  page: 'הרשת חוסמת התראות רגילות. תקבלו התראה רק כשאלומה פתוחה באחת הלשוניות.',
};

export const newFilesText = (files) => {
  const by = new Set(files.map((f) => f.by)).size === 1 ? ` מאת ${files[0].by}` : '';
  return `${files.length === 1 ? 'קובץ חדש' : `${files.length} קבצים חדשים`}${by}`;
};

async function idOf(subscription) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(subscription.endpoint)));
  return Array.from(hash.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}
const keyBytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export function createAlerts({ getSession }) {
  const supported = 'serviceWorker' in navigator && 'Notification' in window;
  const isApple = /iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  let known = null; // shared files this page has already seen

  const worker = () => navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready);
  const mode = () => (supported && Notification.permission === 'granted' ? localStorage.getItem(MODE) : null);
  const subscription = async () => (supported ? (await navigator.serviceWorker.getRegistration())?.pushManager?.getSubscription() : null);

  function render() {
    const state = mode() ?? (!supported ? (isApple ? 'install' : 'unsupported') : Notification.permission === 'denied' ? 'denied' : 'off');
    $('alerts-text').textContent = TEXT[state];
    $('alerts-toggle').hidden = !['off', 'push', 'page'].includes(state);
    $('alerts-toggle').textContent = mode() ? 'כיבוי' : 'הפעלה';
    $('open-alerts').setAttribute('aria-pressed', Boolean(mode()));
  }

  async function enable() {
    if (await Notification.requestPermission() !== 'granted') throw new Error('לא אישרתם התראות בדפדפן.');
    const registration = await worker();
    let sub = null;
    try {
      sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(CONFIG.pushKey) });
    } catch { /* the push service is blocked or missing: notify only while the page is open */ }
    if (sub) {
      try {
        await getSession().gh.savePush(await idOf(sub), packJson(sub));
      } catch (e) {
        await sub.unsubscribe();
        throw e;
      }
    }
    localStorage.setItem(MODE, sub ? 'push' : 'page');
  }

  async function disable() {
    const sub = await subscription();
    if (sub) {
      await getSession().gh.removePush(await idOf(sub));
      await sub.unsubscribe();
    }
    localStorage.removeItem(MODE);
  }

  $('open-alerts').addEventListener('click', () => { $('alerts').querySelector('.error').textContent = ''; render(); $('alerts').showModal(); });
  // The button text is set after onSubmit restores the old one.
  onSubmit($('alerts').querySelector('form'), 'רגע…', async () => {
    await (mode() ? disable() : enable());
    setTimeout(render);
  });

  return {
    render,
    disable,
    /** True when only an open page can notify, so it must keep checking in the background. */
    needsPage: () => mode() === 'page',
    seen: (file) => known?.add(file.id),
    async check(files) {
      const shared = files.filter((f) => f.v === 1);
      const fresh = known ? shared.filter((f) => !known.has(f.id)) : [];
      known = new Set(shared.map((f) => f.id));
      if (fresh.length && mode() === 'page') (await worker()).showNotification(newFilesText(fresh), { body: 'לחצו כדי לפתוח את אלומה', icon: 'icon-192.png', lang: 'he', dir: 'rtl' });
    },
    async announce(count) {
      try {
        const { gh, name } = getSession();
        const sub = await subscription();
        await gh.notify({ by: name, count, skip: sub ? await idOf(sub) : '' });
      } catch {
        toast('הקבצים עלו, אבל ההתראה לאחרים לא נשלחה.');
      }
    },
  };
}
