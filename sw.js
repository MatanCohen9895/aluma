// Shows notifications. It has no fetch handler, so it never serves an old copy of the site.
addEventListener('push', (event) => {
  let title = 'קובץ חדש במשותף';
  try { title = event.data.json().title || title; } catch { /* keep the general text */ }
  event.waitUntil(registration.showNotification(title, { body: 'לחצו כדי לפתוח את אלומה', icon: 'icon-192.png', lang: 'he', dir: 'rtl' }));
});
addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: 'window' }).then((pages) => (pages[0] ? pages[0].focus() : clients.openWindow('./'))));
});
