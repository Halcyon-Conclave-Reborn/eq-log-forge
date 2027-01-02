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
  const asWritten = (start, end) => `${when(start)}–${end?.slice(11, 16) ?? ''}`;

  // A merged raid's clock has a time zone (utcOffset: minutes east of UTC, from the senders' browsers, Server/RaidTimeZone.cs)
  // when the server knows it: its times are then shown in the reader's own, and the raid's own clock is a hover away.
  const known = (offset) => Number.isInteger(offset);
  const instant = (stamp, offset) => new Date(Date.UTC(Number(stamp.slice(0, 4)), Number(stamp.slice(5, 7)) - 1,
    Number(stamp.slice(8, 10)), Number(stamp.slice(11, 13)), Number(stamp.slice(14, 16)), Number(stamp.slice(17, 19)) || 0) -
    offset * 60000);
  const DAY = { month: 'short', day: 'numeric', year: 'numeric' };
  const HOUR = { hour: 'numeric', minute: '2-digit' };
  const zoneName = (date) => new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(date)
    .find((part) => part.type === 'timeZoneName')?.value ?? '';
  const utc = (offset) => {
    const minutes = Math.abs(offset);
    return `UTC${offset < 0 ? '−' : '+'}${Math.floor(minutes / 60)}${minutes % 60 ? `:${String(minutes % 60).padStart(2, '0')}` : ''}`;
  };

  // A raid's start and end: in the reader's own time when its clock's time zone is known, else as written.
  function span(start, end, offset) {
    if (!start) return 'Times not set yet';
    if (!known(offset)) return asWritten(start, end);
    const from = instant(start, offset);
    const to = end ? instant(end, offset) : null;
    const day = (date) => date.toLocaleDateString(undefined, DAY);
    const hour = (date) => date.toLocaleTimeString(undefined, HOUR);
    const until = !to ? '' : day(to) === day(from) ? hour(to) : `${day(to)} ${hour(to)}`;
    return `${day(from)} ${hour(from)}–${until} ${zoneName(to ?? from)}`.trim();
  }

  // The raid's own clock, for a hover over span(): "On Linar's clock: Dec 30, 2026 16:50–19:25 (UTC−8)".
  const spanTitle = (start, end, offset, reference) => start && known(offset)
    ? `On ${reference ? `${reference}'s` : "the raid's"} clock: ${asWritten(start, end)} (${utc(offset)})` : null;

  // Whose clock the raid's own times (its fights, deaths, loot) are on, and how it compares with the reader's:
  // "Linar's clock (UTC−8, 3 hours behind yours)".
  function clock(reference, offset, at) {
    const name = `${reference}'s clock`;
    if (!known(offset)) return name;
    const mine = -(at ? instant(at, offset) : new Date()).getTimezoneOffset();
    const apart = offset - mine;
    const hours = Math.abs(apart) / 60;
    const how = apart === 0 ? 'the same as yours'
      : `${Number.isInteger(hours) ? hours : hours.toFixed(2).replace(/0$/, '')} ${hours === 1 ? 'hour' : 'hours'} ` +
        `${apart < 0 ? 'behind' : 'ahead of'} yours`;
    return `${name} (${utc(offset)}, ${how})`;
  }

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

  // Older loot.json files include trash in the notice. Match LootLedger.View using the full groups, not the
  // reader's visible ones. A key or rune assigned to a corpse by timing alone still needs checking.
  function unlootedAwards(loot, isRune, isKey) {
    if (!loot.notLooted?.length) return loot.notLooted ?? null;
    const trash = new Set();
    for (const group of loot.groups) {
      if (group.place !== 'Corpse') continue;
      for (const a of group.items) {
        if (a.source || !(isRune(a.item) || isKey(a.item))) trash.add(a.id);
      }
    }
    return loot.notLooted.filter((n) => !trash.has(n.id));
  }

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

  // ---------- Sending a clip to a raid (raid.html, and raids.html once it has started one) ----------

  const MAX_BYTES = 25 * 1024 * 1024;
  const aborted = () => Object.assign(new Error('Cancelled. Nothing was added to this raid.'), { aborted: true });

  function put(url, file, progress, signal) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('PUT', url);
      request.setRequestHeader('x-ms-blob-type', 'BlockBlob');
      request.setRequestHeader('Content-Type', 'application/zip');
      request.upload.onprogress = (e) => e.lengthComputable && progress(e.loaded / e.total);
      request.onload = () => request.status >= 200 && request.status < 300 ? resolve()
        : reject(new Error(`The upload failed (${request.status}). Try again.`));
      request.onerror = () => reject(new Error("The upload didn't get through. Check your connection and try again."));
      request.onabort = () => reject(aborted());
      signal?.addEventListener('abort', () => request.abort(), { once: true });
      request.send(file);
    });
  }

  // Sends a clip to a raid: a ticket from the server, the zip straight to storage, then the server checks it.
  // progress(part) gets 0..1 while the zip goes up, checking() once it's there. Aborting the signal stops it before the
  // server is told it's there. The ticket asks with this computer's time zone (the server works out the raid clock's from
  // the senders'), as it was when the clip's raid began if `at` gives that ('yyyy-MM-dd HH:mm:ss' on this computer's
  // clock), so a raid sent after a daylight saving change still gets its own. A log someone else sent (own false: not
  // written on this computer, send.js) was on their computer's clock, whose zone isn't known, so none is given for it.
  async function upload(raid, file, { name, fileName, at = null, own = true, progress = () => {}, checking = () => {},
    signal = null }) {
    if (file.size > MAX_BYTES) throw new Error('That clip is over 25 MB, more than a raid page takes.');
    const uploads = `raids/${encodeURIComponent(raid)}/uploads`;
    const local = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d/.test(at ?? '')
      ? new Date(Number(at.slice(0, 4)), Number(at.slice(5, 7)) - 1, Number(at.slice(8, 10)), Number(at.slice(11, 13)),
        Number(at.slice(14, 16)))
      : new Date();
    const ticket = await api('POST', uploads, { name, fileName, size: file.size,
      utcOffset: own === false ? null : -local.getTimezoneOffset() });
    if (signal?.aborted) throw aborted();
    await put(ticket.url, file, progress, signal);
    if (signal?.aborted) throw aborted();
    checking();
    await api('POST', `${uploads}/${encodeURIComponent(ticket.id)}/confirm`, {});
  }

  window.ForgeRaidsUi = { config, el, api, store, raidLink, editLink, when, span, spanTitle, clock, created, count, size, STATUS,
    copy, upload, unlootedAwards };
})();
