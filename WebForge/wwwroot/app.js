// EQ Log Forge page. The merge engine (Forge's .NET Core) runs in worker.js; this file is the page around it.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const LOG_FILE = /\.(txt|log|gz|zip)$/i;
  const SHOWN = 8;

  const state = {
    files: [],       // { file, path }: every added file and where the engine mounted it
    sources: [],     // the logs the engine found in them (Bridge.Source)
    hints: new Map(), // file id + entry -> { character, matches }, or null when the other logs couldn't tell
    identities: {},  // file id + entry -> { character, server }, so a restarted engine can be told again
    reference: '',
    scanned: '',     // which reference logs the sessions were found in
    sessions: [],
    allSessions: false,
    result: null,
    summary: '',
    download: null
  };

  // ---------- Formatting (times are the reference character's own clock, kept as text) ----------

  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (n) => String(n).padStart(2, '0');
  const wall = (text) => {
    const [date, time] = text.split(' ');
    const [y, mo, d] = date.split('-').map(Number);
    const [h, mi, s] = time.split(':').map(Number);
    return Date.UTC(y, mo - 1, d, h, mi, s || 0);
  };
  const clock = (t) => `${pad(new Date(t).getUTCHours())}:${pad(new Date(t).getUTCMinutes())}`;
  const day = (t) => { const d = new Date(t); return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };
  const length = (ms) => `${Math.floor(ms / 3600000)}h ${pad(Math.floor(ms / 60000) % 60)}m`;
  const count = (n) => n.toLocaleString('en-US');
  const size = (bytes) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const names = (list) => list.length <= 2 ? list.join(' and ') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  const shift = (seconds) => {
    if (!seconds) return '0 s';
    const sign = seconds < 0 ? '−' : '+';
    const s = Math.abs(seconds);
    const parts = [];
    if (s >= 3600) parts.push(`${Math.floor(s / 3600)} h`);
    if (s >= 60) parts.push(`${Math.floor(s / 60) % 60} m`);
    parts.push(`${s % 60} s`);
    return sign + parts.join(' ');
  };
  // A zone line with its zone shortened (a guild hall's address as "Guild Hall", zones.js), as written on hover.
  function zoneCell(text) {
    const shown = window.ForgeZones?.line(text) ?? text;
    const cell = el('td', {}, shown);
    if (shown !== text) cell.title = text;
    return cell;
  }

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'value') node.value = value;
      else node.setAttribute(key, value);
    }
    for (const child of children) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  function status(message, error = false) {
    const box = $('status');
    box.hidden = !message;
    box.textContent = message ?? '';
    box.classList.toggle('error', error);
    box.setAttribute('role', error ? 'alert' : 'status');
  }

  function working(text) {
    $('working').hidden = text === null;
    if (text !== null) $('working').querySelector('span').textContent = text;
  }

  // Controls lock while the engine works; Cancel stays available.
  let depth = 0;
  async function busy(work) {
    if (depth++ === 0) {
      document.body.classList.add('busy');
      document.querySelectorAll('button, input, select').forEach((control) => {
        if (control.id !== 'cancel') control.disabled = true;
      });
    }
    try {
      await work();
    } catch (error) {
      if (error.cancelled) status('Cancelled.');
      else {
        console.error(error);
        status(error.message || String(error), true);
      }
    } finally {
      if (--depth === 0) {
        working(null);
        document.body.classList.remove('busy');
        document.querySelectorAll('button, input, select').forEach((control) => { control.disabled = false; });
      }
    }
  }

  // ---------- The engine (worker.js) ----------

  let worker = null;
  let ready = null;
  let stopReady = null;
  const pending = new Map();
  let next = 0;
  const cancelled = () => Object.assign(new Error('Cancelled.'), { cancelled: true });

  function friendly(message) {
    const first = String(message).split('\n')[0].trim();
    if (/NotReadable|I\/O error|could not be read/i.test(first) || /\bEIO\b/.test(first)) {
      return 'A log changed after it was added, probably because EverQuest is still writing to it. Remove it and add ' +
        'it again (or camp out first).';
    }
    return first;
  }

  function startEngine() {
    worker = new Worker('worker.js', { type: 'module' });
    ready = new Promise((resolve, reject) => {
      stopReady = reject;
      worker.onmessage = ({ data }) => {
        if ('ready' in data) {
          if (data.ready) resolve();
          else reject(new Error(`The merge engine couldn't start: ${data.error}`));
          return;
        }
        if ('progress' in data) {
          working(data.progress.replace(/\.\.\.$/, '…'));
          return;
        }
        const request = pending.get(data.id);
        if (!request) return;
        pending.delete(data.id);
        if ('error' in data) request.reject(new Error(friendly(data.error)));
        else request.resolve(data.result);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        const error = new Error("The merge engine stopped. Use a current Edge, Chrome or Firefox, then reload the page.");
        reject(error);
        for (const request of pending.values()) request.reject(error);
        pending.clear();
      };
    });
    ready.then(() => { $('engine').hidden = true; }, (error) => {
      if (error.cancelled) return;
      $('engine').textContent = error.message;
      $('engine').classList.add('error');
    });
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

  // The engine can't be interrupted mid-task, so Cancel replaces it and tells the new one the same files and answers.
  // The restart starts at once, so the page stays locked while the cancelled work unwinds.
  function cancel() {
    stopEngine();
    startEngine();
    busy(restore);
  }

  // The file list stays as it was until the new engine has the files, so cancelling a restart loses nothing.
  async function restore() {
    const files = state.files;
    state.sources = [];
    clearResult();
    if (files.length === 0) return render();
    working('Restarting…');
    const result = await call('add', { files: files.map((f) => f.file) });
    state.files = files.flatMap((f, i) => result.added[i].found ? [{ file: f.file, path: result.added[i].path }] : []);
    state.sources = result.sources;
    for (const source of result.sources.filter((s) => s.needsIdentity)) {
      const known = state.identities[identityKey(source)];
      if (known) state.sources = await call('identify', { key: source.key, ...known });
    }
    render();
    await chooseReference();
    const lost = files.filter((_, i) => !result.added[i].found).map((f) => f.file.name);
    status(lost.length === 0 ? 'Cancelled.' : `Cancelled. ${names(lost)} couldn't be read again, so ` +
      `${lost.length === 1 ? "it isn't" : "they aren't"} listed any more.`, lost.length > 0);
  }

  // ---------- Step 1: logs ----------

  const ids = new WeakMap();
  let nextId = 0;
  const fileId = (file) => {
    if (!ids.has(file)) ids.set(file, ++nextId);
    return ids.get(file);
  };
  const fileOf = (source) => state.files.find((f) => f.path === source.path)?.file;
  const identityKey = (source) => `${fileId(fileOf(source))}|${source.entry ?? ''}`;
  const same = (a, b) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

  async function addFiles(files) {
    // Raid dumps (dumps.js) are kept by the page, not the engine's logs.
    files = await (window.ForgeDumps?.take(files, call) ?? files);
    const fresh = [];
    for (const file of files) {
      if (!LOG_FILE.test(file.name)) continue;
      if (state.files.some((f) => same(f.file, file)) || fresh.some((f) => same(f, file))) continue;
      fresh.push(file);
    }
    if (fresh.length === 0) {
      status(files.length === 0 ? null : 'Those are already added, or none of them are logs (.txt, .log, .gz or .zip files).');
      return;
    }
    status(null);
    working(fresh.length === 1 ? `Reading ${fresh[0].name}…` : `Reading ${fresh.length} files…`);
    const result = await call('add', { files: fresh });
    const empty = [];
    const failed = [];
    result.added.forEach((added, i) => {
      if (added.found) state.files.push({ file: fresh[i], path: added.path });
      else if (added.error) failed.push(`Couldn't read ${added.name}: ${friendly(added.error)}`);
      else empty.push(added.name);
    });
    state.sources = result.sources;
    const notes = [...failed, ...(empty.length ? [`No EverQuest logs in ${names(empty)}.`] : [])];
    if (notes.length) status(notes.join(' '), failed.length > 0 || empty.length === fresh.length);
    await sourcesChanged(true);
  }

  async function removeFile(path) {
    state.sources = await call('remove', { path });
    state.files = state.files.filter((f) => f.path !== path);
    await sourcesChanged(false);
  }

  function startOver() {
    stopEngine();
    if (state.download) URL.revokeObjectURL(state.download);
    Object.assign(state, { files: [], sources: [], hints: new Map(), identities: {}, reference: '', scanned: '', sessions: [],
      allSessions: false, result: null, summary: '', download: null });
    startEngine();
    status(null);
    clearResult();
    window.ForgeDumps?.reset();
    $('step-raid').hidden = true;
    render();
  }

  async function identify(source, character, server) {
    state.sources = await call('identify', { key: source.key, character, server });
    state.identities[identityKey(source)] = { character: character.trim(), server: server.trim() };
    status(null);
    await sourcesChanged(false);
  }

  async function sourcesChanged(suggest) {
    clearResult();
    const unknown = state.sources.filter((s) => s.needsIdentity);
    // Asks again for logs nobody could guess yet too: logs added since may have seen them.
    if (suggest && unknown.some((s) => !state.hints.get(identityKey(s)))) {
      working('Looking for who recorded the renamed logs…');
      const hints = await call('suggest');
      for (const source of unknown) {
        const key = identityKey(source);
        state.hints.set(key, hints.find((h) => h.key === source.key) ?? state.hints.get(key) ?? null);
      }
    }
    render();
    await chooseReference();
  }

  function render() {
    const list = $('sources');
    list.replaceChildren();
    const servers = state.sources.filter((s) => !s.needsIdentity).map((s) => s.server);
    for (const source of state.sources) {
      const file = fileOf(source);
      const remove = el('button', {
        type: 'button', class: 'remove', title: `Remove ${file?.name ?? source.label}`,
        'aria-label': `Remove ${file?.name ?? source.label}`, onclick: () => busy(() => removeFile(source.path))
      }, '×');
      const side = el('span', { class: 'side' }, source.size === null ? '' : size(source.size));
      if (!source.needsIdentity) {
        list.append(el('li', { class: 'source' },
          el('span', { class: 'title' }, source.character, el('span', { class: 'tag' }, `  ${source.server}`)),
          side, remove,
          el('span', { class: 'detail' }, source.label)));
        continue;
      }
      const key = identityKey(source);
      const hint = state.hints.get(key);
      const character = el('input', { type: 'text', value: hint?.character ?? '', autocomplete: 'off', spellcheck: 'false' });
      const server = el('input', { type: 'text', value: servers[0] ?? '', autocomplete: 'off', spellcheck: 'false' });
      const form = el('form', {
        class: 'identity', onsubmit: (event) => {
          event.preventDefault();
          busy(() => identify(source, character.value, server.value));
        }
      },
      el('p', {}, hint
        ? `It looks like ${hint.character}'s: ${count(hint.matches)} of its own actions ("You hit…") match what other logs saw.`
        : state.hints.has(key)
          ? "None of the other logs saw enough of its own actions to guess. Enter the character who recorded it."
          : 'Enter the character who recorded it.'),
      el('label', {}, 'Character', character),
      el('label', {}, 'Server', server),
      el('button', { type: 'submit', class: 'primary' }, 'Save'));
      list.append(el('li', { class: 'source unknown' },
        el('span', { class: 'title' }, `Whose log is ${source.label}?`),
        side, remove,
        el('span', { class: 'detail' }, "The file was renamed, so its name doesn't say who recorded it."),
        form));
    }
    const any = state.files.length > 0;
    $('add-files').textContent = any ? 'Add more log files' : 'Add log files';
    $('add-folder').textContent = any ? 'Add another folder' : 'Add a folder';
    $('start-over').hidden = !any;
  }

  // ---------- Step 2: the raid ----------

  const characters = () => {
    const seen = new Map();
    for (const s of state.sources) if (!s.needsIdentity && !seen.has(s.character.toLowerCase())) seen.set(s.character.toLowerCase(), s.character);
    return [...seen.values()];
  };
  const referenceLogs = () => state.sources.filter((s) => !s.needsIdentity &&
    s.character.toLowerCase() === state.reference.toLowerCase());

  async function chooseReference() {
    const list = characters();
    if (list.length === 0) {
      state.reference = '';
      $('step-raid').hidden = true;
      return;
    }
    if (!list.some((c) => c.toLowerCase() === state.reference.toLowerCase())) state.reference = list[0];
    const select = $('reference');
    select.replaceChildren(...list.map((c) => el('option', { value: c }, c)));
    select.value = list.find((c) => c.toLowerCase() === state.reference.toLowerCase());
    $('step-raid').hidden = false;
    await findSessions();
  }

  async function findSessions() {
    const scanned = `${state.reference}|${referenceLogs().map(identityKey).sort().join(',')}`;
    if (scanned === state.scanned) return renderSessions();
    working(`Looking for raids in ${state.reference}'s log…`);
    state.sessions = await call('sessions', { reference: state.reference });
    state.scanned = scanned;
    state.allSessions = false;
    if (state.sessions.length) setWindow(state.sessions[0]);
    renderSessions(state.sessions[0]);
  }

  function setWindow(session) {
    $('start').value = session.start;
    $('end').value = session.end;
    clearResult();
  }

  function renderSessions(chosen) {
    const list = $('sessions');
    const current = chosen ?? state.sessions.find((s) => s.start === $('start').value && s.end === $('end').value);
    list.replaceChildren();
    const shown = state.allSessions ? state.sessions : state.sessions.slice(0, SHOWN);
    for (const session of shown) {
      const start = wall(session.start);
      const end = wall(session.end);
      const button = el('button', { type: 'button', class: session === current ? 'chosen' : '' },
        el('span', { class: 'title' }, `${day(start)} · ${clock(start)} – ${clock(end)}`),
        el('span', { class: 'side' }, `${length(end - start)} · ${session.kind}` +
          (session.rejoins ? ` · ${session.rejoins} ${session.rejoins === 1 ? 'rejoin' : 'rejoins'}` : '')),
        el('span', { class: 'detail' }, session.evidence));
      button.addEventListener('click', () => {
        setWindow(session);
        renderSessions(session);
      });
      list.append(el('li', {}, button));
    }
    const hidden = state.sessions.length - shown.length;
    $('more-sessions').hidden = hidden <= 0;
    $('more-sessions').textContent = `Show ${hidden} more`;
    $('no-sessions').hidden = state.sessions.length > 0;
    $('no-sessions').textContent = `No raids or combat found in ${state.reference}'s log. Enter the times yourself ` +
      "(the reference character's clock).";
  }

  async function build() {
    const unknown = state.sources.filter((s) => s.needsIdentity);
    if (unknown.length) {
      throw new Error(`Say whose log ${names(unknown.map((s) => s.label))} ${unknown.length === 1 ? 'is' : 'are'} first, ` +
        `or remove ${unknown.length === 1 ? 'it' : 'them'}.`);
    }
    status(null);
    clearResult();
    working('Preparing the raid…');
    state.result = await call('build', { reference: state.reference, start: $('start').value, end: $('end').value });
    if (state.result.exportable) {
      working('Writing the summary…');
      state.summary = await call('summary');
    }
    showResult();
  }

  // ---------- Step 3: the master log ----------

  function clearResult() {
    state.result = null;
    state.summary = '';
    $('step-result').hidden = true;
    $('saved').hidden = true;
    window.ForgeViews?.timeline?.clear();
    window.ForgeViews?.fights?.clear();
    window.ForgeViews?.deaths?.clear();
    window.ForgeViews?.loot?.clear();
    window.ForgeViews?.events?.clear();
    window.ForgeViews?.encounters?.clear();
    window.ForgeViews?.meters?.clear();
    window.ForgeViews?.tabs?.clear();
    window.ForgeViews?.graphs?.clear();
    window.ForgeViews?.abilities?.clear();
    window.ForgeViews?.buffs?.clear();
    window.ForgeViews?.cc?.clear();
    window.ForgeViews?.tanking?.clear();
    window.ForgeViews?.support?.clear();
    window.ForgeViews?.dumps?.clear();
  }

  function metric(label, value) {
    return el('div', { class: 'metric' }, el('div', { class: 'label' }, label), el('div', { class: 'value' }, value));
  }

  function showResult() {
    const r = state.result;
    const single = r.aligned < 2;
    $('cards').replaceChildren(...(single
      ? [metric('Observer', r.reference), metric('Combat events', count(r.combat))]
      : [metric('Logs lined up', `${r.aligned} / ${r.observers}`), metric('Combat events', count(r.combat)),
        metric(`Not in ${r.reference}'s log`, `+${count(r.recovered)}`), metric('Uncertain matches', count(r.uncertain))]));
    $('result-status').textContent = r.status;
    $('download').hidden = $('copy-summary').hidden = $('next-steps').hidden = !r.exportable;
    $('not-exportable').hidden = r.exportable;
    $('clocks').tBodies[0].replaceChildren(...r.clocks.map((c) => el('tr', {},
      el('td', {}, c.character),
      el('td', { class: 'num' }, c.offset === null ? 'not lined up' : shift(c.offset)),
      el('td', { class: 'num' }, count(c.evidence)),
      el('td', {}, c.reason, c.lean ? el('div', { class: 'lean' }, c.lean) : null))));
    $('zones-box').hidden = r.zones.length === 0;
    $('zones').tBodies[0].replaceChildren(...r.zones.map((z) => el('tr', {},
      el('td', { class: 'num' }, z.time.slice(11)), zoneCell(z.text), el('td', {}, z.observers.join(', ')))));
    $('summary-box').hidden = !state.summary;
    $('summary-text').value = state.summary;
    $('step-result').hidden = false;
    window.ForgeViews?.tabs?.show();
    ($('report') ?? $('step-result')).scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.ForgeViews?.timeline?.show(call);
    window.ForgeViews?.encounters?.show(call, r);
    window.ForgeViews?.fights?.show(call, r);
    window.ForgeViews?.deaths?.show(call);
    window.ForgeViews?.loot?.show(call, busy);
    window.ForgeViews?.events?.show(call, r);
    window.ForgeViews?.meters?.show(call, r);
    window.ForgeViews?.graphs?.show(call, r);
    window.ForgeViews?.abilities?.show(call, r);
    window.ForgeViews?.buffs?.show(call, r);
    window.ForgeViews?.cc?.show(call, r);
    window.ForgeViews?.tanking?.show(call, r);
    window.ForgeViews?.support?.show(call, r);
    window.ForgeViews?.dumps?.show(call);
  }

  async function download() {
    working('Writing the master log…');
    const bytes = await call('export');
    const blob = new Blob([bytes], { type: 'text/plain' });
    if (state.download) URL.revokeObjectURL(state.download);
    state.download = URL.createObjectURL(blob);
    const link = el('a', { href: state.download, download: state.result.fileName });
    document.body.append(link);
    link.click();
    link.remove();
    $('saved').hidden = false;
    $('saved').textContent = `Saved ${state.result.fileName} (${size(blob.size)}), usually to your Downloads folder.`;
  }

  async function copySummary() {
    try {
      await navigator.clipboard.writeText(state.summary);
      status('Copied the summary. Paste it next to the parse in Discord.');
    } catch {
      $('summary-box').open = true;
      $('summary-text').select();
      status("The browser didn't allow copying. The summary is selected below: press Ctrl+C.", true);
    }
  }

  // ---------- Getting files ----------

  async function pickFolder() {
    let dir;
    try {
      dir = await window.showDirectoryPicker({ id: 'forge-logs', mode: 'read' });
    } catch (error) {
      if (error.name === 'AbortError') return;
      throw error;
    }
    const files = [];
    for await (const entry of dir.values()) if (entry.kind === 'file' && LOG_FILE.test(entry.name)) files.push(await entry.getFile());
    if (files.length === 0) {
      status(`No logs directly in ${dir.name}. Choose the folder that holds them, such as EverQuest's Logs folder.`, true);
      return;
    }
    await addFiles(files);
  }

  const entryFile = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));
  async function folderFiles(entry) {
    const reader = entry.createReader();
    const files = [];
    for (;;) {
      const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (batch.length === 0) return files;
      for (const child of batch) if (child.isFile && LOG_FILE.test(child.name)) files.push(await entryFile(child));
    }
  }

  // ---------- Start ----------

  // send.js hands a zip it saved to the merge.
  window.ForgeViews = window.ForgeViews || {};
  window.ForgeViews.merge = { add: (files) => {
    engineNeeded();
    return busy(() => addFiles(files));
  } };

  // A raider who opens the page on Send my raid log never merges. Starting this engine beside the send engine would
  // also download the engine twice at once, so it starts when the merge view is first shown.
  function engineNeeded() {
    if (!worker && window.Worker && window.WebAssembly) startEngine();
  }

  function init() {
    if (!window.Worker || !window.WebAssembly) {
      $('engine').textContent = "This browser can't run the merge engine. Use a current Edge, Chrome or Firefox.";
      $('engine').classList.add('error');
      return;
    }
    if (location.hash !== '#send') engineNeeded();
    window.addEventListener('hashchange', () => { if (location.hash !== '#send') engineNeeded(); });
    $('add-files').addEventListener('click', () => $('pick-files').click());
    $('pick-files').addEventListener('change', (event) => {
      const files = [...event.target.files];
      event.target.value = '';
      busy(() => addFiles(files));
    });
    // Firefox and Safari have no folder picker; their folder input must open before busy() disables it.
    $('add-folder').addEventListener('click', () => {
      if ('showDirectoryPicker' in window) busy(pickFolder);
      else $('pick-folder').click();
    });
    $('pick-folder').addEventListener('change', (event) => {
      // Only files directly inside the chosen folder, as with the folder picker.
      const files = [...event.target.files].filter((f) => (f.webkitRelativePath || f.name).split('/').length <= 2);
      event.target.value = '';
      busy(() => addFiles(files));
    });
    $('start-over').addEventListener('click', startOver);
    $('cancel').addEventListener('click', cancel);
    $('reference').addEventListener('change', (event) => {
      state.reference = event.target.value;
      busy(findSessions);
    });
    $('more-sessions').addEventListener('click', () => {
      state.allSessions = true;
      renderSessions();
    });
    for (const id of ['start', 'end']) {
      $(id).addEventListener('input', () => {
        clearResult();
        renderSessions(null);
      });
    }
    $('build').addEventListener('click', () => busy(build));
    $('download').addEventListener('click', () => busy(download));
    $('copy-summary').addEventListener('click', copySummary);

    const drop = $('drop');
    for (const name of ['dragenter', 'dragover']) {
      document.addEventListener(name, (event) => {
        if (![...(event.dataTransfer?.types ?? [])].includes('Files')) return;
        event.preventDefault();
        drop.classList.add('over');
      });
    }
    document.addEventListener('dragleave', (event) => {
      if (event.relatedTarget === null) drop.classList.remove('over');
    });
    document.addEventListener('drop', (event) => {
      event.preventDefault();
      drop.classList.remove('over');
      if (depth > 0 || document.body.dataset.path === 'send') return;
      // The dropped items are only readable during this event, so take their entries now.
      const entries = [...event.dataTransfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
      const loose = entries.length ? [] : [...event.dataTransfer.files];
      busy(async () => {
        const files = [...loose];
        for (const entry of entries) {
          if (entry.isFile) files.push(await entryFile(entry));
          else if (entry.isDirectory) files.push(...await folderFiles(entry));
        }
        await addFiles(files);
      });
    });
  }

  init();
})();
