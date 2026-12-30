// EQ Log Forge: what raids.html and raid.html share. Talks to the raid API (Server/RaidApi.cs) and keeps the edit links
// this browser has made or opened. Everything people typed is drawn with textContent, never as HTML.
(function () {
  'use strict';

  const config = window.ForgeRaids;
  const EDIT = 'forge.raids.edit';
  const NAME = 'forge.raids.name';
  const CODE = 'forge.raids.code';

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'value') node.value = value;
      else if (key === 'checked') node.checked = value;
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  // Calls the API. Problems come back as { error } with words meant for the reader.
  async function api(method, path, body, token, extra = {}) {
    const headers = { ...extra };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers['X-Edit-Token'] = token;
    let response;
    try {
      response = await fetch(`${config.api}/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store', credentials: 'omit' });
    } catch {
      throw new Error("Couldn't reach the raid server. Check your connection and try again.");
    }
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!response.ok) {
      const error = new Error(data?.error || (response.status === 429
        ? 'Too many requests from your connection. Wait a few minutes and try again.'
        : `The raid server answered ${response.status}.`));
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function edits() {
    try { return JSON.parse(localStorage.getItem(EDIT) ?? '{}') ?? {}; } catch { return {}; }
  }

  const store = {
    editToken: (id) => edits()[id] ?? null,
    saveEditToken(id, token) {
      const all = edits();
      all[id] = token;
      try { localStorage.setItem(EDIT, JSON.stringify(all)); } catch { /* private browsing: the link still works */ }
    },
    forgetEditToken(id) {
      const all = edits();
      delete all[id];
      try { localStorage.setItem(EDIT, JSON.stringify(all)); } catch { /* nothing kept */ }
    },
    name: () => { try { return localStorage.getItem(NAME) ?? ''; } catch { return ''; } },
    saveName(name) { try { localStorage.setItem(NAME, name); } catch { /* kept for this visit */ } },
    code: () => { try { return localStorage.getItem(CODE) ?? ''; } catch { return ''; } },
    saveCode(code) { try { localStorage.setItem(CODE, code); } catch { /* typed again next time */ } }
  };

  const raidLink = (id) => new URL(`raid.html#${id}`, location.href).href;
  const editLink = (id, token) => new URL(`raid.html#${id}/${token}`, location.href).href;

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // Raid times are 'yyyy-MM-dd HH:mm:ss' on the reference character's clock, shown as written.
  const when = (stamp) => stamp ? `${MONTHS[Number(stamp.slice(5, 7)) - 1]} ${Number(stamp.slice(8, 10))}, ${stamp.slice(0, 4)} ` +
    stamp.slice(11, 16) : '';
  const span = (start, end) => start ? `${when(start)}–${end?.slice(11, 16) ?? ''}` : 'Times not set yet';
  // Created stamps are UTC; these show in the reader's own time.
  const created = (iso) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const count = (n) => n.toLocaleString('en-US');
  const size = (bytes) => bytes < 1 << 20 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1 << 20)).toFixed(1)} MB`;

  const STATUS = {
    empty: 'Waiting for logs',
    checking: 'Checking a new clip',
    queued: 'Waiting to merge',
    building: 'Merging',
    ready: 'Merged',
    failed: "Couldn't merge"
  };

  async function copy(text, button) {
    try {
      await navigator.clipboard.writeText(text);
      const before = button.textContent;
      button.textContent = 'Copied';
      setTimeout(() => { button.textContent = before; }, 1500);
    } catch {
      window.prompt('Copy this link:', text);
    }
  }

  window.ForgeRaidsUi = { config, el, api, store, raidLink, editLink, when, span, created, count, size, STATUS, copy };
})();
