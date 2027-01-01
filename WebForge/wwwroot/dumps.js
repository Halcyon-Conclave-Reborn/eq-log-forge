// EQ Log Forge page: raid dumps on the merge page. A raid dump (EverQuest's /outputfile raid, saved as
// RaidRoster_<server>-<yyyyMMdd>-<HHmmss>.txt in the game's folder) lists every raider's group, level, class and raid rank
// at the moment it was made, so the Support tab's groups are exact then (Core/RaidGroups.cs). Dumps dropped or picked with
// the logs are split off from them here (app.js's addFiles), read and checked by the engine (readDump, Core/RaidDumps.cs)
// and kept by the page, which passes them with each Support call (support.js). When a dump was made comes from its file
// name (the dumper's clock), else from the file's last change, which copies and downloads move, else from the time typed
// in for it. After a merge each dump says where it falls on the raid's clock: to the second when the dumper's log is in the
// raid with the game's note that it was saved ("Outputfile Complete: RaidRoster_…"). Notes of dumps not added yet ask for
// them. A dump's rows stay in this browser; nothing here is sent anywhere.
//
//   ForgeDumps.take(files, call) -> the files that aren't raid dumps, once those that are have been added.
//   ForgeDumps.list() -> the dumps added (readDump's), for the engine's support calls; reset() forgets them.
//   ForgeDumps.prompts(overview) -> "Linar made a raid dump at 7:42 PM. Add it?" for the notes of dumps not added, or null.
//   ForgeViews.dumps.show(call) / clear(): after a merge, where each dump falls and the classes it gives (ForgeClasses.known).
//   'forge:dumps' is sent when the dumps change.
(function () {
  'use strict';

  const MAX_DUMPS = 20, MAX_BYTES = 16 * 1024;   // RaidDumps.MaxBytes
  // The game's name (RaidDumps.FileName), a browser's " (1)" allowed; and a raid dump's first line, for renamed ones.
  const GAME = /^RaidRoster_([A-Za-z0-9]{1,32})-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(?: \(\d{1,3}\))?\.txt$/i;
  const ROW = /^\d{1,2}\t[A-Za-z]{2,}\t\d{1,3}\t[A-Za-z ]+\t/;
  const SOURCE = {
    name: 'from its file name',
    modified: 'from when the file last changed, which copies and downloads change: set the time if it\'s wrong',
    asked: 'as set here'
  };
  const HOW = {
    log: (d) => `pinned to the second by the game's note in ${d.dumper}'s log`,
    zone: () => 'by its maker\'s time zone',
    clock: () => 'taken to be on this computer\'s clock, as the raid is'
  };

  const $ = (id) => document.getElementById(id);
  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
  // 'yyyy-MM-dd HH:mm:ss' (or the engine's 'yyyy-MM-ddTHH:mm:ss') as if UTC, and back.
  const parse = (text) => {
    const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)$/.exec(text ?? '');
    return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
  };
  const stamp = (ms) => {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:` +
      pad(d.getUTCSeconds());
  };
  // This computer's local time of a moment, and its time zone (minutes east of UTC) at a local time.
  const local = (ms) => stamp(ms - new Date(ms).getTimezoneOffset() * 60000);
  const zoneAt = (text) => {
    const t = parse(text);
    if (!Number.isFinite(t)) return -new Date().getTimezoneOffset();
    const d = new Date(t);
    return -new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds())
      .getTimezoneOffset();
  };
  const ampm = (ms) => {
    const d = new Date(ms), h = d.getUTCHours();
    return `${h % 12 || 12}:${pad(d.getUTCMinutes())} ${h < 12 ? 'AM' : 'PM'}`;
  };
  const firstLine = (error) => String(error?.message ?? error).split('\n')[0].trim();

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'value') node.value = value;
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  let dumps = [];       // { dump (readDump's), name (the file's), text }
  let problems = [];    // what couldn't be added last time, in words
  let reader = null;    // the engine's call, for reading dumps
  let engine = null;    // the same, while a merge is shown
  let overview = null;  // the merge's SupportRaid with these dumps
  let generation = 0;
  let timing = null;    // the dump whose time is being set

  const list = () => dumps.map((d) => d.dump);

  async function isDump(file) {
    if (!/\.txt$/i.test(file.name) || /^eqlog_/i.test(file.name) || file.size > MAX_BYTES) return false;
    if (GAME.test(file.name)) return true;
    try {
      return ROW.test(await file.slice(0, 256).text());
    } catch {
      return false;
    }
  }

  // A dump's file as the engine reads it: its time typed in (made), else its game name's, else the file's last change.
  function read(text, name, modified, made) {
    const game = GAME.exec(name);
    if (made) return reader('readDump', { text, fileName: game ? name : '', made, source: 'asked', utcOffset: zoneAt(made) });
    if (game) {
      const when = `${game[2]}-${game[3]}-${game[4]} ${game[5]}:${game[6]}:${game[7]}`;
      return reader('readDump', { text, fileName: name, made: '', source: 'name', utcOffset: zoneAt(when) });
    }
    return reader('readDump', { text, fileName: '', made: local(modified), source: 'modified',
      utcOffset: -new Date(modified).getTimezoneOffset() });
  }

  async function take(files, call) {
    reader = call;
    const rest = [], found = [];
    for (const file of files) (await isDump(file) ? found : rest).push(file);
    if (!found.length) return rest;
    problems = [];
    let added = 0;
    for (const file of found) {
      if (dumps.length >= MAX_DUMPS) {
        problems.push(`${file.name}: a raid takes at most ${MAX_DUMPS} raid dumps.`);
        continue;
      }
      try {
        const text = await file.text();
        const dump = await read(text, file.name, file.lastModified, '');
        if (dumps.some((d) => d.dump.id === dump.id)) continue;
        dumps.push({ dump, name: file.name, text, modified: file.lastModified });
        added++;
      } catch (error) {
        if (error?.cancelled) throw error;
        problems.push(`${file.name} isn't a raid dump: ${firstLine(error)}`);
      }
    }
    if (added) changed();
    else render();
    return rest;
  }

  async function retime(entry, made) {
    try {
      const dump = await read(entry.text, entry.name, entry.modified, made);
      problems = [];
      timing = null;
      if (dumps.some((d) => d !== entry && d.dump.id === dump.id)) dumps = dumps.filter((d) => d !== entry);
      else entry.dump = dump;
      changed();
    } catch (error) {
      if (error?.cancelled) return;
      problems = [`${entry.name}: ${firstLine(error)}`];
      render();
    }
  }

  function remove(entry) {
    dumps = dumps.filter((d) => d !== entry);
    problems = [];
    if (timing === entry) timing = null;
    changed();
  }

  function reset() {
    const had = dumps.length > 0;
    dumps = [];
    problems = [];
    timing = null;
    if (had) changed();
    else render();
  }

  function changed() {
    render();
    document.dispatchEvent(new CustomEvent('forge:dumps', { detail: { count: dumps.length } }));
    if (engine) place();
  }

  async function place() {
    const mine = ++generation;
    let got = null;
    try {
      got = await engine('supportRaid', { dumps: list() });
    } catch (error) {
      if (!error?.cancelled) console.error(error);
    }
    if (mine !== generation) return;
    overview = got;
    window.ForgeClasses?.known?.(got?.classes ?? null);
    render();
  }

  function show(call) {
    engine = reader = call;
    overview = null;
    place();
  }

  function clear() {
    engine = null;
    overview = null;
    generation++;
    window.ForgeClasses?.known?.(null);
    render();
  }

  // ---------- Drawing ----------

  function render() {
    const box = $('dumps');
    if (!box) return;
    const placed = new Map((overview?.dumps ?? []).map((d) => [d.id, d]));
    const start = parse(overview?.start);
    const items = dumps.map((entry) => {
      const d = entry.dump, where = placed.get(d.id);
      const groups = new Set(d.rows.filter((r) => r.group > 0).map((r) => r.group)).size;
      const server = GAME.exec(d.fileName ?? '')?.[1]?.toLowerCase();
      const label = d.fileName ?? entry.name;
      const made = stamp(parse(d.stamp));
      const note = !where ? null : where.problem
        ? el('span', { class: 'dump-problem' }, `Not used: ${where.problem}`)
        : el('span', { class: 'dump-placed' }, `On the raid's clock at ${stamp(start + where.at * 1000).slice(11)}, ` +
          `${(HOW[where.how] ?? (() => where.how))(where)}. ${plural(where.matched, 'raider')} of ${count(d.rows.length)} in the ` +
          'merged logs.');
      return el('li', { class: 'source dump', 'data-dump': d.id },
        el('span', { class: 'title' }, 'Raid dump', server ? el('span', { class: 'tag' }, `  ${server}`) : null),
        el('span', { class: 'side' }, `${plural(d.rows.length, 'raider')}, ${plural(groups, 'group')}`),
        el('button', { type: 'button', class: 'remove', title: `Remove ${label}`, 'aria-label': `Remove ${label}`,
          onclick: () => remove(entry) }, '×'),
        el('span', { class: 'detail' }, `${label} · made ${made}, ${SOURCE[d.source] ?? d.source}. `,
          d.source === 'name' || timing === entry ? null : el('button', { type: 'button', class: 'link dump-time', onclick: () => {
            timing = entry;
            render();
          } }, 'Set the time'),
          note ? el('br') : null, note),
        timing === entry ? timeForm(entry) : null);
    });
    for (const text of problems) items.push(el('li', { class: 'dump-error', role: 'alert' }, text));
    const asks = prompts(overview);
    if (asks) items.push(el('li', { class: 'dump-asks' }, asks));
    box.replaceChildren(...items);
    box.hidden = items.length === 0;
  }

  function timeForm(entry) {
    const input = el('input', { type: 'datetime-local', step: '1', value: stamp(parse(entry.dump.stamp)).replace(' ', 'T'),
      'aria-label': 'When the raid dump was made, on its maker\'s clock' });
    const use = () => {
      const v = input.value;
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(v) || !reader) return;
      retime(entry, v.replace('T', ' ') + (v.length === 16 ? ':00' : ''));
    };
    return el('div', { class: 'dump-form' },
      el('label', {}, 'Made at ', input),
      el('button', { type: 'button', onclick: use }, 'Use this time'),
      el('button', { type: 'button', class: 'link', onclick: () => {
        timing = null;
        render();
      } }, 'Cancel'),
      el('span', { class: 'hint' }, 'on the clock of whoever made it'));
  }

  // The notes of dumps not added yet: the game's "Outputfile Complete: RaidRoster_…" in a raider's log.
  function prompts(ov) {
    if (!ov?.notes?.length) return null;
    const start = parse(ov.start);
    const files = new Set(list().map((d) => d.fileName?.toLowerCase()).filter(Boolean));
    const pinned = new Set((ov.dumps ?? []).filter((d) => d.how === 'log').map((d) => `${d.dumper?.toLowerCase()}|${d.at}`));
    const notes = ov.notes.filter((n) => !files.has(n.file.toLowerCase()) && !pinned.has(`${n.dumper.toLowerCase()}|${n.at}`));
    if (!notes.length) return null;
    const pick = $('pick-files');
    return el('ul', { class: 'dump-notes' }, notes.map((n) => el('li', {},
      `${n.dumper} made a raid dump at ${ampm(start + n.at * 1000)}. Add it? `,
      pick ? el('button', { type: 'button', class: 'dump-add', onclick: () => pick.click() }, 'Add raid dump') : null,
      el('span', { class: 'hint' }, ` It's ${n.file} in ${n.dumper}'s EverQuest folder.`))));
  }

  window.ForgeDumps = { take, list, reset, prompts };
  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { dumps: { show, clear } });
})();
