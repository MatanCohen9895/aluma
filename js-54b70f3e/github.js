// Thin GitHub client. Every failure becomes an ApiError with a Hebrew message.
const MESSAGES = {
  auth: 'קוד הגישה פג או בוטל. צריך להזין קוד חדש בהגדרות.',
  rate: 'GitHub ביקש להאט. אפשר לנסות שוב בעוד דקה.',
  forbidden: 'לקוד הגישה אין הרשאה לפעולה הזאת.',
  missing: 'המאגר לא נמצא, או שלקוד הגישה אין גישה אליו.',
  conflict: 'מישהו שינה את זה באותו רגע. נסו שוב.',
  server: 'יש תקלה זמנית ב-GitHub. נסו שוב בעוד רגע.',
  network: 'אין חיבור ל-GitHub. בדקו את הרשת ונסו שוב.',
  other: 'GitHub דחה את הבקשה.',
};
const RAW = 'application/vnd.github.raw+json';
const REF_PREFIX = 'refs/heads/f/';

const denied = (e) => e.kind === 'missing' || e.kind === 'forbidden';

export class ApiError extends Error {
  constructor(kind, { status = 0, detail = '', wait = 0 } = {}) {
    super(MESSAGES[kind]);
    Object.assign(this, { kind, status, detail, wait });
  }
}

export function toError(status, header, text) {
  let detail = text;
  try { detail = JSON.parse(text).message ?? text; } catch { /* the body is not JSON; keep the text */ }
  const wait = Number(header('retry-after')) || 0;
  const limited = status === 429 || (status === 403 && (wait || header('x-ratelimit-remaining') === '0' || /rate limit/i.test(detail)));
  const kind = limited ? 'rate'
    : status === 401 ? 'auth' : status === 403 ? 'forbidden' : status === 404 ? 'missing'
    : status === 409 || status === 422 ? 'conflict' : status >= 500 ? 'server' : 'other';
  return new ApiError(kind, { status, detail, wait });
}

