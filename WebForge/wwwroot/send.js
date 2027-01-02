// "Send my raid log": cuts one raid out of a raider's EverQuest logs into a small zip, exactly as the Windows clipper
// does. Forge's engine (Bridge.Send.cs) does the work in its own worker (worker.js + send-worker.js); this file is the
// view around it. On the merge page (index.html) it saves the zip and switches the page between its two paths: sending
// a log, and merging logs (app.js). A shared raid page (raid.html, raid-send.js) mounts the same view with a destination
// that uploads the zip to that raid, and the raid's times to find the raider's raid by.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  // EverQuest's own logs, and the older parts of them a log archiver keeps (EQLogParser's, gzipped by default:
  // eqlog_Name_server_yyyyMMddHHmm_ssfff.txt.gz).
  const isLog = (name) => /^eqlog_.*\.txt(\.gz)?$/i.test(name);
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
    cut: null,          // the raid matched to the raid page, when the log's files begin or end inside it
    raid: null,         // the raid picked (Bridge RaidSession)
    part: null,         // the chosen character's lines for the raid
    checks: new Map(),  // other log id -> why it isn't in the zip, or code 'boxed'
    smaller: new Map(), // other log id -> why it isn't in the zip although it's boxed (another copy has more)
    boxed: [],          // boxed characters' parts, one per character
    unticked: new Set(),
    clip: null,         // the zip: { name, size, parts, bytes, characters, lastModified, own }
    download: null,
    delivering: false,  // the destination has the zip (an upload can be cancelled on its own)
    noWindow: false,    // the raids were listed while the raid page had no times yet
    others: new Map(),  // other raiders' logs of the raid, to send as their own (Bridge OtherRaider), by log id
    asks: new Map(),    // renamed logs to send as other raiders' once named: log id -> who probably recorded it, or null
    unpicked: new Set(), // other raiders' logs unticked
    sent: null,         // what the destination said once the chosen character's zip was delivered (once-only destinations)
    othersSent: new Map() // other raiders' logs delivered: log id -> their zip
  };

  // How the view was mounted (see mount below).
  let options = {};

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
  // How long a gap is in words: exact under an hour, else to the nearest 5 minutes.
  const gap = (minutes) => {
    const plural = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
    if (minutes < 60) return plural(minutes, 'minute');
    const rounded = Math.round(minutes / 5) * 5;
    return plural(Math.floor(rounded / 60), 'hour') + (rounded % 60 ? ` ${plural(rounded % 60, 'minute')}` : '');
  };
  const listing = (names) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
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

  const view = (o) => `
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
      <p class="hint" id="send-character-hint">The character you raided on. Logs of characters you boxed are found by
        themselves in step 4${o.others ? ', and so are logs other raiders sent you: each of those is sent as its own log'
          : ''}.</p>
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
      <p id="send-raid-cut" class="notice warn" role="status" hidden></p>
      <ul id="send-raids" class="choices"></ul>
      <button type="button" id="send-more-raids" class="link" hidden></button>
    </section>

    <section class="card" id="send-save" hidden>
      <h2><span class="badge">4</span> ${o.title}</h2>
      <p id="send-summary"></p>
      <div id="send-boxed" hidden>
        <p>These characters were fighting in this raid too, so they're probably ones you boxed. Their logs go in the
          same zip. Untick any that someone else played: that player should send their own log.</p>
        <ul id="send-boxed-list" class="checks"></ul>
      </div>
      <div id="send-others" hidden>
        <p>Other raiders' logs of this raid, each written on its own computer's clock. Each ticked one is sent as its
          own log, under its character's name, after yours. Untick any you'd rather not send.</p>
        <ul id="send-others-list" class="checks others"></ul>
      </div>
      <details id="send-left-out" hidden>
        <summary></summary>
        <ul id="send-left-out-list" class="left-out"></ul>
      </details>
      <div id="send-extra"></div>
      <div class="actions">
        <button type="button" id="send-deliver" class="primary" hidden></button>
      </div>
      <div id="send-result" hidden>
        <p id="send-result-file" class="saved"></p>
        <ul id="send-result-parts" class="plain"></ul>
        <div id="send-result-next"></div>
        ${o.merge ? `<div class="actions">
          <button type="button" id="send-to-merge">Add it to Merge logs</button>
          <button type="button" id="send-handoff">Send it to a raid page</button>
          <button type="button" id="send-start-raid">Start a raid page with it</button>
        </div>
        <form id="send-handoff-form" class="handoff" hidden>
          <label class="field">The raid page's link
            <input type="text" id="send-handoff-link" autocomplete="off" spellcheck="false"
              placeholder="https://…/raid.html#…"></label>
          <p id="send-handoff-error" role="alert" hidden></p>
          <button type="submit" class="primary">Open the raid page</button>
          <p class="hint">Paste the link your guild shared. The raid page opens here with this zip ready to send; nothing
            leaves your computer until you press Send there.</p>
        </form>` : ''}
      </div>
    </section>

    ${o.about === 'raid' ? `<details class="about" id="send-about">
      <summary>What goes in the zip, and how you can check</summary>
      ${KEPT}
      <h3>How you can check</h3>
      <ul class="plain">
        <li>Your files are read by your own browser. Only the zip goes to this raid's server, and only when you press
          Send; this page can't reach anywhere else (the <code>Content-Security-Policy</code> line at the top of the page
          source). The server keeps the same lines again, even if a whole log were sent.</li>
        <li>Lines are copied exactly as your log wrote them.</li>
        <li>It runs the same code as EQ Log Forge's Windows clipper, so it keeps the same lines.</li>
      </ul>
    </details>` : `<section class="card">
      <h2>What goes in the zip</h2>
      ${KEPT}
      <h2>How you can check</h2>
      <ul class="plain">
        <li>Your files are read by your own browser. This page tells the browser to block it from sending anything
          anywhere (the <code>Content-Security-Policy</code> line at the top of the page source). Once the page has
          loaded, it even works with your internet turned off.</li>
        <li>Lines are copied exactly as your log wrote them. Open the zip and read them before you send it.</li>
        <li>It runs the same code as EQ Log Forge's Windows clipper, so it keeps the same lines.</li>
      </ul>
    </section>`}`;

  const KEPT = `
      <div class="columns">
        <ul class="kept">
          <li>Combat: hits, misses, heals and deaths</li>
          <li>Spell casts</li>
          <li>Spell messages, exactly the game's text: a spell landing on someone (“Orlen is sanctified.”), on you, or
            wearing off you, and one of your own spells wearing off someone (“Your Mesmerize spell has worn off of a
            gnoll.”)</li>
          <li>Your own spells that did not take hold, and what blocked them (“Your Mammoth's Force Rk. III spell did not
            take hold on Nova. (Blocked by Arcane Distillect Effect.)”)</li>
          <li>Zoning, plus your raid and group join, leave and leader messages, and the game's note that you saved a raid
            dump (“Outputfile Complete: RaidRoster_…”)</li>
          <li>Your shared tasks being assigned, timed, ended or left (later expansions' raids are shared tasks)</li>
          <li>A raid event resetting (such as “As Miragul loses interest in you, the scene before you fades.”)</li>
          <li>Loot: rolls and who won them, items looted or handed out, <code>/random</code> results, and the chest and
            boss kill announcements</li>
          <li>The game's own messages about abilities (“Bob activates Shield Topple.”), interrupted spells, being knocked
            unconscious, taunts and mezzed mobs being woken (“A gnoll has been awakened by Bob.”)</li>
          <li>What mobs say, shout and emote, when your log shows the speaker as a mob (fighting the raid,
            for one) and never as a player. A raider charmed by a mob could pass for one if your log never shows them as a
            player</li>
          <li>Pets answering <code>/pet leader</code> (“Fennix says, 'My leader is Orlen.'”), so the parser knows whose
            pet it is</li>
          <li>Your pet telling you what it attacks (“Fennix told you, 'Attacking a gnoll Master.'”), when it fought that
            mob during the raid, so Forge can count the pet with you</li>
          <li>Only from 10 minutes before the raid to 5 minutes after, plus the last zone you entered</li>
        </ul>
        <ul class="never">
          <li>Tells, and players' says and shouts (apart from those exact pet sentences and a charmed raider as above)</li>
          <li>Emotes typed with <code>/em</code></li>
          <li>Guild, group, raid and chat channel messages</li>
          <li>OOC and auction</li>
          <li>Anything else in your log</li>
        </ul>
      </div>`;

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

  // A destination with its own lock (options.destination.lock(on), raid-start.js) locks and unlocks its #send-extra
  // settings itself; otherwise they go with the rest.
  function lock(on) {
    const view = $('send-view');
    const own = options.destination?.lock;
    const extra = $('send-extra');
    view.classList.toggle('busy', on);
    view.querySelectorAll('button, input').forEach((control) => {
      if (control.id !== 'send-cancel' && !(own && extra?.contains(control))) control.disabled = on || control.dataset.done === '1';
    });
    own?.(on);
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
    if (!worker) return;
    worker.terminate();
    const stopped = cancelled();
    stopReady(stopped);
    for (const request of pending.values()) request.reject(stopped);
    pending.clear();
  }

  async function call(command, args = {}) {
    if (!worker) startEngine();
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

  // Each choice adds to the list, so characters boxed from different EverQuest folders can share one zip. Files of a
  // character already listed add to its log (another install or computer, or an archive folder), unless they're copies
  // of it: then the fuller copy stays.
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
    const notes = state.refused.slice(before).map((out) => out.code === 'older' ? out.text : `${out.label}: ${out.text}`);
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

  const installs = () => new Set(state.logs.flatMap((log) => log.files.map((file) => file.install))).size;
  // A log's files, and the EverQuest folders they're in when the logs come from more than one.
  const where = (log) => {
    const shown = installs() > 1;
    const folders = new Set(log.files.map((file) => file.install));
    const one = folders.size === 1 && shown && log.install ? `  ·  in ${log.install}` : '';
    return listing(log.files.map((file) => file.label +
      (folders.size > 1 && shown && file.install ? ` in ${file.install}` : ''))) + one;
  };
  // A part of the zip or another raider's log: its file, or how many it came from.
  const fileOf = (x) => x.files.length > 1 ? `${x.files.length} files` : x.label;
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
          log.needsIdentity ? null : el('span', { class: 'tag' }, `  ${log.server}`),
          log.files.length > 1 ? el('span', { class: 'tag' }, ` · ${log.files.length} files`) : null),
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

  const same = (a, b) => a.start === b.start && a.end === b.end;

  async function findRaids(id) {
    const log = logOf(id);
    state.main = log;
    state.raids = [];
    state.noWindow = false;
    show(3);
    $('send-raids').replaceChildren();
    $('send-raid-note').hidden = true;
    $('send-raid-cut').hidden = true;
    $('send-more-raids').hidden = true;
    status(null);
    working(`Looking for raids in ${log.size ? `${size(log.size)} of ` : ''}${log.character}'s log…`);
    const sessions = await fresh(() => call('sendRaids', { log: id }));
    const notes = [];
    let raids = sessions.filter((s) => s.likelyRaid);
    if (raids.length === 0 && sessions.length > 0) {
      raids = sessions;
      notes.push('No raid joins found, so these are your recent combat sessions.');
    }
    if (raids.length === 0) throw new Error(`No combat found in ${log.label}.`);
    // On a raid page: the raid among these whose times line up with the page's.
    let match = null;
    if (options.window) {
      const page = options.window();
      state.noWindow = !page;
      if (!page) {
        notes.push(NO_WINDOW);
      } else {
        // This computer's UTC offset when the raid began, for a log written on it, whose clock is this computer's.
        const zone = Number.isInteger(page.utcOffset) ? page.utcOffset : null;
        const local = zone === null ? null : -new Date(wall(page.start) - zone * 60000).getTimezoneOffset();
        match = await call('sendMatch', { log: id, start: page.start, end: page.end, zone, local });
        const picked = match?.parts.length > 1 ? match.parts : match ? [match.session] : [];
        if (!picked.every((p) => raids.some((raid) => same(raid, p)))) {
          const listed = raids;
          raids = sessions.filter((s) => listed.includes(s) || picked.some((p) => same(s, p)));
        }
        // Logged out and back in during the raid: its parts as one, listed above the last of them.
        if (picked.length > 1) {
          const last = raids.findIndex((raid) => picked.some((p) => same(raid, p)));
          raids = [...raids.slice(0, last), { ...match.session, parts: picked }, ...raids.slice(last)];
        }
        notes.push(match ? matched(match, page) : `None of your raids lines up with this raid page's ${when(page)}, ` +
          'even allowing for another time zone. Pick the raid you were in.');
      }
    }
    $('send-raid-note').textContent = notes.join(' ');
    $('send-raid-note').hidden = notes.length === 0;
    $('send-raid-note').classList.toggle('matched', match !== null);
    // Shown while the raid it's about is the one picked.
    state.cut = match?.cut ? match.session : null;
    $('send-raid-cut').textContent = match?.cut ? cutNote(match.cut) : '';
    $('send-raid-cut').hidden = !match?.cut;
    state.raids = raids;
    const at = match ? raids.findIndex((raid) => same(raid, match.session)) : -1;
    listRaids(Math.max(RAIDS, at + 1));
    if (at >= 0) {
      choose($('send-raids'), $('send-raids').querySelectorAll('button')[at]);
      await clipRaid(raids[at]);
    }
  }

  // The raid page's times, on its reference character's clock.
  const when = (page) => `${day(page.start)}, ${clock(page.start)} – ${clock(page.end)}` +
    (page.reference ? ` on ${page.reference}'s clock` : '');

  const NO_WINDOW = 'This raid page has no raid time yet: the first clip sent to it sets it. Pick the raid you were in.';

  // The raid page got its times (a clip was merged, or its creator set them) after the raids were listed without them:
  // look again for the one that lines up, unless the raider has picked one already.
  function windowChanged() {
    const page = options.window?.();
    if (!state.noWindow || !page || $('send-raid').hidden) return;
    state.noWindow = false;
    if (depth > 0 || $('send-raids').querySelector('.chosen')) {
      const note = $('send-raid-note');
      note.textContent = note.textContent.replace(NO_WINDOW, `This raid page has its time now: ${when(page)}.`);
      return;
    }
    busy(() => findRaids(state.main.id));
  }

  // Why this raid was picked (Bridge SendMatched: hours to add to the raider's clock to read the page's; known when that's
  // the difference between this computer's time zone and the raid page's).
  function matched(match, page) {
    const s = match.session;
    const hours = Math.abs(match.hours);
    const span = `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
    const theirs = page.reference ? `${page.reference}'s` : 'the raid page\'s';
    const zone = match.hours === 0 ? ''
      : match.known ? ` (your computer's time zone is ${span} ${match.hours < 0 ? 'ahead of' : 'behind'} ${theirs}, so ` +
        `your log's times are ${span} ${match.hours < 0 ? 'later' : 'earlier'})`
      : ` (your log's times are ${span} ${match.hours > 0 ? 'earlier' : 'later'} than ${theirs}, as from another time zone)`;
    // Where the log itself stops or starts there, the warning below says so instead.
    const how = {
      whole: `lines up with this raid page's ${when(page)}${zone}`,
      start: `starts with this raid page's ${when(page)}${zone}` + (match.cut?.ends ? '' : ', and you left before it ended'),
      end: `ends with this raid page's ${when(page)}${zone}` + (match.cut?.begins ? '' : '; you joined after it began')
    }[match.fit] ?? `overlaps this raid page's ${when(page)}${zone} for ${length(match.overlap * 60000)}`;
    const parts = match.parts.map((p) => `${clock(p.start)} – ${clock(p.end)}`);
    const relogged = parts.length < 2 ? '' : ` You logged out and back in during it, so your log has it in ${parts.length} ` +
      `parts (${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}): they're sent together as one clip.`;
    return `Picked ${day(s.start)}, ${clock(s.start)} – ${clock(s.end)}: it ${how}.${relogged} Not the right raid? Pick another.`;
  }

  // The raid starts late or stops early because the log's files do (Bridge SendCut), not because the raider joined late
  // or left: the rest may be in another file. Times are on the raider's clock.
  const ELSEWHERE = "another EverQuest install or computer, or an archive folder if you use EQLogParser's log archiving";
  function cutNote(cut) {
    if (cut.begins && cut.ends) {
      return `Your log starts at ${clock(cut.begins)}, ${gap(cut.late)} after this raid began, and ends at ` +
        `${clock(cut.ends)}, ${gap(cut.early)} before it ended. If the rest is in other files — ${ELSEWHERE} — add ` +
        'those files too.';
    }
    return cut.ends
      ? `Your log ends at ${clock(cut.ends)}, ${gap(cut.early)} before this raid ended. If the rest is in another ` +
        `file — ${ELSEWHERE} — add that file too.`
      : `Your log starts at ${clock(cut.begins)}, ${gap(cut.late)} after this raid began. If the start is in another ` +
        `file — ${ELSEWHERE} — add that file too.`;
  }

  // The same for another raider's log (Bridge OtherRaider), on their clock as the rest of its row.
  function theirCut(cut) {
    const starts = cut.begins && `starts at ${clock(cut.begins)}, ${gap(cut.late)} after this raid began`;
    const ends = cut.ends && `ends at ${clock(cut.ends)}, ${gap(cut.early)} before ${starts ? 'it' : 'this raid'} ended`;
    return `Their log ${[starts, ends].filter(Boolean).join(', and ')}. If they have the rest in ` +
      `${starts && ends ? 'other files, add those' : 'another file, add it'} too.`;
  }

  function listRaids(limit) {
    const list = $('send-raids');
    list.replaceChildren();
    for (const raid of state.raids.slice(0, limit)) {
      const extra = raid.parts ? ` · relogged, ${raid.parts.length} parts`
        : raid.rejoins > 0 ? ` · ${raid.rejoins} ${raid.rejoins === 1 ? 'rejoin' : 'rejoins'}` : '';
      const button = el('button', { type: 'button', ...(raid.parts ? { 'data-parts': raid.parts.length } : {}) },
        el('span', { class: 'title' }, `${day(raid.start)}  ·  ${clock(raid.start)} – ${clock(raid.end)}`),
        el('span', { class: 'side' }, `${length(wall(raid.end) - wall(raid.start))} · ${raid.kind}${extra}`));
      button.addEventListener('click', () => {
        choose(list, button);
        $('send-raid-cut').hidden = !state.cut || !same(raid, state.cut);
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
    for (const id of ['send-boxed', 'send-others', 'send-left-out', 'send-deliver', 'send-result']) $(id).hidden = true;
    $('send-deliver').textContent = options.destination.button;
    $('send-extra').hidden = false;
    $('send-summary').textContent = '';
    status(null);
    Object.assign(state, { raid, part: null, checks: new Map(), smaller: new Map(), boxed: [], unticked: new Set(), clip: null,
      others: new Map(), asks: new Map(), unpicked: new Set(), sent: null, othersSent: new Map() });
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
    await findOthers();
    await preview();
    $('send-deliver').hidden = false;
  }

  // The characters whose logs go in the zip: the chosen one, then the boxed ones still ticked.
  const boxedTicked = () => state.boxed.map((part) => part.character)
    .filter((character) => !state.unticked.has(character.toLowerCase()));
  const characters = () => [state.main.character, ...boxedTicked()];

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
    options.destination.ready?.(characters());
  }

  function renderBoxed() {
    $('send-boxed-list').replaceChildren(...state.boxed.map((part) => {
      const box = el('input', { type: 'checkbox', 'data-character': part.character });
      box.checked = !state.unticked.has(part.character.toLowerCase());
      box.addEventListener('change', () => {
        if (box.checked) state.unticked.delete(part.character.toLowerCase());
        else state.unticked.add(part.character.toLowerCase());
        $('send-result').hidden = true;
        $('send-deliver').hidden = false;
        renderLeftOut();
        options.destination.ready?.(characters());
        if (options.destination.preview) busy(preview);
      });
      return el('li', {}, el('label', {}, box, el('span', {}, el('strong', {}, part.character),
        el('span', { class: 'detail' }, `  ${count(part.combat)} combat lines · ${fileOf(part)}`))));
    }));
    $('send-boxed').hidden = state.boxed.length === 0;
  }

  // Every chosen log or file that isn't in the zip and why: first what the raider did or should look at, then the rest by
  // reason. Files that aren't logs at all come last. Other raiders' logs a raid page sends on their own aren't listed,
  // unless unticked; elsewhere they're explained as other raiders' logs.
  const ORDER = ['unticked', 'notsent', 'changed', 'unreadable', 'otherraider', 'renamed', 'nomatch', 'smallercopy',
    'littlecombat', 'nolines', 'samecharacter', 'notwrittensince', 'otherserver'];
  const NOTICE = ['unticked', 'notsent', 'changed', 'unreadable', 'otherraider'];
  function leftOut() {
    const list = [];
    for (const log of state.logs) {
      if (log.id === state.main.id) continue;
      const other = state.others.get(log.id);
      if (other) {
        if (!takesOthers()) list.push(otherRaider(other));
        else if (state.unpicked.has(log.id)) {
          list.push({ id: log.id, label: other.label, character: other.character, code: 'notsent',
            text: `You unticked ${other.character} above, so their log isn't sent.` });
        }
        continue;
      }
      if (takesOthers() && state.asks.has(log.id)) continue;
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

  // Where another raider's clock is from the chosen character's (Bridge OtherRaider.hours: what to add to theirs).
  const offset = (other) => {
    const hours = Math.abs(other.hours);
    return other.hours === 0 ? `on ${state.main.character}'s clock`
      : `on a clock ${hours} ${hours === 1 ? 'hour' : 'hours'} ${other.hours < 0 ? 'ahead of' : 'behind'} ` +
        `${state.main.character}'s`;
  };

  const otherRaider = (other) => ({ id: other.id, label: other.label, character: other.character, code: 'otherraider',
    text: `${other.character}'s log has this raid too, ${offset(other)}: it's another raider's log, so it doesn't go in ` +
      "your zip. Add it on your guild's raid page, where Add my log sends each raider's log as its own, or merge all " +
      'the logs on Merge logs.' });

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

  // ---------- Other raiders' logs ----------

  // Logs other raiders sent: chosen as files or from another EverQuest folder than the character's, not boxed, and
  // holding this raid on their own computer's clock (a whole number of hours apart, as a raid page lines logs up). A
  // destination that takes them (deliverOther, on a raid page) sends each as its own log under its character's name;
  // elsewhere they're explained. A renamed one is asked for its character first. One last written before the raid
  // began, by the raider's clock, can still hold it on a clock up to 12 hours behind (RaidWindowMatch's furthest).
  const takesOthers = () => typeof options.destination.deliverOther === 'function';
  const foreign = (log) => {
    const mine = new Set(state.main.files.map((file) => file.install).filter(Boolean));
    return !log.files.some((file) => mine.has(file.install));
  };
  const MAYBE = ['nolines', 'littlecombat', 'renamed'];
  const CLOCKS_APART = 12 * 3600000;
  const maybe = (log) => {
    const code = state.checks.get(log.id)?.code;
    return MAYBE.includes(code) || (code === 'notwrittensince' && wall(log.written) >= wall(state.raid.start) - CLOCKS_APART);
  };

  async function findOthers() {
    const candidates = state.logs.filter((log) => log.id !== state.main.id && !log.needsIdentity && foreign(log) && maybe(log));
    for (const [i, log] of candidates.entries()) {
      working(`Looking for this raid in ${log.character}'s log, on its own clock…`, i, candidates.length);
      await other(log.id);
    }
    if (takesOthers()) {
      for (const log of state.logs.filter((l) => l.needsIdentity && l.id !== state.main.id)) {
        working(`Looking at who recorded ${log.label}…`);
        let hints = [];
        try {
          hints = await fresh(() => call('sendSuggest', { log: log.id }));
        } catch (error) {
          if (!error.stale) throw error;
        }
        state.asks.set(log.id, hints[0] ?? null);
      }
    }
    renderOthers();
    renderLeftOut();
  }

  async function other(id) {
    let found;
    try {
      found = await fresh(() => call('sendOther', { log: id }));
    } catch (error) {
      if (!error.stale) throw error;
      const log = logOf(id);
      found = { leftOut: { id, label: log.label, character: log.character, code: 'changed', text: `It ${CHANGED}` } };
    }
    state.others.delete(id);
    if (found.other) state.others.set(id, found.other);
    else if (found.leftOut) state.checks.set(id, found.leftOut);
  }

  const othersTicked = () => [...state.others.values()].filter((o) => !state.unpicked.has(o.id));

  function renderOthers() {
    const rows = [];
    if (takesOthers()) {
      for (const log of state.logs) {
        const found = state.others.get(log.id);
        if (found) rows.push(otherRow(found));
        else if (state.asks.has(log.id) && log.needsIdentity) rows.push(askRow(log));
      }
    }
    $('send-others-list').replaceChildren(...rows);
    $('send-others').hidden = rows.length === 0;
  }

  function otherRow(o) {
    const sent = state.othersSent.has(o.id);
    const box = el('input', { type: 'checkbox', 'data-id': o.id, 'data-character': o.character });
    box.checked = sent || !state.unpicked.has(o.id);
    if (sent) box.dataset.done = '1';
    box.disabled = sent || depth > 0;
    box.addEventListener('change', () => {
      if (box.checked) state.unpicked.delete(o.id);
      else state.unpicked.add(o.id);
      renderLeftOut();
    });
    const s = o.session;
    const relogged = o.parts > 1 ? `, in ${o.parts} parts (logged out and back in)` : '';
    return el('li', { 'data-id': o.id }, el('label', {}, box, el('span', {}, el('strong', {}, o.character),
      el('span', { class: 'detail' }, `  ${day(s.start)}, ${clock(s.start)} – ${clock(s.end)} ${offset(o)}${relogged} · ` +
        `${count(o.part.kept)} lines · ${fileOf(o)}`),
      sent ? el('span', { class: 'tag sent' }, '  Sent') : null,
      o.cut ? el('span', { class: 'cut' }, theirCut(o.cut)) : null)));
  }

  // A renamed log can go as another raider's once it's known whose it is.
  function askRow(log) {
    const hint = state.asks.get(log.id);
    const name = el('input', { autocomplete: 'off', spellcheck: 'false', required: '', maxlength: '24',
      'data-ask': 'character', value: hint?.character ?? '' });
    const server = el('input', { autocomplete: 'off', spellcheck: 'false', required: '', maxlength: '32',
      'data-ask': 'server', value: defaultServer() });
    const form = el('form', { class: 'identity ask', 'data-id': log.id },
      el('label', {}, 'Character ', name), el('label', {}, 'Server ', server),
      el('button', { type: 'submit' }, 'Use it'));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      busy(async () => {
        await identify(log.id, name.value, server.value);
        state.asks.delete(log.id);
        working(`Looking for this raid in ${name.value.trim()}'s log, on its own clock…`);
        await other(log.id);
        renderOthers();
        renderLeftOut();
      });
    });
    return el('li', { class: 'ask', 'data-id': log.id },
      el('p', {}, el('strong', {}, log.label), ': whose log is it? ', hint
        ? `It looks like ${hint.character}'s: ${count(hint.matches)} of its own actions ("You hit…") match what other ` +
          'logs saw.'
        : 'Type the character who recorded it to send it as their log.'),
      form);
  }

  // ---------- Where the zip goes ----------

  // The zip is made the same way whatever happens to it next, and a destination takes it from there. The merge page's
  // saves it to this computer; a shared raid page's (raid-send.js) uploads it to that raid. A destination has:
  //   button, doing: the button's words, and what the progress line says meanwhile;
  //   deliver(clip, working): returns { done: a sentence, next: page content for what to do next }. working(text, done,
  //     total) updates the progress line. Throwing an error with `aborted` set says so without alarm;
  //   optional: extra (an element shown above the button), ready(characters) (called with the characters whose logs go
  //     in the zip whenever they change), abort() (Cancel while it delivers), once (hide the button once delivered),
  //     preview(made, working) (the zip as soon as it can be made, see preview below), reset() (Start over),
  //     deliverOther(clip, other, working) (another raider's log as its own zip, after the chosen character's was
  //     delivered: a once-only destination that takes them, see Other raiders' logs above).
  const saveToComputer = {
    button: 'Save zip',
    doing: 'Saving the zip…',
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
            "don't unzip it or rename the logs inside: their names tell the parser whose log each one is. Or, if your " +
            'guild uses a shared raid page, send it there.'),
          el('p', {}, again)
        ]
      };
    }
  };

  // The zip, made exactly as the Windows clipper makes it: the chosen character, then the boxed characters still ticked.
  // raidStart: when its raid began, on this computer's clock (a raid page asks for the time zone it was in then). own:
  // the chosen character's log was written on this computer, so that time zone is its clock's.
  async function makeClip() {
    const clip = await call('sendSave', { characters: boxedTicked().join(',') });
    return { ...clip, characters: characters(), lastModified: Date.now(), raidStart: state.raid?.start ?? null };
  }

  // A destination that needs the zip before it's delivered (raid-start.js names a new raid page from it) gets it whenever
  // the characters in it change, with the raid it's of: preview({ clip, character, start, end }, working).
  async function preview() {
    if (!options.destination.preview) return;
    working('Making the clip…');
    const clip = await makeClip();
    await options.destination.preview({ clip, character: state.main.character, start: state.raid.start, end: state.raid.end },
      working);
  }

  // The chosen character's zip goes first, then each ticked other raider's log as its own. A once-only destination
  // that got the first one keeps it, so pressing the button again after one of the others didn't get through sends only
  // what's left; what was sent isn't sent twice.
  async function deliver() {
    const destination = options.destination;
    status(null);
    $('send-result').hidden = true;
    $('send-handoff-form')?.setAttribute('hidden', '');
    if (!state.sent || !destination.once) {
      working(destination.doing);
      const clip = await makeClip();
      state.clip = clip;
      state.delivering = true;
      try {
        state.sent = await destination.deliver(clip, working);
      } catch (error) {
        if (!error.aborted) throw error;
        status(error.message);
        return;
      } finally {
        state.delivering = false;
      }
    }
    const missed = destination.once && takesOthers() ? await deliverOthers() : [];
    showSent(missed);
  }

  // Returns the ones that didn't get through, with why.
  async function deliverOthers() {
    const missed = [];
    for (const o of othersTicked()) {
      if (state.othersSent.has(o.id)) continue;
      working(`Making ${o.character}'s clip…`);
      const zip = await call('sendSaveOther', { log: o.id });
      const clip = { ...zip, characters: [o.character], lastModified: Date.now(), raidStart: o.session.start };
      state.delivering = true;
      try {
        await options.destination.deliverOther(clip, o, working);
        state.othersSent.set(o.id, clip);
      } catch (error) {
        missed.push({ other: o, message: error.message });
        if (error.aborted) break;
      } finally {
        state.delivering = false;
      }
    }
    return missed;
  }

  function showSent(missed) {
    const destination = options.destination;
    const told = state.sent;
    const parts = state.clip.parts;
    const others = [...state.othersSent.entries()].map(([id, clip]) => ({ other: state.others.get(id), clip }));
    $('send-result-file').textContent = told.done +
      (parts.length > 1 ? ` It holds a separate log for each character: ${parts.map((p) => p.character).join(', ')}.` : '') +
      (others.length ? ` Also sent as their own logs: ${others.map(({ other, clip }) =>
        `${other.character} (${size(clip.size)})`).join(', ')}.` : '');
    const kept = (part, suffix = '') => el('li', {}, `${part.character}: kept ${count(part.kept)} of ` +
      `${count(part.scanned)} lines between ${clock(part.first)} and ${clock(part.last)}${suffix}. Everything else was ` +
      'left out.');
    $('send-result-parts').replaceChildren(...parts.map((part) => kept(part)),
      ...others.map(({ other, clip }) => kept(clip.parts[0], other.hours === 0 ? '' : ` on ${other.character}'s clock`)));
    $('send-result-next').replaceChildren(...told.next);
    $('send-result').hidden = false;
    if (!destination.once) return;
    // Sent: the choices that made it fold away, and Start over sends another. Other raiders' logs that didn't get
    // through stay, to send again.
    for (const id of ['send-character', 'send-raid', 'send-boxed', 'send-left-out', 'send-extra']) $(id).hidden = true;
    renderOthers();
    $('send-others').hidden = missed.length === 0;
    $('send-deliver').hidden = missed.length === 0;
    if (missed.length) {
      $('send-deliver').textContent = 'Send the rest';
      status(missed.map(({ other, message }) => `${other.character}'s log didn't get through: ${message}`).join(' ') +
        ` Press Send the rest to try ${missed.length === 1 ? 'it' : 'them'} again; the logs already sent aren't sent twice.`,
        true);
    }
  }

  function toMerge() {
    const clip = state.clip;
    const file = new File([clip.bytes], clip.name, { type: 'application/zip', lastModified: clip.lastModified });
    go('merge');
    window.ForgeViews.merge.add([file]);
  }

  // ---------- Handing a saved zip to a shared raid page ----------

  // The merge page may not send anything, so a zip saved there reaches a raid page through this browser's own storage
  // on this site: the raid page (raid-send.js) offers it to the raider, who sends it from there. One zip at a time,
  // forgotten once sent or turned down, or after a day.
  const HANDOFF_DB = 'eq-log-forge-handoff';
  const HANDOFF_KEY = 'latest';
  const HANDOFF_AGE = 24 * 3600 * 1000;

  function handoffStore(mode) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(HANDOFF_DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore('clips');
      open.onsuccess = () => resolve(open.result.transaction('clips', mode).objectStore('clips'));
      open.onerror = () => reject(open.error);
    });
  }

  const request = (r) => new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

  const handoff = {
    // What a zip for a new raid page is kept for instead of a raid's id.
    NEW: 'new',
    // A raid page's id from its link (raid.html#id, or with the edit link's /token), or the id itself.
    raid(text) {
      const m = /(?:^|#)([A-Za-z0-9_-]{22})(?:\/[^\s]*)?$/.exec(text.trim());
      return m ? m[1] : null;
    },
    async put(entry) {
      await request((await handoffStore('readwrite')).put({ ...entry, created: Date.now() }, HANDOFF_KEY));
    },
    // The zip waiting for this raid, or null. One that's too old is forgotten.
    async take(raid) {
      try {
        const entry = await request((await handoffStore('readonly')).get(HANDOFF_KEY));
        if (!entry) return null;
        if (Date.now() - entry.created > HANDOFF_AGE) {
          await handoff.clear();
          return null;
        }
        return entry.raid === raid ? entry : null;
      } catch {
        return null;
      }
    },
    async clear() {
      try { await request((await handoffStore('readwrite')).delete(HANDOFF_KEY)); } catch { /* nothing kept */ }
    }
  };

  async function toRaidPage(event) {
    event.preventDefault();
    const text = $('send-handoff-link').value;
    const raid = handoff.raid(text);
    const error = $('send-handoff-error');
    error.textContent = raid ? '' : /raids\.html/.test(text)
      ? "That's the list of raids. Open your raid there and copy the link of its page."
      : "That isn't a raid page's link. It looks like https://…/raid.html#… followed by 22 letters and digits.";
    error.hidden = !!raid;
    if (!raid) {
      $('send-handoff-link').focus();
      return;
    }
    const clip = state.clip;
    await handoff.put({ raid, name: clip.name, size: clip.size, characters: clip.characters, raidStart: clip.raidStart,
      own: clip.own, bytes: new Blob([clip.bytes], { type: 'application/zip' }) });
    location.href = `raid.html#${raid}`;
  }

  // The same, for a raid page that doesn't exist yet: raids.html (raid-start.js) offers to start one with this zip, named
  // after the raids and bosses in it. Those are found here, so raids.html needn't load the engine for them.
  async function toNewRaid() {
    const clip = state.clip;
    working('Finding the raids and bosses in the zip…');
    const start = await call('startView', { zip: clip.bytes, reference: state.main.character, start: state.raid.start,
      end: state.raid.end });
    await handoff.put({ raid: handoff.NEW, name: clip.name, size: clip.size, characters: clip.characters, start,
      raidStart: clip.raidStart, own: clip.own, bytes: new Blob([clip.bytes], { type: 'application/zip' }) });
    location.href = 'raids.html#start';
  }

  // ---------- Starting over and cancelling ----------

  function reset() {
    if (state.download) URL.revokeObjectURL(state.download);
    Object.assign(state, { items: [], logs: [], refused: [], identities: {}, main: null, raids: [], raid: null, part: null,
      checks: new Map(), smaller: new Map(), boxed: [], unticked: new Set(), clip: null, download: null, noWindow: false,
      others: new Map(), asks: new Map(), unpicked: new Set(), sent: null, othersSent: new Map() });
  }

  function startOver() {
    stopEngine();
    startEngine();
    reset();
    $('send-deliver').textContent = options.destination.button;
    options.destination.reset?.();
    $('send-list').replaceChildren();
    $('send-identity').hidden = true;
    status(null);
    show(1);
    labelPickers();
  }

  // The engine can't be interrupted mid-task, so Cancel replaces it and gives the new one the same files and answers.
  // While the zip is on its way somewhere, Cancel stops that instead.
  function cancel() {
    if (state.delivering && options.destination.abort) {
      options.destination.abort();
      return;
    }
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

  // ---------- The two paths on the merge page: send a log (#send), or merge logs (app.js; the page opens on it) ----------

  // On a raid page there's just this view, so it's always the one showing.
  const pathOf = () => !options.paths || location.hash === '#send' ? 'send' : 'merge';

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
    if (path === 'send') warm();
  }

  // The engine is big, so it loads once the raider shows they'll use it: on the merge page when they open this path, on
  // a raid page when they start choosing logs.
  function warm() {
    if (!worker) startEngine();
  }

  // ---------- Start ----------

  // Shows the view in the container. Options: destination (where the zip goes; saved to this computer by default),
  // title (step 4's heading), about ('local' for the merge page's notes on privacy, 'raid' for a raid page's), merge
  // (offer Merge logs and a raid page once saved), paths (the merge page's two paths), window() (a raid page's times:
  // { start, end, reference } or null, so its raid can be picked for the raider).
  function mount(container, o = {}) {
    options = { destination: saveToComputer, title: 'Save and send', about: 'local', merge: false, paths: false,
      window: null, ...o };
    options.others = typeof options.destination.deliverOther === 'function';
    container.innerHTML = view(options);

    const picker = typeof window.showDirectoryPicker === 'function';
    $('send-folder').addEventListener('click', () => {
      warm();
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
    $('send-files').addEventListener('click', () => {
      warm();
      $('send-pick-files').click();
    });
    $('send-pick-files').addEventListener('change', (event) => {
      const files = [...event.target.files];
      event.target.value = '';
      busy(() => add(files.map((file) => fileItem(file))));
    });
    $('send-start-over').addEventListener('click', startOver);
    $('send-cancel').addEventListener('click', cancel);
    const destination = options.destination;
    if (destination.extra) $('send-extra').append(destination.extra);
    $('send-deliver').textContent = destination.button;
    $('send-deliver').addEventListener('click', () => busy(deliver));
    if (options.merge) {
      $('send-to-merge').addEventListener('click', toMerge);
      $('send-handoff').addEventListener('click', () => {
        const form = $('send-handoff-form');
        form.hidden = !form.hidden;
        if (!form.hidden) $('send-handoff-link').focus();
      });
      $('send-handoff-link').addEventListener('input', () => { $('send-handoff-error').hidden = true; });
      $('send-handoff-form').addEventListener('submit', (event) => busy(() => toRaidPage(event)));
      $('send-start-raid').addEventListener('click', () => busy(toNewRaid));
    }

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
      warm();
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

    if (options.paths) {
      window.addEventListener('hashchange', showPath);
      showPath();
    }
    if (picker) showRemembered();
  }

  window.ForgeViews = window.ForgeViews || {};
  window.ForgeViews.send = { go, mount, handoff, windowChanged, call };
  // The merge page shows this view as one of its two paths; a raid page mounts it itself (raid-send.js).
  if (document.querySelector('.paths')) mount($('send-view'), { paths: true, merge: true });
})();
