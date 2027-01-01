// EQ Log Forge page: the Encounters view. After a merge it lists the bosses the raid fought, grouped by the game's raid
// they were part of: when each was fought, how many pulls it took, and when it died or that it didn't. Core works them
// out (RaidEncounters, via WebForge/Bridge.Encounters.cs or a raid page's encounters.json); this file only draws them.
// Choosing one picks its stretch of the raid on the coverage timeline and in Fights.
(function () {
  'use strict';

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (n) => String(n).padStart(2, '0');
  const hhmm = (stamp) => stamp.slice(11, 16);
  const day = (stamp) => `${MONTHS[Number(stamp.slice(5, 7)) - 1]} ${Number(stamp.slice(8, 10))}`;
  const seconds = (stamp) => Date.UTC(+stamp.slice(0, 4), +stamp.slice(5, 7) - 1, +stamp.slice(8, 10), +stamp.slice(11, 13),
    +stamp.slice(14, 16), +stamp.slice(17, 19)) / 1000;
  const duration = (s) => s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${pad(s % 60)}s`
    : `${Math.floor(s / 3600)}h ${pad(Math.floor(s / 60) % 60)}m`;
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  function icon(paths, className = 'icon') {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', className);
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }
  const crown = () => icon(['M3 18h18M4 16L3 7l5 4 4-6 4 6 5-4-1 9z']);
  const KILLED = ['M5 12.5l4.5 4.5L19 7.5'];
  const STANDING = ['M7 7l10 10M17 7L7 17'];

  let call = null;
  let generation = 0;
  let root = null;
  const state = { view: null, raid: null, range: null, suggest: true, storedFights: false };

  // engineCall: the page's engine call (app.js) or raid.js's stored results. result: the merge's RaidResult (its start
  // and end tell a pick of the whole raid apart). options.suggest false leaves out the suggested raid page name;
  // options.storedFights (raid pages, which can only show the stored fights) picks one stored fight of a boss rather
  // than its whole span.
  async function show(engineCall, result, options = {}) {
    call = engineCall;
    root = document.getElementById('encounters');
    if (!root) return;
    const mine = ++generation;
    state.view = null;
    state.range = null;
    state.raid = result ? { start: result.start, end: result.end } : null;
    state.suggest = options.suggest !== false;
    state.storedFights = options.storedFights === true;
    root.hidden = false;
    root.replaceChildren(head(), el('p', { class: 'hint loading-note' }, 'Finding the bosses…'));
    try {
      const view = await call('encounters');
      if (mine !== generation) return;
      if (!view) {
        root.hidden = true;
        return;
      }
      state.view = view;
      render();
    } catch (error) {
      if (mine !== generation || error?.cancelled) return;
      root.replaceChildren(head(), el('p', { class: 'notice error', role: 'alert' }, error?.message || String(error)));
    }
  }

  function clear() {
    generation++;
    state.view = null;
    state.range = null;
    if (!root) return;
    root.hidden = true;
    root.replaceChildren();
  }

  function head() {
    return el('div', { class: 'enc-head' },
      el('h2', {}, crown(), 'Encounters'),
      el('p', { class: 'hint' }, 'The named bosses the raid fought for a while, by the game\'s raid they belong to. ' +
        (state.storedFights ? 'Choose one to see its kill, or its last pull, on the coverage timeline and in Fights.'
          : 'Choose one to see its stretch on the coverage timeline and in Fights.')));
  }

  // Raids in the order the raid first fought in them; bosses outside any raid the game names go by their zone.
  function groups(rows) {
    const found = new Map();
    for (const row of rows) {
      const key = row.raid ? `raid:${row.raid}` : `zone:${row.zone ?? ''}`;
      if (!found.has(key)) found.set(key, { raid: row.raid, zones: [], rows: [] });
      const group = found.get(key);
      group.rows.push(row);
      if (row.zone && !group.zones.includes(row.zone)) group.zones.push(row.zone);
    }
    return [...found.values()];
  }

  function render() {
    const view = state.view;
    const rows = view.encounters;
    if (!rows.length) {
      root.replaceChildren(head(), el('p', { class: 'notice' }, 'No boss found: no named NPC was fought for long in this ' +
        'raid. Trash and short pulls are left out.'));
      return;
    }
    const killed = rows.filter((r) => r.killed).length;
    const raids = new Set(rows.map((r) => r.raid).filter(Boolean)).size;
    const summary = el('div', { class: 'enc-stats' },
      stat(String(rows.length), rows.length === 1 ? 'Encounter' : 'Encounters'),
      stat(String(killed), 'Killed', killed ? 'good' : null),
      rows.length > killed ? stat(String(rows.length - killed), 'Not killed', 'bad') : null,
      raids ? stat(String(raids), raids === 1 ? 'Raid' : 'Raids') : null);
    const suggest = state.suggest && view.title ? el('p', { class: 'enc-title' },
      el('span', { class: 'label' }, 'Name for a raid page'), el('span', { class: 'value' }, view.title),
      navigator.clipboard ? el('button', { type: 'button', class: 'link', title: 'Copy this name',
        onclick: async (event) => {
          const button = event.currentTarget;
          try {
            await navigator.clipboard.writeText(view.title);
            button.textContent = 'Copied';
          } catch {
            button.textContent = 'Copy failed';
          }
          setTimeout(() => { button.textContent = 'Copy'; }, 1500);
        } }, 'Copy') : null) : null;
    root.replaceChildren(...[head(), summary, suggest, el('div', { class: 'enc-groups' }, groups(rows).map(group))].filter(Boolean));
    mark();
  }

  function stat(value, label, tone) {
    return el('div', { class: `enc-stat${tone ? ` ${tone}` : ''}` }, el('span', { class: 'value' }, value),
      el('span', { class: 'label' }, label));
  }

  function group(g) {
    const killed = g.rows.filter((r) => r.killed).length;
    const zones = g.zones.map(zone);
    const full = g.zones.filter((z) => zone(z) !== z);
    return el('section', { class: `enc-group${g.raid ? '' : ' other'}` },
      el('header', { class: 'enc-group-head' },
        el('span', { class: 'kind' }, g.raid ? 'Raid' : 'Named'),
        el('h3', { title: g.raid ? null : zoneTitle(g.zones[0]) }, g.raid ?? zones[0] ?? 'Zone not seen'),
        g.raid && g.zones.length ? el('span', { class: 'zone', title: full.length ? g.zones.join(' · ') : null }, zones.join(' · ')) : null,
        el('span', { class: 'side' }, `${killed} of ${g.rows.length} killed`)),
      el('ol', { class: 'enc-rows' }, g.rows.map((r) => el('li', {}, row(r)))));
  }

  // A zone as shown (a guild hall's address as "Guild Hall", zones.js), and its full name for hovering.
  const zone = (name) => window.ForgeZones?.short(name) ?? name;
  const zoneTitle = (name) => window.ForgeZones?.title(name) ?? null;

  function row(r) {
    const span = Math.max(0, seconds(r.end) - seconds(r.start));
    const sameDay = (a, b) => a.slice(0, 10) === b.slice(0, 10);
    const range = `${hhmm(r.start)}–${sameDay(r.start, r.end) ? '' : `${day(r.end)} `}${hhmm(r.end)}`;
    // A raid fought with no boss found in it is named after the raid.
    const wholeRaid = r.raid && r.name === r.raid;
    return el('button', {
      type: 'button', class: `enc-row ${r.killed ? 'killed' : 'standing'}`,
      title: state.storedFights ? 'Show its kill, or its last pull, on the timeline and in Fights' : 'Show this fight on the timeline and in Fights',
      'data-start': r.start, 'data-end': r.end, 'data-name': r.name, 'data-raid': r.raid ?? '', 'data-zone': r.zone ?? '',
      'data-attempts': r.attempts, 'data-killed': r.killed ?? '', onclick: () => pick(r)
    },
      el('span', { class: 'mark' }, icon(r.killed ? KILLED : STANDING, 'enc-mark')),
      el('span', { class: 'who' }, el('span', { class: 'name' }, r.name),
        el('span', { class: 'sub', title: wholeRaid ? null : zoneTitle(r.zone) }, wholeRaid ? 'No boss found in it' : r.zone ? zone(r.zone) : 'Zone not seen')),
      el('span', { class: 'when' }, el('span', { class: 'range', title: `${day(r.start)} ${r.start.slice(11)} – ${day(r.end)} ${r.end.slice(11)}` }, range),
        el('span', { class: 'sub' }, duration(span))),
      el('span', { class: 'tries' }, plural(r.attempts, 'attempt')),
      el('span', { class: `result ${r.killed ? 'killed' : 'standing'}` },
        r.killed ? ['Killed ', el('b', {}, r.killed.slice(11))] : 'Not killed'));
  }

  async function pick(r) {
    const mine = generation;
    const range = state.storedFights ? await storedFight(r) : { start: r.start, end: r.end };
    if (mine !== generation) return;
    state.range = range;
    mark();
    document.dispatchEvent(new CustomEvent('forge:select-range', { detail: { ...range, source: 'encounters' } }));
  }

  // A raid page shows only the stored fights: the one the boss died in, else the last one within its span, else the
  // last one overlapping it. Without any, the whole span (Fights then says what it can show).
  async function storedFight(r) {
    let fights = [];
    try {
      fights = (await call('fights'))?.fights ?? [];
    } catch {
      // Fights shows its own error.
    }
    const last = (list) => list.length ? list.reduce((a, b) => (b.end > a.end ? b : a)) : null;
    const fight = (r.killed && fights.find((f) => f.start <= r.killed && r.killed <= f.end))
      ?? last(fights.filter((f) => f.start >= r.start && f.end <= r.end))
      ?? last(fights.filter((f) => f.start <= r.end && f.end >= r.start));
    return fight ? { start: fight.start, end: fight.end } : { start: r.start, end: r.end };
  }

  // A boss is marked while the range picked here or in another view overlaps its fight.
  function mark() {
    const range = state.range;
    for (const button of root?.querySelectorAll('.enc-row') ?? []) {
      const on = !!range && button.dataset.start <= range.end && button.dataset.end >= range.start;
      button.classList.toggle('picked', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  document.addEventListener('forge:select-range', (event) => {
    const { start, end, source } = event.detail ?? {};
    if (source === 'encounters' || typeof start !== 'string' || typeof end !== 'string' || !state.view) return;
    const raid = state.raid;
    // Going back to the whole raid picks nothing in particular.
    state.range = raid && start <= raid.start && end >= raid.end ? null : { start, end };
    mark();
  });

  window.ForgeViews = window.ForgeViews || {};
  window.ForgeViews.encounters = { show, clear };
})();
