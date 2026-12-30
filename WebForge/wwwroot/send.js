// "Send my raid log": cuts one raid out of a raider's EverQuest logs into a small zip, exactly as the Windows clipper
// does. Forge's engine (Bridge.Send.cs) does the work in its own worker (worker.js + send-worker.js); this file is the
// page around it. It also switches the page between its two paths: sending a log, and merging logs (app.js).
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const isLog = (name) => /^eqlog_.*\.txt$/i.test(name);
  const STALE = /NotReadable|could not be read|\bEIO\b/i;
  const RAIDS = 9;
  const LOGS = 8;
  const REMEMBERED = 3;
  const CHANGED = 'changed after it was chosen, because EverQuest is still writing to it. Choose it again, or use ' +
    'Choose your EverQuest folder, which reads new lines by itself.';

  const state = {
    items: [],          // every chosen file, in order: { file, origin, install, named, reopen, path }
    logs: [],           // the logs the engine lists (Bridge SendEntry), most recently written first
    refused: [],        // chosen files that aren't listed, and why (Bridge LeftOut)
    identities: {},     // log id -> { character, server } given for renamed logs, so a restarted engine can be told again
    main: null,         // the chosen character's log
    raids: [],
    part: null,         // the chosen character's lines for the raid
    checks: new Map(),  // other log id -> why it isn't in the zip, or code 'boxed'
    smaller: new Map(), // other log id -> why it isn't in the zip although it's boxed (another copy has more)
    boxed: [],          // boxed characters' parts, one per character
    unticked: new Set(),
    clip: null,         // the saved zip: { name, size, parts, bytes, lastModified }
    download: null
  };

  // ---------- Formatting (times are the log's own clock, kept as text) ----------

  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (n) => String(n).padStart(2, '0');
  const wall = (text) => {
    const [date, time] = text.split(' ');
    const [y, mo, d] = date.split('-').map(Number);
    const [h, mi, s] = time.split(':').map(Number);
    return Date.UTC(y, mo - 1, d, h, mi, s || 0);
  };
  const clock = (text) => { const d = new Date(wall(text)); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
  const day = (text) => {
    const d = new Date(wall(text));
    const year = d.getUTCFullYear() === new Date().getFullYear() ? '' : ` ${d.getUTCFullYear()}`;
    return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}${year}`;
  };
  const length = (ms) => `${Math.floor(ms / 3600000)}h ${pad(Math.floor(ms / 60000) % 60)}m`;
  const count = (n) => n.toLocaleString('en-US');
  const size = (bytes) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  // When a file was last written: the engine compares it with the log's own times, which are this computer's wall clock.
  const times = (file) => ({
    modified: file.lastModified,
    written: file.lastModified - new Date(file.lastModified).getTimezoneOffset() * 60000
  });

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'class') node.className = value;
      else if (key === 'value') node.value = value;
      else node.setAttribute(key, value);
    }
    for (const child of children) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  const VIEW = `
    <section class="card" id="send-logs">
      <h2><span class="badge">1</span> Find your logs</h2>
      <div class="actions">
        <button type="button" id="send-folder" class="primary">Choose your EverQuest folder</button>
        <button type="button" id="send-files">Choose log files</button>
        <button type="button" id="send-start-over" hidden>Start over</button>
        <input type="file" id="send-pick-files" multiple accept=".txt,.log,.gz,.zip" hidden>
        <input type="file" id="send-pick-folder" webkitdirectory hidden>
      </div>
      <div id="send-drop" class="drop" tabindex="-1">…or drop your EverQuest folder, Logs folder or log files here</div>
      <p class="hint">Your EverQuest folder is usually
        <code>C:\\Users\\Public\\Daybreak Game Company\\Installed Games\\EverQuest</code>.
        It holds <code>eqgame.exe</code> and a <code>Logs</code> folder. On Steam it's under <code>Program Files</code>,
        which Edge and Chrome won't open as a folder: drag the log files here instead. While EverQuest is running,
        use the folder or drag the files, because chosen files can't be read again once EverQuest writes to them.
        Box from more than one EverQuest folder? Choose or drop each one: every choice adds to the list.
        No logs yet? Type <code>/log on</code> in game.</p>
    </section>

    <div id="send-working" class="progress" role="status" hidden>
      <progress></progress>
      <span></span>
      <button type="button" id="send-cancel">Cancel</button>
    </div>
    <p id="send-status" class="notice" role="status" hidden></p>

    <section class="card" id="send-character" hidden>
      <h2><span class="badge">2</span> Pick your character</h2>
      <p class="hint">The character you raided on. Logs of characters you boxed are found by themselves in step 4.</p>
      <ul id="send-list" class="choices"></ul>
      <button type="button" id="send-more-logs" class="link" hidden></button>
      <form id="send-identity" class="identity" hidden>
        <p id="send-identity-question"></p>
        <label>Character <input id="send-identity-name" autocomplete="off" spellcheck="false" required maxlength="24"></label>
        <label>Server <input id="send-identity-server" value="teek" autocomplete="off" spellcheck="false" required maxlength="32"></label>
        <button type="submit" class="primary">Use this log</button>
        <p id="send-identity-hint" class="hint" hidden></p>
      </form>
    </section>

    <section class="card" id="send-raid" hidden>
      <h2><span class="badge">3</span> Pick the raid</h2>
      <p id="send-raid-note" class="hint" hidden></p>
      <ul id="send-raids" class="choices"></ul>
      <button type="button" id="send-more-raids" class="link" hidden></button>
    </section>

    <section class="card" id="send-save" hidden>
      <h2><span class="badge">4</span> Save and send</h2>
      <p id="send-summary"></p>
      <div id="send-boxed" hidden>
        <p>These characters were fighting in this raid too, so they're probably ones you boxed. Their logs go in the
          same zip. Untick any that someone else played: that player should send their own log.</p>
        <ul id="send-boxed-list" class="checks"></ul>
      </div>
      <details id="send-left-out" hidden>
        <summary></summary>
        <ul id="send-left-out-list" class="left-out"></ul>
      </details>
      <div class="actions">
        <button type="button" id="send-deliver" class="primary" hidden></button>
      </div>
      <div id="send-result" hidden>
        <p id="send-result-file" class="saved"></p>
        <ul id="send-result-parts" class="plain"></ul>
        <div id="send-result-next"></div>
        <div class="actions">
          <button type="button" id="send-to-merge">Add it to Merge logs</button>
        </div>
      </div>
    </section>

    <section class="card">
      <h2>What goes in the zip</h2>
      <div class="columns">
        <ul class="kept">
          <li>Combat: hits, misses, heals and deaths</li>
          <li>Spell casts</li>
          <li>Zoning, plus your raid join and leave messages</li>
          <li>Loot: rolls and who won them, items looted or handed out, <code>/random</code> results, and the chest and
            boss kill announcements</li>
          <li>Pets answering <code>/pet leader</code> (“Fennix says, 'My leader is Orlen.'”), so the parser knows whose
            pet it is</li>
          <li>Only from 10 minutes before the raid to 5 minutes after, plus the last zone you entered</li>
        </ul>
        <ul class="never">
          <li>Tells, says and shouts (apart from that exact pet sentence)</li>
          <li>Emotes typed with <code>/em</code></li>
          <li>Guild, group, raid and chat channel messages</li>
          <li>OOC and auction</li>
          <li>Anything else in your log</li>
        </ul>
      </div>
      <h2>How you can check</h2>
      <ul class="plain">
        <li>Your files are read by your own browser. This page tells the browser to block it from sending anything
          anywhere (the <code>Content-Security-Policy</code> line at the top of the page source). Once the page has
          loaded, it even works with your internet turned off.</li>
        <li>Lines are copied exactly as your log wrote them. Open the zip and read them before you send it.</li>
        <li>It runs the same code as EQ Log Forge's Windows clipper, so it keeps the same lines.</li>
      </ul>
    </section>`;

  function status(message, error = false) {
    const box = $('send-status');
    box.hidden = !message;
    box.textContent = message ?? '';
    box.classList.toggle('error', error);
    box.setAttribute('role', error ? 'alert' : 'status');
  }

  function working(text, done = 0, total = 0) {
    const box = $('send-working');
    box.hidden = text === null;
    if (text === null) return;
    const bar = box.querySelector('progress');
    if (total > 0) {
      bar.max = total;
      bar.value = Math.min(done, total);
    } else {
      bar.removeAttribute('value');
    }
    box.querySelector('span').textContent = text;
  }

  // Steps after the given one are hidden. Progress and messages follow the last step shown.
  function show(step) {
    const steps = ['send-logs', 'send-character', 'send-raid', 'send-save'];
    steps.forEach((id, i) => { if (i > 0) $(id).hidden = i + 1 > step; });
    const last = $(steps[step - 1]);
    last.after($('send-working'), $('send-status'));
    if (step > 1) last.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // Controls lock while the engine works; Cancel stays available. Work can start more work, so they unlock when the
  // last piece ends.
  let depth = 0;
  async function busy(work) {
    if (depth++ === 0) lock(true);
    try {
      await work();
    } catch (error) {
      if (!error.cancelled) {
        console.error(error);
        status(error.message || String(error), true);
      }
    } finally {
      if (--depth === 0) {
        working(null);
        lock(false);
      }
    }
  }

  function lock(on) {
    const view = $('send-view');
    view.classList.toggle('busy', on);
    view.querySelectorAll('button, input').forEach((control) => { if (control.id !== 'send-cancel') control.disabled = on; });
  }

  function choose(list, button) {
    list.querySelectorAll('button').forEach((b) => b.classList.toggle('chosen', b === button));
  }

  // ---------- The engine (its own worker, so merging and sending never wait on each other) ----------

  let worker = null;
  let ready = null;
  let stopReady = null;
  let engines = 0;
  const pending = new Map();
  let next = 0;
  const cancelled = () => Object.assign(new Error('Cancelled.'), { cancelled: true });

  function startEngine() {
    engines++;
    worker = new Worker('worker.js', { type: 'module' });
    ready = new Promise((resolve, reject) => {
      stopReady = reject;
      worker.onmessage = ({ data }) => {
        if ('ready' in data) {
          if (data.ready) resolve();
          else reject(new Error(`The engine couldn't start: ${data.error}`));
          return;
        }
        const request = pending.get(data.id);
        if (!request) return;
        pending.delete(data.id);
        if ('error' in data) {
          const raw = String(data.error);
          request.reject(Object.assign(new Error(raw.split('\n')[0].trim()), { raw }));
        } else {
          request.resolve(data.result);
        }
      };
      worker.onerror = (event) => {
        event.preventDefault();
        const error = new Error("The engine stopped. Use a current Edge, Chrome or Firefox, then reload the page.");
        reject(error);
        for (const request of pending.values()) request.reject(error);
        pending.clear();
      };
    });
    ready.catch(() => {});
  }

  // Everything waiting on the engine, including for it to start, ends as cancelled.
  function stopEngine() {
    worker.terminate();
    const stopped = cancelled();
    stopReady(stopped);
    for (const request of pending.values()) request.reject(stopped);
    pending.clear();
  }

  async function call(command, args = {}) {
    await ready;
    return new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, command, ...args });
    });
  }

  // ---------- Files EverQuest is still writing ----------

  // A file reached through a folder (or dropped) can be read again, so one EverQuest has written to since is swapped
  // for its new contents before each read. Returns how many changed.
  async function refresh() {
    let changed = 0;
    for (const item of state.items) {
      if (!item.path || !item.reopen) continue;
      let file;
      try {
        file = await item.reopen();
      } catch {
        continue;
      }
      if (file.size === item.file.size && file.lastModified === item.file.lastModified) continue;
      item.file = file;
      state.logs = await call('sendRefresh', { path: item.path, file, ...times(file) });
      changed++;
    }
    return changed;
  }

  // Runs a read, first refreshing files that changed. A file chosen with the file picker can't be read again once
  // EverQuest writes to it; the error then names it.
  async function fresh(work) {
    await refresh();
    for (let attempt = 1; ; attempt++) {
      try {
        return await work();
      } catch (error) {
        if (!STALE.test(error.raw ?? '')) throw error;
        if (attempt < 5 && await refresh() > 0) continue;
        const changed = [];
        for (const item of state.items.filter((i) => i.path && !i.reopen)) {
          try {
            await item.file.slice(0, 1).arrayBuffer();
          } catch {
            changed.push(item.file.name);
          }
        }
        throw Object.assign(new Error(changed.length
          ? changed.map((name) => `${name} ${CHANGED}`).join(' ')
          : `A log ${CHANGED}`), { stale: true });
      }
    }
  }

  // ---------- Getting files (as the web clipper does) ----------

  // Folders: the EverQuest folder, its Logs folder, or a folder holding several installs. Works on both
  // FileSystemDirectoryHandle (folder picker) and dropped folders (wrapped by fromEntry). Only EverQuest's own log
  // names count, as in the Windows clipper's search.
  async function folderLogs(dir) {
    const items = [];
    const children = async (folder) => {
      const list = [];
      for await (const entry of folder.values()) list.push(entry);
      return list;
    };
    const take = async (entries, install, prefix) => {
      for (const entry of entries) {
        if (entry.kind === 'file' && isLog(entry.name)) {
          items.push({ file: await entry.getFile(), origin: `${prefix}/${entry.name}`, install, named: true,
            reopen: () => entry.getFile() });
        }
      }
    };
    const top = await children(dir);
    const own = dir.name.toLowerCase() === 'logs' ? '' : dir.name;
    await take(top, own, dir.name);
    const logs = top.find((e) => e.kind === 'directory' && e.name.toLowerCase() === 'logs');
    if (logs) await take(await children(logs), dir.name, `${dir.name}/${logs.name}`);
    if (items.length === 0) {
      for (const install of top.filter((e) => e.kind === 'directory')) {
        const inner = (await children(install)).find((e) => e.kind === 'directory' && e.name.toLowerCase() === 'logs');
        if (inner) await take(await children(inner), install.name, `${dir.name}/${install.name}/${inner.name}`);
      }
    }
    return items;
  }

  function fromEntry(entry) {
    return {
      name: entry.name,
      kind: entry.isDirectory ? 'directory' : 'file',
      getFile: () => new Promise((resolve, reject) => entry.file(resolve, reject)),
      async *values() {
        const reader = entry.createReader();
        for (;;) {
          const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
          if (batch.length === 0) return;
          for (const child of batch) yield fromEntry(child);
        }
      }
    };
  }

  // Firefox and Safari: a folder chosen with <input webkitdirectory> arrives as a flat list of every file in it.
  function flatFolderLogs(files) {
    const items = [];
    for (const file of files) {
      const parts = (file.webkitRelativePath || file.name).split('/');
      const name = parts[parts.length - 1];
      if (!isLog(name)) continue;
      const parent = parts.length >= 2 ? parts[parts.length - 2] : '';
      const item = { file, origin: parts.join('/'), named: true, reopen: null };
      if (parts.length === 2) items.push({ ...item, install: parts[0] });
      else if (parent.toLowerCase() === 'logs' && parts.length <= 4) items.push({ ...item, install: parts[parts.length - 3] });
    }
    return items;
  }

  const fileItem = (file, reopen = null) => ({ file, origin: file.name, install: '', named: false, reopen });

  // ---------- Remembering folders (Edge and Chrome keep the handles in this browser only, shared with the old
  // clipper page on the same site) ----------

  function database() {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('eq-log-clipper', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('folders');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
  }

  function stored(db, key) {
    return new Promise((resolve) => {
      const get = db.transaction('folders').objectStore('folders').get(key);
      get.onsuccess = () => resolve(get.result ?? null);
      get.onerror = () => resolve(null);
    });
  }

  // Most recent first. Earlier versions of the clipper kept a single folder under 'everquest'.
  async function recall() {
    try {
      const db = await database();
      const recent = await stored(db, 'recent');
      if (recent) return recent;
      const single = await stored(db, 'everquest');
      return single ? [single] : [];
    } catch {
      return [];
    }
  }

  async function remember(handle) {
    try {
      const recent = [handle];
      for (const other of await recall()) {
        if (recent.length < REMEMBERED && !await other.isSameEntry(handle)) recent.push(other);
      }
      const db = await database();
      const store = db.transaction('folders', 'readwrite').objectStore('folders');
      store.put(recent, 'recent');
      store.delete('everquest');
    } catch {
      // Remembering is a convenience only.
    }
  }

  // One button per remembered folder, so each permission prompt comes from its own click.
  async function showRemembered() {
    document.querySelectorAll('#send-view .reuse').forEach((button) => button.remove());
    let after = $('send-folder');
    for (const handle of await recall()) {
      const button = el('button', { type: 'button', class: 'reuse' }, `Use ${handle.name} again`);
      button.disabled = depth > 0;
      button.addEventListener('click', () => busy(async () => {
        let allowed = await handle.queryPermission({ mode: 'read' });
        if (allowed !== 'granted') allowed = await handle.requestPermission({ mode: 'read' });
        if (allowed !== 'granted') throw new Error(`The browser didn't allow reading ${handle.name}. Choose the folder again.`);
        await remember(handle);
        await add(await folderLogs(handle));
        await showRemembered();
      }));
      after.after(button);
      after = button;
    }
  }

  // ---------- Step 1 and 2: logs and the character ----------

  // Each choice adds to the list, so characters boxed from different EverQuest folders can share one zip. The same log
  // chosen twice keeps the copy written last.
  async function add(items) {
    status(null);
    const before = state.refused.length;
    let kept = 0;
    for (const [i, item] of items.entries()) {
      working(items.length === 1 ? `Reading ${item.file.name}…` : `Reading your logs: ${i + 1} of ${items.length}…`,
        i, items.length);
      const result = await call('sendAdd', { file: item.file, origin: item.origin, install: item.install,
        named: item.named, ...times(item.file) });
      for (const old of result.unused) for (const other of state.items) if (other.path === old) other.path = null;
      item.path = result.path;
      state.items.push(item);
      state.logs = result.logs;
      state.refused = result.refused;
      kept += result.kept;
    }
    const notes = state.refused.slice(before).map((out) => out.code === 'older'
      ? `Left out the copy of ${out.label} just chosen: the one already listed was written more recently.`
      : `${out.label}: ${out.text}`);
    labelPickers();
    if (kept > 0) showLogs();
    const older = state.refused.slice(before).some((out) => out.code === 'older');
    if (kept === 0 && !older) {
      notes.push('No EverQuest logs there. Choose the EverQuest folder (the one with eqgame.exe in it) or its Logs ' +
        'folder, or pick the log files themselves. No logs yet? Type /log on in game.');
    }
    status(notes.join(' ') || null, kept === 0 && !older);
  }

  function labelPickers() {
    const any = state.items.length > 0;
    $('send-folder').textContent = any ? 'Add another EverQuest folder' : 'Choose your EverQuest folder';
    $('send-files').textContent = any ? 'Add log files' : 'Choose log files';
    $('send-start-over').hidden = !any;
  }

  const installs = () => new Set(state.logs.map((log) => log.install)).size;
  const where = (log) => log.label + (installs() > 1 && log.install ? `  ·  in ${log.install}` : '');
  const logOf = (id) => state.logs.find((log) => log.id === id);

  function showLogs() {
    state.main = null;
    logLimit = LOGS;
    $('send-identity').hidden = true;
    renderLogs();
    show(2);
  }

  // No log opens by itself, even when there's only one: reading a big log takes a while. The ones written most recently
  // come first, and older ones wait behind a button.
  let logLimit = LOGS;
  function renderLogs() {
    const list = $('send-list');
    list.replaceChildren();
    const chosen = state.logs.findIndex((log) => log.id === state.main?.id);
    const shown = Math.max(logLimit, chosen + 1);
    for (const log of state.logs.slice(0, shown)) {
      const button = el('button', { type: 'button', 'data-id': log.id },
        el('span', { class: 'title' }, log.needsIdentity ? 'Renamed log' : log.character,
          log.needsIdentity ? null : el('span', { class: 'tag' }, `  ${log.server}`)),
        el('span', { class: 'side' }, `${day(log.written)}, ${clock(log.written)}` + (log.size ? ` · ${size(log.size)}` : '')),
        el('span', { class: 'detail' }, where(log)));
      if (log.id === state.main?.id) button.classList.add('chosen');
      button.addEventListener('click', () => {
        choose(list, button);
        pickLog(log.id);
      });
      list.append(el('li', {}, button));
    }
    const more = $('send-more-logs');
    more.hidden = state.logs.length <= shown;
    more.textContent = `Show ${state.logs.length - shown} older`;
    more.onclick = () => {
      logLimit = state.logs.length;
      renderLogs();
    };
  }

  function defaultServer() {
    return state.logs.find((log) => !log.needsIdentity)?.server ?? 'teek';
  }

  function pickLog(id) {
    const log = logOf(id);
    if (!log.needsIdentity) {
      $('send-identity').hidden = true;
      busy(() => findRaids(id));
      return;
    }
    show(2);
    const form = $('send-identity');
    const name = $('send-identity-name');
    const hint = $('send-identity-hint');
    form.hidden = false;
    $('send-identity-question').textContent = `Which character wrote ${log.label}?`;
    name.value = '';
    $('send-identity-server').value = defaultServer();
    hint.hidden = true;
    form.onsubmit = (event) => {
      event.preventDefault();
      busy(async () => {
        await identify(id, name.value, $('send-identity-server').value);
        renderLogs();
        await findRaids(id);
      });
    };
    // Other logs written around the same time can tell who recorded it.
    busy(async () => {
      working(`Looking at who recorded ${log.label}…`);
      const hints = await fresh(() => call('sendSuggest', { log: id }));
      if (hints.length && !name.value) {
        name.value = hints[0].character;
        hint.textContent = `It looks like ${hints[0].character}'s: ${count(hints[0].matches)} of its own actions ` +
          '("You hit…") match what other logs saw.';
        hint.hidden = false;
      }
    }).then(() => name.focus());
  }

  async function identify(id, character, server) {
    state.logs = await call('sendIdentify', { log: id, character, server });
    state.identities[id] = { character: character.trim(), server: server.trim() };
  }

  // ---------- Step 3: the raid ----------

  async function findRaids(id) {
    const log = logOf(id);
    state.main = log;
    state.raids = [];
    show(3);
    $('send-raids').replaceChildren();
    $('send-raid-note').hidden = true;
    $('send-more-raids').hidden = true;
    status(null);
    working(`Looking for raids in ${log.size ? `${size(log.size)} of ` : ''}${log.character}'s log…`);
    const sessions = await fresh(() => call('sendRaids', { log: id }));
    let raids = sessions.filter((s) => s.likelyRaid);
    if (raids.length === 0 && sessions.length > 0) {
      raids = sessions;
      $('send-raid-note').textContent = 'No raid joins found, so these are your recent combat sessions.';
      $('send-raid-note').hidden = false;
    }
    if (raids.length === 0) throw new Error(`No combat found in ${log.label}.`);
    state.raids = raids;
    listRaids(RAIDS);
  }

  function listRaids(limit) {
    const list = $('send-raids');
    list.replaceChildren();
    for (const raid of state.raids.slice(0, limit)) {
      const extra = raid.rejoins > 0 ? ` · ${raid.rejoins} ${raid.rejoins === 1 ? 'rejoin' : 'rejoins'}` : '';
      const button = el('button', { type: 'button' },
        el('span', { class: 'title' }, `${day(raid.start)}  ·  ${clock(raid.start)} – ${clock(raid.end)}`),
        el('span', { class: 'side' }, `${length(wall(raid.end) - wall(raid.start))} · ${raid.kind}${extra}`));
      button.addEventListener('click', () => {
        choose(list, button);
        busy(() => clipRaid(raid));
      });
      list.append(el('li', {}, button));
    }
    const more = $('send-more-raids');
    more.hidden = state.raids.length <= limit;
    more.textContent = `Show ${state.raids.length - limit} older`;
    more.onclick = () => listRaids(state.raids.length);
  }

  // ---------- Step 4: the raid's lines, boxed characters, and why the other logs aren't in the zip ----------

  async function clipRaid(raid) {
    show(4);
    for (const id of ['send-boxed', 'send-left-out', 'send-deliver', 'send-result']) $(id).hidden = true;
    $('send-summary').textContent = '';
    status(null);
    Object.assign(state, { part: null, checks: new Map(), smaller: new Map(), boxed: [], unticked: new Set(), clip: null });
    const main = state.main;
    working('Copying the raid…');
    const part = await fresh(() => call('sendClip', { log: main.id, start: raid.start, end: raid.end }));
    state.part = part;
    $('send-summary').textContent = `${main.character}: ${count(part.kept)} lines from this raid, ` +
      `${clock(part.first)} – ${clock(part.last)}. Chat and everything else stay out.`;
    const screened = await call('sendScreen');
    for (const out of screened.leftOut) state.checks.set(out.id, out);
    const total = screened.check.length;
    for (const [i, id] of screened.check.entries()) {
      working(`Checking ${total} other character ${total === 1 ? 'log' : 'logs'} for the same raid: ` +
        `${logOf(id).character}…`, i, total);
      state.checks.set(id, await check(id));
    }
    await boxedChanged();
    $('send-deliver').hidden = false;
  }

  async function check(id) {
    try {
      return await fresh(() => call('sendCheck', { log: id }));
    } catch (error) {
      if (!error.stale) throw error;
      const log = logOf(id);
      return { id, label: log.label, character: log.character, code: 'changed', text: `It ${CHANGED}` };
    }
  }

  // The engine keeps one log per boxed character: the copy with most of the raid.
  async function boxedChanged() {
    const found = await call('sendBoxed');
    state.boxed = found.boxed;
    state.smaller = new Map(found.leftOut.map((out) => [out.id, out]));
    renderBoxed();
    renderLeftOut();
  }

  function renderBoxed() {
    $('send-boxed-list').replaceChildren(...state.boxed.map((part) => {
      const box = el('input', { type: 'checkbox', 'data-character': part.character });
      box.checked = !state.unticked.has(part.character.toLowerCase());
      box.addEventListener('change', () => {
        if (box.checked) state.unticked.delete(part.character.toLowerCase());
        else state.unticked.add(part.character.toLowerCase());
        $('send-result').hidden = true;
        renderLeftOut();
      });
      return el('li', {}, el('label', {}, box, el('span', {}, el('strong', {}, part.character),
        el('span', { class: 'detail' }, `  ${count(part.combat)} combat lines · ${part.label}`))));
    }));
    $('send-boxed').hidden = state.boxed.length === 0;
  }

  // Every chosen log or file that isn't in the zip and why: first what the raider did or should look at, then the rest by
  // reason. Files that aren't logs at all come last.
  const ORDER = ['unticked', 'changed', 'unreadable', 'renamed', 'smallercopy', 'littlecombat', 'nolines', 'samecharacter',
    'notwrittensince', 'otherserver'];
  const NOTICE = ['unticked', 'changed', 'unreadable'];
  function leftOut() {
    const list = [];
    for (const log of state.logs) {
      if (log.id === state.main.id) continue;
      const out = state.smaller.get(log.id) ?? state.checks.get(log.id);
      if (!out) continue;
      if (out.code !== 'boxed') list.push(out);
      else if (state.unticked.has(log.character.toLowerCase())) {
        list.push({ ...out, code: 'unticked', text: `You unticked ${log.character} above. If someone else played ` +
          `${log.character}, they should send their own log.` });
      }
    }
    const rank = (out) => ORDER.indexOf(out.code) >>> 0;
    list.sort((a, b) => rank(a) - rank(b));
    return [...list, ...state.refused];
  }

  function renderLeftOut() {
    const entries = leftOut();
    $('send-left-out-list').replaceChildren(...entries.map((out) => {
      const log = out.id ? logOf(out.id) : null;
      const named = out.character && out.code !== 'renamed';
      return el('li', { class: out.code, 'data-code': out.code },
        el('div', {}, el('strong', {}, named ? out.character : out.label),
          named ? el('span', { class: 'detail' }, `  ${log ? where(log) : out.label}`)
            : log && installs() > 1 && log.install ? el('span', { class: 'detail' }, `  in ${log.install}`) : null),
        el('p', {}, out.text));
    }));
    const box = $('send-left-out');
    box.hidden = entries.length === 0;
    box.querySelector('summary').textContent = entries.length === 1 ? "Why 1 other file you chose isn't in the zip"
      : `Why ${entries.length} other files you chose aren't in the zip`;
    if (entries.length <= 3 || entries.some((out) => NOTICE.includes(out.code))) box.open = true;
  }

  // ---------- Where the zip goes ----------

  // The zip is made the same way whatever happens to it next, and a destination takes it from there. For now the only
  // one saves it to this computer. Shared raid pages can bring one that uploads it instead, with the same members, and
  // nothing else here has to change.
  const saveToComputer = {
    button: 'Save zip',
    doing: 'Saving the zip…',
    // Returns what to tell the raider: a sentence, then page content for what to do next.
    async deliver(clip) {
      if (state.download) URL.revokeObjectURL(state.download);
      state.download = URL.createObjectURL(new Blob([clip.bytes], { type: 'application/zip' }));
      const link = (text) => el('a', { href: state.download, download: clip.name }, text);
      const now = document.body.appendChild(link(''));
      now.click();
      now.remove();
      const again = link('Download it again');
      again.id = 'send-again';
      return {
        done: `Saved ${clip.name} (${size(clip.size)}), usually to your Downloads folder.`,
        next: [
          el('p', {}, 'Send that file to whoever runs the parse, for example by dragging it into a Discord DM. Please ' +
            "don't unzip it or rename the logs inside: their names tell the parser whose log each one is."),
          el('p', {}, again)
        ]
      };
    }
  };
  const destination = saveToComputer;

  // The zip, made exactly as the Windows clipper makes it: the chosen character, then the boxed characters still ticked.
  async function makeClip() {
    const characters = state.boxed.map((part) => part.character)
      .filter((character) => !state.unticked.has(character.toLowerCase()));
    const clip = await call('sendSave', { characters: characters.join(',') });
    return { ...clip, lastModified: Date.now() };
  }

  async function deliver() {
    working(destination.doing);
    $('send-result').hidden = true;
    const clip = await makeClip();
    state.clip = clip;
    const told = await destination.deliver(clip);
    const parts = clip.parts;
    $('send-result-file').textContent = told.done +
      (parts.length > 1 ? ` It holds a separate log for each character: ${parts.map((p) => p.character).join(', ')}.` : '');
    $('send-result-parts').replaceChildren(...parts.map((part) => el('li', {},
      `${part.character}: kept ${count(part.kept)} of ${count(part.scanned)} lines between ` +
      `${clock(part.first)} and ${clock(part.last)}. Everything else was left out.`)));
    $('send-result-next').replaceChildren(...told.next);
    $('send-result').hidden = false;
  }

  function toMerge() {
    const clip = state.clip;
    const file = new File([clip.bytes], clip.name, { type: 'application/zip', lastModified: clip.lastModified });
    go('merge');
    window.ForgeViews.merge.add([file]);
  }

  // ---------- Starting over and cancelling ----------

  function reset() {
    if (state.download) URL.revokeObjectURL(state.download);
    Object.assign(state, { items: [], logs: [], refused: [], identities: {}, main: null, raids: [], part: null,
      checks: new Map(), smaller: new Map(), boxed: [], unticked: new Set(), clip: null, download: null });
  }

  function startOver() {
    stopEngine();
    startEngine();
    reset();
    $('send-list').replaceChildren();
    $('send-identity').hidden = true;
    status(null);
    show(1);
    labelPickers();
  }

  // The engine can't be interrupted mid-task, so Cancel replaces it and gives the new one the same files and answers.
  function cancel() {
    stopEngine();
    startEngine();
    busy(restore);
  }

  // What a restart gives the new engine, kept until it has all of it, so cancelling the restart too loses nothing.
  let restoring = null;

  async function restore() {
    restoring ??= { items: state.items, identities: state.identities };
    const { items, identities } = restoring;
    const engine = engines;
    // A restart that was itself cancelled stops here, instead of adding files to the engine that replaced its own.
    const current = () => { if (engine !== engines) throw cancelled(); };
    try {
      reset();
      state.identities = identities;
      working('Restarting…');
      const lost = [];
      for (const item of items) {
        if (item.reopen) item.file = await item.reopen().catch(() => item.file);
        current();
        try {
          const result = await call('sendAdd', { file: item.file, origin: item.origin, install: item.install,
            named: item.named, ...times(item.file) });
          current();
          for (const old of result.unused) for (const other of state.items) if (other.path === old) other.path = null;
          item.path = result.path;
          state.logs = result.logs;
          state.refused = result.refused;
        } catch (error) {
          if (error.cancelled) throw error;
          item.path = null;
          lost.push(item.file.name);
        }
        state.items.push(item);
      }
      for (const [id, known] of Object.entries(identities)) {
        if (logOf(id)?.needsIdentity) {
          const logs = await call('sendIdentify', { log: id, ...known });
          current();
          state.logs = logs;
        }
      }
      labelPickers();
      if (state.logs.length) showLogs();
      else show(1);
      status(lost.length === 0 ? 'Cancelled.' : `Cancelled. ${lost.join(', ')} couldn't be read again, so ` +
        `${lost.length === 1 ? "it isn't" : "they aren't"} listed any more.`, lost.length > 0);
    } finally {
      if (engine === engines) restoring = null;
    }
  }

  // ---------- The two paths: send a log (#send), or merge logs (app.js; the page opens on it) ----------

  const pathOf = () => location.hash === '#send' ? 'send' : 'merge';

  function go(path) {
    if (location.hash !== `#${path}`) location.hash = path;
    showPath();
  }

  function showPath() {
    const path = pathOf();
    document.body.dataset.path = path;
    $('send-view').hidden = path !== 'send';
    $('merge-view').hidden = path !== 'merge';
    for (const link of document.querySelectorAll('.path-choice')) {
      const chosen = link.getAttribute('href') === `#${path}`;
      link.classList.toggle('chosen', chosen);
      if (chosen) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (path === 'send' && !worker) startEngine();
  }

  // ---------- Start ----------

  function init() {
    window.ForgeViews = window.ForgeViews || {};
    window.ForgeViews.send = { go };
    const view = $('send-view');
    view.innerHTML = VIEW;

    const picker = typeof window.showDirectoryPicker === 'function';
    $('send-folder').addEventListener('click', () => {
      if (!picker) {
        $('send-pick-folder').click();
        return;
      }
      busy(async () => {
        let dir;
        try {
          dir = await window.showDirectoryPicker({ id: 'everquest', mode: 'read' });
        } catch (error) {
          if (error.name === 'AbortError') return;
          throw error;
        }
        await remember(dir);
        await showRemembered();
        await add(await folderLogs(dir));
      });
    });
    $('send-pick-folder').addEventListener('change', (event) => {
      const files = [...event.target.files];
      event.target.value = '';
      busy(() => add(flatFolderLogs(files)));
    });
    $('send-files').addEventListener('click', () => $('send-pick-files').click());
    $('send-pick-files').addEventListener('change', (event) => {
      const files = [...event.target.files];
      event.target.value = '';
      busy(() => add(files.map((file) => fileItem(file))));
    });
    $('send-start-over').addEventListener('click', startOver);
    $('send-cancel').addEventListener('click', cancel);
    $('send-deliver').textContent = destination.button;
    $('send-deliver').addEventListener('click', () => busy(deliver));
    $('send-to-merge').addEventListener('click', toMerge);

    const drop = $('send-drop');
    for (const name of ['dragenter', 'dragover']) {
      document.addEventListener(name, (event) => {
        if (pathOf() !== 'send' || ![...(event.dataTransfer?.types ?? [])].includes('Files')) return;
        event.preventDefault();
        drop.classList.add('over');
      });
    }
    document.addEventListener('dragleave', (event) => {
      if (event.relatedTarget === null) drop.classList.remove('over');
    });
    document.addEventListener('drop', (event) => {
      if (pathOf() !== 'send') return;
      event.preventDefault();
      drop.classList.remove('over');
      if (depth > 0) return;
      // Entries must be taken during the event; the list is emptied once it returns.
      const folders = [];
      const files = [];
      for (const item of event.dataTransfer.items) {
        if (item.kind !== 'file') continue;
        const entry = item.webkitGetAsEntry?.();
        const file = item.getAsFile();
        if (entry?.isDirectory) folders.push(fromEntry(entry));
        else if (entry?.isFile) files.push(fileItem(file, fromEntry(entry).getFile));
        else if (file) files.push(fileItem(file));
      }
      busy(async () => {
        const items = [];
        for (const folder of folders) items.push(...await folderLogs(folder));
        await add([...items, ...files]);
      });
    });

    window.addEventListener('hashchange', showPath);
    showPath();
    if (picker) showRemembered();
  }

  init();
})();