/** POST with upload progress, which fetch does not offer. */
export function xhrPost(url, headers, body, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => (xhr.status < 300
      ? resolve(JSON.parse(xhr.responseText))
      : reject(toError(xhr.status, (n) => xhr.getResponseHeader(n), xhr.responseText)));
    xhr.onerror = () => reject(new ApiError('network'));
    xhr.onabort = () => reject(new DOMException('aborted', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

export class GitHub {
  constructor(config, token = '', post = xhrPost) {
    Object.assign(this, { config, token, post });
  }

  headers(extra) {
    return { Accept: 'application/vnd.github+json', ...(this.token && { Authorization: `Bearer ${this.token}` }), ...extra };
  }

  async request(path, { method = 'GET', body, accept, signal } = {}) {
    let res;
    try {
      res = await fetch(this.config.api + path, {
        method, signal, cache: 'no-store',
        headers: this.headers({ ...(accept && { Accept: accept }), ...(body && { 'Content-Type': 'application/json' }) }),
        body: body && JSON.stringify(body),
      });
    } catch (e) {
      throw e.name === 'AbortError' ? e : new ApiError('network');
    }
    if (!res.ok) throw toError(res.status, (n) => res.headers.get(n), await res.text());
    return res;
  }

  async json(path, options) {
    const res = await this.request(path, options);
    return res.status === 204 ? null : res.json();
  }

  repo(name) { return `/repos/${this.config.owner}/${name}`; }
  get files() { return this.repo(this.config.filesRepo); }
  get keyPath() { return `${this.repo(this.config.keyRepo)}/contents/key.json`; }

  /** Returns null when no password has been set up yet. */
  async readKey() {
    try {
      return await this.json(this.keyPath, { accept: RAW });
    } catch (e) {
      if (e.kind === 'missing') return null;
      throw e;
    }
  }

  async writeKey(box, contentBase64) {
    let sha;
    try { ({ sha } = await this.json(this.keyPath)); } catch (e) { if (e.kind !== 'missing') throw e; }
    try {
      await this.json(this.keyPath, { method: 'PUT', body: { message: 'update', content: contentBase64, ...(sha && { sha }) } });
    } catch (e) {
      throw denied(e) ? new Error(`לקוד הגישה אין הרשאת כתיבה למאגר ${this.config.keyRepo}. ב-GitHub עורכים את הקוד, מסמנים את המאגר תחת Repository access, ובוחרים Contents: Read and write.`) : e;
    }
  }

  // The name is readable so the account owner can find and reset a folder on GitHub.
  folderPath(name) { return `${this.files}/contents/folders/${encodeURIComponent(name.replace(/[/\\.]/g, '_'))}.json`; }

  /** The wrapped key of a personal folder, or null when that person has not set one up. */
  async readFolder(name) {
    try {
      return await this.json(this.folderPath(name), { accept: RAW });
    } catch (e) {
      if (e.kind === 'missing') return null;
      throw e;
    }
  }

  /** Creating sends no sha, so GitHub refuses it when the folder already exists. */
  async writeFolder(name, contentBase64, { create }) {
    const path = this.folderPath(name);
    const sha = create ? undefined : (await this.json(path)).sha;
    await this.json(path, { method: 'PUT', body: { message: 'folder', content: contentBase64, sha } });
  }

  removeFolder(name) { return this.removeContent(this.folderPath(name)); }

  pushPath(id) { return `${this.files}/contents/push/${id}.json`; }
  async savePush(id, contentBase64) {
    try {
      await this.json(this.pushPath(id), { method: 'PUT', body: { message: 'push', content: contentBase64 } });
    } catch (e) {
      if (e.status !== 422) throw e; // 422: this device is already saved
    }
  }
  removePush(id) { return this.removeContent(this.pushPath(id)); }
  /** Starts the workflow that sends the notifications. */
  notify(payload) { return this.request(`${this.files}/dispatches`, { method: 'POST', body: { event_type: 'uploaded', client_payload: payload } }); }

  async removeContent(path) {
    try {
      const { sha } = await this.json(path);
      await this.request(path, { method: 'DELETE', body: { message: 'remove', sha } });
    } catch (e) {
      if (e.kind !== 'missing') throw e; // already removed
    }
  }

  /** Refuses a public files repo, and gives an empty one the first commit that blobs need. */
  async prepareFilesRepo() {
    let info;
    try { info = await this.json(this.files); } catch (e) {
      throw denied(e) ? new Error(`קוד הגישה תקין, אבל לא סומן בו המאגר ${this.config.filesRepo}. ב-GitHub עורכים את הקוד, ותחת Repository access מסמנים את ${this.config.filesRepo} ואת ${this.config.keyRepo}.`) : e;
    }
    if (!info.private) throw new Error(`המאגר ${this.config.filesRepo} ציבורי. צריך להפוך אותו לפרטי ב-GitHub לפני שממשיכים.`);
    try {
      await this.json(`${this.files}/contents/README.md`);
    } catch (e) {
      if (e.kind !== 'missing') throw e;
      await this.json(`${this.files}/contents/README.md`, { method: 'PUT', body: { message: 'init', content: btoa('Files are stored in branches under f/.\n') } });
    }
  }

  createBlob(base64, options) {
    return this.post(`${this.config.api}${this.files}/git/blobs`, this.headers({ 'Content-Type': 'application/json' }),
      `{"encoding":"base64","content":"${base64}"}`, options);
  }

  readBlob(sha, signal) { return this.request(`${this.files}/git/blobs/${sha}`, { accept: RAW, signal }); }

  /** One parentless commit on its own branch per file: no shared history, no conflicts. */
  async publish(meta, signal, parts = meta.parts) {
    const tree = await this.json(`${this.files}/git/trees`, {
      method: 'POST', signal,
      body: { tree: parts.map((p, i) => ({ path: `part-${String(i).padStart(4, '0')}`, mode: '100644', type: 'blob', sha: p.sha })) },
    });
    const commit = await this.json(`${this.files}/git/commits`, { method: 'POST', signal, body: { message: JSON.stringify(meta), tree: tree.sha, parents: [] } });
    const id = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
    await this.json(`${this.files}/git/refs`, { method: 'POST', signal, body: { ref: REF_PREFIX + id, sha: commit.sha } });
    return { ...meta, id, date: commit.committer.date };
  }

  async list() {
    const query = `query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){
      refs(refPrefix:"${REF_PREFIX}",first:100,after:$after){pageInfo{hasNextPage endCursor}
      nodes{name target{... on Commit{message committedDate}}}}}}`;
    const files = [];
    let unreadable = 0;
    let after = null;
    do {
      const { data, errors } = await this.json('/graphql', {
        method: 'POST', body: { query, variables: { owner: this.config.owner, name: this.config.filesRepo, after } },
      });
      if (!data?.repository) {
        const type = errors?.[0]?.type;
        throw new ApiError(type === 'RATE_LIMITED' ? 'rate' : 'missing', { detail: errors?.[0]?.message });
      }
      const { nodes, pageInfo } = data.repository.refs;
      for (const node of nodes) {
        const meta = parseMeta(node.target?.message);
        if (meta && /^[\w-]+$/.test(node.name)) files.push({ ...meta, id: node.name, date: node.target.committedDate });
        else unreadable += 1;
      }
      after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
    } while (after);
    return { files: files.sort((a, b) => b.date.localeCompare(a.date)), unreadable };
  }

  async remove(id) {
    try {
      await this.request(`${this.files}/git/${REF_PREFIX}${id}`, { method: 'DELETE' });
    } catch (e) {
      if (!/reference does not exist/i.test(e.detail ?? '')) throw e; // already deleted by someone else
    }
  }
}

export const validDetails = (d) => typeof d?.name === 'string' && Array.isArray(d.parts) && d.parts.length > 0
  && d.parts.every((p) => /^[0-9a-f]{40}$/.test(p?.sha) && Number.isSafeInteger(p.size));

export function parseMeta(message) {
  let m;
  try { m = JSON.parse(message); } catch { return null; }
  if (typeof m?.by !== 'string' || !Number.isSafeInteger(m.size)) return null;
  // v2 is a file in a personal folder: its name and parts are inside `secret`.
  const ok = m.v === 2 ? typeof m.secret === 'string' : m.v === 1 && validDetails(m);
  return ok ? m : null;
}
