// Runs in GitHub Actions of the private files repo: tells every saved device about new shared files.
import * as webpush from 'web-push';
import { readFile } from 'node:fs/promises';

/** The payload comes from a browser, so nothing in it is trusted. */
export function readEvent({ by, count, skip } = {}) {
  const n = Number.isSafeInteger(count) && count > 0 ? count : 1;
  const name = typeof by === 'string' ? by.trim().slice(0, 40) : '';
  return { title: `${n === 1 ? 'קובץ חדש' : `${n} קבצים חדשים`}${name ? ` מאת ${name}` : ''}`, skip: String(skip ?? '') };
}

async function main({ GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_REPOSITORY_OWNER, GITHUB_EVENT_PATH, VAPID_PUBLIC, VAPID_PRIVATE }) {
  const github = (path, options) => fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/${path}`, {
    ...options, headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' },
  });
  webpush.setVapidDetails(`https://${GITHUB_REPOSITORY_OWNER.toLowerCase()}.github.io/aluma/`, VAPID_PUBLIC, VAPID_PRIVATE);
  const { title, skip } = readEvent(JSON.parse(await readFile(GITHUB_EVENT_PATH, 'utf8')).client_payload);

  const res = await github('contents/push');
  if (res.status === 404) return console.log('no devices');
  if (!res.ok) throw new Error(`list failed: ${res.status}`);
  const devices = (await res.json()).filter((f) => f.name.endsWith('.json') && f.name !== `${skip}.json`);

  let failed = 0;
  // One at a time: removing a dead device is a commit, and parallel commits collide.
  for (const { path, sha } of devices) {
    try {
      const file = await (await github(`contents/${path}`)).json();
      const device = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
      await webpush.sendNotification(device, JSON.stringify({ title }), { TTL: 86_400, urgency: 'high', timeout: 10_000 });
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) {
        await github(`contents/${path}`, { method: 'DELETE', body: JSON.stringify({ message: 'remove dead device', sha }) });
      } else {
        failed += 1;
        console.error(`device failed: ${e.statusCode ?? e.message}`);
      }
    }
  }
  console.log(`devices: ${devices.length}, failed: ${failed}`);
  if (failed) process.exitCode = 1;
}
if (process.env.GITHUB_EVENT_PATH) await main(process.env);
