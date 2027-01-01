// EQ Log Forge: raid dumps on a shared raid page (raid.html). A raid dump (EverQuest's /outputfile raid, saved as
// RaidRoster_<server>-<yyyyMMdd>-<HHmmss>.txt in the game's folder) lists every raider's group, level, class and raid rank
// at the moment it was made, so the Support tab's groups are exact then (Core/RaidGroups.cs). Anyone can add one in the Logs
// tab, or by dropping it on the page; the server keeps only its rows (Server/RaidApi.Dumps.cs) and merges the raid again
// with it, and the raid's creator can remove one. When it was made comes from its file name (its maker's clock); a renamed
// one asks, starting from when the file last changed, which copies and downloads move. After a merge each dump says where
// it fell on the raid's clock (support.json), and the game's notes of dumps not added yet ("Outputfile Complete:
// RaidRoster_…" in a raider's log) ask for them.
//
//   ForgeDumps.list() -> [] (a raid page's dumps are merged in on the server); prompts(overview) -> "Linar made a raid dump
//   at 7:42 PM. Add it?" for the notes of dumps not added, or null.
//   ForgeViews.dumps.show(call) / clear(): where each dump fell in the merge shown, and the classes the dumps give
//   (ForgeClasses.known).
(function () {
  'use strict';

  const { el, api, store } = window.ForgeRaidsUi;
  const MAX_BYTES = 16 * 1024;   // RaidDumps.MaxBytes
  // The game's name (RaidDumps.FileName), a browser's " (1)" allowed.
  const GAME = /^RaidRoster_([A-Za-z0-9]{1,32})-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(?: \(\d{1,3}\))?\.txt$/i;
  const SOURCE = {
    name: 'from its file name',
    modified: 'from when the file last changed (copies and downloads change that)',
    asked: 'as typed in when it was added'
  };
  const HOW = {
    log: (d) => `to the second by the game's note in ${d.dumper}'s log`,
    zone: () => 'by its maker\'s time zone',
    clock: () => 'taken to be on the raid\'s clock'
  };

  const $ = (id) => document.getElementById(id);
  const page = () => window.ForgeRaidPage ?? null;
  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
  // 'yyyy-MM-dd HH:mm:ss' as if UTC, and back.
  const parse = (text) => {
    const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)$/.exec(text ?? '');
    return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
  };
  const stamp = (ms) => {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:` +
      pad(d.getUTCSeconds());
  };
  // This computer's local time of a moment, and its time zone (minutes east of UTC) at a local time, as uploads give it.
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

  let overview = null;    // the merge shown's SupportRaid (support.json), null before one or for a raid built before it
  let generation = 0;
  let busy = false;
  let said = [];          // what the last add or removal came to: { text, bad }
  let asking = [];        // renamed dumps waiting for when they were made: { name, text, modified }
  let parts = null;       // the section's lasting parts, so a poll's redraw keeps a time half typed
  let input = null;       // the file picker

  const dumpsOf = (r) => Array.isArray(r?.dumps) ? r.dumps : null;

  // ---------- Adding and removing ----------

  async function add(files) {
    const p = page();
    if (!p || !dumpsOf(p.raid()) || busy) return;
    said = [];
    busy = true;
    render();
    try {
      for (const file of files) {
        if (file.size > MAX_BYTES) {
          said.push({ text: `${file.name} is too big for a raid dump.`, bad: true });
          continue;
        }
        let text;
        try {
          text = await file.text();
        } catch {
          said.push({ text: `${file.name} couldn't be read.`, bad: true });
          continue;
        }
        const game = GAME.exec(file.name);
        if (game) {
          const made = `${game[2]}-${game[3]}-${game[4]} ${game[5]}:${game[6]}:${game[7]}`;
          await post({ fileName: file.name, made: '', source: 'name', utcOffset: zoneAt(made), text }, file.name);
        } else {
          asking.push({ name: file.name, text, modified: file.lastModified });
        }
      }
    } finally {
      busy = false;
    }
    render();
    p.reload();
    $('raid-dumps')?.scrollIntoView({ block: 'nearest' });
  }

  // Sends one dump; the raid comes back with its list.
  async function post(body, name) {
    const p = page();
    const before = new Set((dumpsOf(p.raid()) ?? []).map((d) => d.id));
    try {
      const raid = await api('POST', `raids/${encodeURIComponent(p.id)}/dumps`, body);
      const added = (dumpsOf(raid) ?? []).filter((d) => !before.has(d.id));
      said.push({ text: added.length
        ? `Added ${name}: ${plural(added[0].raiders, 'raider')} in ${plural(added[0].groups, 'group')}. The raid is merged again ` +
          'with it in a moment.'
        : `${name} was already added.` });
    } catch (e) {
      said.push({ text: `${name}: ${e.message}`, bad: true });
    }
  }

  async function timed(entry, made, source) {
    const p = page();
    if (!p || busy) return;
    asking = asking.filter((a) => a !== entry);
    said = [];
    busy = true;
    render();
    try {
      await post({ fileName: entry.name, made, source, utcOffset: zoneAt(made), text: entry.text }, entry.name);
    } finally {
      busy = false;
    }
    render();
    p.reload();
  }

  async function remove(dump) {
    const p = page();
    const label = dump.fileName ?? `the raid dump made ${dump.made}`;
    if (!p || busy || !confirm(`Remove ${label} from this raid? The raid is merged again without it.`)) return;
    said = [];
    busy = true;
    render();
    try {
      await api('DELETE', `raids/${encodeURIComponent(p.id)}/dumps/${encodeURIComponent(dump.id)}`, undefined, store.editToken(p.id));
      said.push({ text: `Removed ${label}. The raid is merged again without it in a moment.` });
    } catch (e) {
      said.push({ text: e.message, bad: true });
    } finally {
      busy = false;
    }
    render();
    p.reload();
  }

  function pick() {
    input?.click();
  }

  // ---------- Where the merge shown placed them ----------

  async function show(call) {
    const mine = ++generation;
    let got = null;
    try {
      got = await call('supportRaid', {});
    } catch (error) {
      if (!error?.cancelled) console.error(error);
    }
    if (mine !== generation) return;
    overview = got ?? null;
    window.ForgeClasses?.known?.(overview?.classes ?? null);
    render();
  }

  function clear() {
    generation++;
    overview = null;
    window.ForgeClasses?.known?.(null);
    render();
  }

  // ---------- Drawing ----------

  function render() {
    const box = $('raid-dumps');
    const r = page()?.raid();
    const dumps = dumpsOf(r);
    if (!box) return;
    // A raid server from before raid dumps has none to list and takes none.
    if (!dumps) {
      box.hidden = true;
      return;
    }
    if (!parts) {
      input = el('input', { type: 'file', id: 'dump-file', accept: '.txt,text/plain', multiple: true, hidden: true });
      input.addEventListener('change', () => {
        const files = [...input.files];
        input.value = '';
        if (files.length) add(files);
      });
      parts = {
        list: el('ul', { class: 'sources dumps', id: 'dump-list' }),
        form: el('div', { class: 'dump-asked' }),
        asked: null,
        add: el('button', { type: 'button', id: 'dump-add', onclick: pick }, 'Add raid dump'),
        sending: el('span', { class: 'muted', role: 'status' })
      };
      box.replaceChildren(
        el('h2', {}, 'Raid dumps'),
        el('p', { class: 'hint' }, 'A raid dump gives the Support tab every group exactly, and everyone\'s class. In EverQuest type ',
          el('code', {}, '/outputfile raid'), ' during the raid: it saves ', el('code', {}, 'RaidRoster_<server>-<date>-<time>.txt'),
          ' in your EverQuest folder. Add it here or drop it on the page. Only its names, levels, classes, groups and raid ranks ' +
          'are kept.'),
        parts.list, parts.form,
        el('div', { class: 'actions' }, input, parts.add, parts.sending));
    }

    const placed = new Map((overview?.dumps ?? []).map((d) => [d.id, d]));
    const start = parse(overview?.start);
    const merging = r.uploads.some((u) => u.state === 'ready');
    const items = dumps.map((d) => {
      const where = placed.get(d.id);
      const server = GAME.exec(d.fileName ?? '')?.[1]?.toLowerCase();
      const label = d.fileName ?? 'A renamed raid dump';
      const note = where
        ? where.problem
          ? el('span', { class: 'dump-problem' }, `Not used: ${where.problem}`)
          : el('span', { class: 'dump-placed' }, `On the raid's clock at ${stamp(start + where.at * 1000).slice(11)}, ` +
            `${(HOW[where.how] ?? (() => where.how))(where)}. ${plural(where.matched, 'raider')} of ${count(d.raiders)} in the ` +
            'merged logs.')
        : el('span', { class: 'muted' }, merging ? 'It goes into the next merge.' : 'It is used once the raid has logs.');
      return el('li', { class: 'source dump', 'data-dump': d.id },
        el('span', { class: 'title' }, 'Raid dump', server ? el('span', { class: 'tag' }, `  ${server}`) : null),
        el('span', { class: 'side' }, `${plural(d.raiders, 'raider')}, ${plural(d.groups, 'group')}`),
        r.editor
          ? el('button', { type: 'button', class: 'remove', title: `Remove ${label}`, 'aria-label': `Remove ${label}`,
            disabled: busy, onclick: () => remove(d) }, '×')
          : el('span', {}),
        el('span', { class: 'detail' }, `${label} · made ${d.made}, ${SOURCE[d.source] ?? d.source}.`, el('br'), note));
    });
    for (const s of said) items.push(el('li', { class: s.bad ? 'dump-error' : 'dump-said', role: s.bad ? 'alert' : 'status' }, s.text));
    const asks = prompts(overview);
    if (asks) items.push(el('li', { class: 'dump-asks' }, asks));
    parts.list.replaceChildren(...items);
    parts.list.hidden = items.length === 0;

    const entry = asking[0] ?? null;
    if (parts.asked !== entry) {
      parts.asked = entry;
      parts.form.replaceChildren(...(entry ? [timeForm(entry)] : []));
    }
    parts.form.hidden = !entry;
    for (const button of parts.form.querySelectorAll('button')) button.disabled = busy;
    parts.add.disabled = busy;
    parts.sending.textContent = busy ? 'Sending…' : '';
    box.hidden = false;
  }

  // A renamed dump's name doesn't say when it was made: asked, starting from when the file last changed.
  function timeForm(entry) {
    const guess = local(entry.modified).replace(' ', 'T');
    const field = el('input', { type: 'datetime-local', step: '1', value: guess,
      'aria-label': 'When the raid dump was made, on its maker\'s clock' });
    const use = () => {
      const v = field.value;
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(v)) return;
      const made = v.replace('T', ' ') + (v.length === 16 ? ':00' : '');
      timed(entry, made, v === guess ? 'modified' : 'asked');
    };
    return el('div', { class: 'dump-form' },
      el('p', { class: 'hint' }, `${entry.name} was renamed, so its name doesn't say when it was made. This is when the file last ` +
        'changed, which copies and downloads change: set when the raid dump was made, on the clock of whoever made it.'),
      el('label', {}, 'Made at ', field),
      el('button', { type: 'button', onclick: use }, 'Add it'),
      el('button', { type: 'button', class: 'link', onclick: () => {
        asking = asking.filter((a) => a !== entry);
        render();
      } }, 'Cancel'));
  }

  // The notes of dumps not added yet: the game's "Outputfile Complete: RaidRoster_…" in a raider's log.
  function prompts(ov) {
    const dumps = dumpsOf(page()?.raid());
    if (!ov?.notes?.length || !dumps) return null;
    const start = parse(ov.start);
    const files = new Set(dumps.map((d) => d.fileName?.toLowerCase()).filter(Boolean));
    const pinned = new Set((ov.dumps ?? []).filter((d) => d.how === 'log').map((d) => `${d.dumper?.toLowerCase()}|${d.at}`));
    const notes = ov.notes.filter((n) => !files.has(n.file.toLowerCase()) && !pinned.has(`${n.dumper.toLowerCase()}|${n.at}`));
    if (!notes.length) return null;
    return el('ul', { class: 'dump-notes' }, notes.map((n) => el('li', {},
      `${n.dumper} made a raid dump at ${ampm(start + n.at * 1000)}. Add it? `,
      el('button', { type: 'button', class: 'dump-add', onclick: () => {
        document.dispatchEvent(new CustomEvent('forge:open', { detail: { tab: 'logs' } }));
        pick();
      } }, 'Add raid dump'),
      el('span', { class: 'hint' }, ` It's ${n.file} in ${n.dumper}'s EverQuest folder.`))));
  }

  // Raid dumps dropped on the page are added here; when nothing else was dropped, the log view (send.js) never sees them.
  document.addEventListener('drop', (event) => {
    const files = [...(event.dataTransfer?.files ?? [])];
    const dumps = files.filter((f) => GAME.test(f.name));
    if (!dumps.length || $('uploads')?.hidden || !dumpsOf(page()?.raid())) return;
    if (dumps.length === files.length) {
      event.preventDefault();
      event.stopPropagation();
    }
    add(dumps);
  }, true);

  // raid.js comes after this file.
  document.addEventListener('DOMContentLoaded', () => {
    page()?.changed(render);
    render();
  });

  window.ForgeDumps = { list: () => [], prompts };
  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { dumps: { show, clear } });
})();
