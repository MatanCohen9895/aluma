// The account name comes from the address (<account>.github.io), so nothing needs editing.
export const CONFIG = {
  api: 'https://api.github.com',
  owner: location.hostname.split('.')[0],
  filesRepo: 'aluma-files',
  keyRepo: 'aluma-key',
  // Public half of the notification key. The private half is the VAPID_PRIVATE secret of the files repo.
  pushKey: 'BAP_7kilRhmIXfxJX-3we54G0NYlWT9xQ2B5U4X07Rk-mIo8lIOnpIiY9T039X8EGB107HZO4o6heHIbSToj_xg',
};
