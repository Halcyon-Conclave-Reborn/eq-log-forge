// EQ Log Forge page: the Fights view. After a merge it lists the raid's fights (activity periods, as in the Windows
// app) and, for the chosen one or a range another view selects, compares what each log saw: damage dealt, damage taken
// and healing per actor, what the merge recovered, and the "What differed?" breakdown. The engine works out every
// figure (WebForge/Bridge.Fights.cs); this file only draws them.
(function () {
  'use strict';

  // The Windows app's log colors. Color is never the only cue: logs are always named too.
  const PALETTE = ['#62e8c2', '#87cefa', '#e69f00', '#cc79a7', '#f0e442', '#d55e00', '#56b4e9'];
  const color = (index) => index === -1 ? '#b0c4de' : index === -2 ? '#c0c0c0' : PALETTE[index % PALETTE.length];
  const AMOUNT_ROWS = 40;
  const EVENT_ROWS = 200;
  const MAX_EVENT_ROWS = 5000; // Bridge.Fights.cs MaxEventRows: WhatDiffered never returns more rows than this.
  const OUTSIDE_SPAN = 'Outside shared span';

  // ---------- Formatting (times are 'yyyy-MM-dd HH:mm:ss' on the reference clock) ----------

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => n.toLocaleString('en-US');
  const plus = (n) => n > 0 ? `+${count(n)}` : count(n);
  const signed = (n) => n > 0 ? `+${count(n)}` : n < 0 ? `-${count(-n)}` : '0';
  const percent = (share) => share === null || share === undefined || !Number.isFinite(share) ? '—'
    : share === 1 ? '100%' : `${(share * 100).toFixed(1)}%`;
  const ratio = (part, whole) => whole > 0 ? part / whole : null;
  const time = (stamp) => stamp.slice(11);
  const month = (stamp) => MONTHS[Number(stamp.slice(5, 7)) - 1];
  const when = (stamp) => `${month(stamp)} ${stamp.slice(8, 10)} ${time(stamp)}`;
  const brief = (stamp) => `${month(stamp)} ${Number(stamp.slice(8, 10))} ${time(stamp)}`;
  const day = (stamp) => `${month(stamp)} ${Number(stamp.slice(8, 10))}`;
  const duration = (s) => s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${pad(s % 60)}s`
    : `${Math.floor(s / 3600)}h ${pad(Math.floor(s / 60) % 60)}m`;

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

  // A bar's length, as a share of its track (CSSOM, which the page's Content-Security-Policy allows).
  function bar(className, share, tint) {
    const node = el('span', { class: className, 'aria-hidden': 'true' }, el('i'));
    node.style.setProperty('--w', `${Math.max(0, Math.min(1, share ?? 0)) * 100}%`);
    if (tint) node.style.setProperty('--c', tint);
    return node;
  }

  const dot = (index) => {
    const node = el('span', { class: 'dot', 'aria-hidden': 'true' });
    node.style.setProperty('--c', color(index));
    return node;
  };

  // ---------- Sortable tables ----------

  // columns: { key, label, title, num, value(row) for sorting, cell(row) -> text or node, className }.
  // sort: { key, dir } or null for the rows' own order. Numbers sort biggest first, text A to Z, on the first click.
  function sortable({ className, columns, rows, sort, onSort, pinned = [], decorate, limit = Infinity, caption }) {
    const head = el('tr', {}, columns.map((c) => {
      const active = sort?.key === c.key;
      return el('th', {
        class: [c.num ? 'num' : '', c.className ?? ''].join(' ').trim() || null, scope: 'col',
        'aria-sort': active ? (sort.dir > 0 ? 'ascending' : 'descending') : null
      }, el('button', { type: 'button', class: 'sort', 'data-key': c.key, title: c.title ?? `Sort by ${c.text ?? c.label}`,
        onclick: () => {
          onSort(c);
          // The table was drawn again; keep the keyboard on this column.
          document.querySelector(`table.${className} th button.sort[data-key="${c.key}"]`)?.focus();
        } },
        el('span', { class: 'heading' }, c.label),
        el('span', { class: 'arrow', 'aria-hidden': 'true' }, active ? (sort.dir > 0 ? '▲' : '▼') : '')));
    }));
    const body = el('tbody');
    const line = (row) => {
      const tr = el('tr', {}, columns.map((c) => {
        const content = c.cell ? c.cell(row) : count(c.value(row));
        return el('td', { class: [c.num ? 'num' : '', c.className ?? ''].join(' ').trim() || null }, content);
      }));
      decorate?.(tr, row);
      return tr;
    };
    for (const row of pinned) body.append(line(row));
    for (const row of sorted(rows, columns, sort).slice(0, limit)) body.append(line(row));
    return el('table', { class: `grid sortable ${className}` }, caption ? el('caption', {}, caption) : null, el('thead', {}, head), body);
  }

  function sorted(rows, columns, sort) {
    const column = sort && columns.find((c) => c.key === sort.key);
    if (!column) return rows;
    return rows.map((row, i) => ({ row, i, v: column.value(row) })).sort((a, b) => {
      const order = typeof a.v === 'string' ? a.v.localeCompare(b.v) : a.v - b.v;
      return order * sort.dir || a.i - b.i;
    }).map((x) => x.row);
  }

  function nextSort(current, column) {
    if (current?.key === column.key) return { key: column.key, dir: -current.dir };
    return { key: column.key, dir: column.num && !column.ascending ? -1 : 1 };
  }

  // ---------- State ----------

  let call = null;       // the page's engine call (app.js)
  let generation = 0;    // bumps with every merge and clear, so answers about an older raid are dropped
  let root = null;
  const state = {
    list: null,          // Bridge FightList
    fightSort: null,     // null: in order
    selected: null,      // { start, end, number, whole }
    detail: null,        // Bridge FightDetail for the selection
    detailTicket: 0,
    metric: 'dealt',
    amountSort: null,    // null: the Windows app's order (most added to the reference log first)
    logSort: null,
    find: '',
    all: false,
    actor: null,
    picks: null,         // the stretches the segment picker chose (segments.js), or null for all of them
    pending: null        // a range another view chose before the fights arrived
  };
  const parts = {};      // the card's long-lived elements
  let differs = true;    // whether What differed? is offered

  // Calls the engine for the current raid. Resolves to null if the raid changed or the engine was restarted meanwhile.
  async function request(command, args, errorBox) {
    const mine = generation;
    try {
      const result = await call(command, args);
      if (mine !== generation) return null;
      errorBox.hidden = true;
      return result;
    } catch (error) {
      if (mine === generation && !error.cancelled) {
        errorBox.hidden = false;
        errorBox.textContent = error.message || String(error);
      }
      return null;
    }
  }

  // ---------- Showing and clearing (called by app.js) ----------

  // options.differ false leaves out What differed?, for pages whose engine can't answer it (raid.html).
  async function show(engineCall, result, options = {}) {
    call = engineCall;
    differs = options.differ !== false;
    root = document.getElementById('fights');
    const mine = ++generation;
    reset();
    root.hidden = false;
    parts.list.replaceChildren(el('p', { class: 'hint loading-note' }, 'Finding the fights…'));
    const list = await request('fights', {}, parts.error);
    if (mine !== generation) return;
    // The segment picker (segments.js) sits at the top of the report, above every tab.
    const picker = () => window.ForgeViews?.segments?.show(call, document.getElementById('segments') ?? parts.segments);
    if (!list) {
      picker();
      return;
    }
    state.list = list;
    if (list.fights.length === 0) {
      parts.list.replaceChildren(el('p', { class: 'notice' }, `No combat in this window, so there are no fights to compare.`));
      picker();
      return;
    }
    const range = state.pending ?? { start: list.start, end: list.end };
    state.pending = null;
    renderList();
    select(range, { announce: false, reveal: true });
    picker();
  }

  function clear() {
    generation++;
    if (!root) return;
    reset();
    root.hidden = true;
  }

  function reset() {
    if (parts.differ?.dialog.open) parts.differ.dialog.close();
    Object.assign(state, {
      list: null, fightSort: null, selected: null, detail: null, metric: 'dealt', amountSort: null, logSort: null, find: '',
      all: false, actor: null, picks: null, pending: null
    });
    window.ForgeViews?.segments?.clear();
    parts.error = el('p', { class: 'notice error', role: 'alert', hidden: true });
    parts.segments = document.getElementById('segments') ? null : el('section', { class: 'seg', hidden: true });
    parts.list = el('div', { class: 'fight-list' });
    parts.detail = el('div', { class: 'fight-detail' });
    root.replaceChildren(
      el('div', { class: 'fights-head' },
        el('h2', {}, swords(), 'Fights'),
        el('p', { class: 'hint' }, 'Combat separated by more than 45 seconds. Labels show the most damaged target, not a ' +
          'boss verdict. Choose a fight to compare what each log saw.')),
      el('div', { class: 'caveat', role: 'note' },
        el('b', {}, 'About these numbers. '),
        "They're raw amounts added up from the merged log, so they include NPCs, pets are not folded into their " +
        "owners, and they are not EQLogParser's classified totals. For the parse itself, open the master log in " +
        'EQLogParser.'),
      ...(parts.segments ? [parts.segments] : []), parts.error, parts.list, parts.detail);
  }

  function swords() {
    const ns = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(ns, 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('class', 'icon');
    icon.setAttribute('aria-hidden', 'true');
    for (const d of ['M4 4l10 10M4 4h4M4 4v4M12 16l4-4M14 18l4 2-2-4', 'M20 4L10 14M20 4h-4M20 4v4M12 16l-4-4M10 18l-4 2 2-4']) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      icon.append(path);
    }
    return icon;
  }

  // ---------- Choosing a fight ----------

  function wholeRaid() {
    const list = state.list;
    return { number: null, start: list.start, end: list.end, seconds: list.seconds, target: 'Whole raid', events: list.events,
      seen: list.seen, whole: true };
  }

  async function select(range, { announce = true, reveal = false } = {}) {
    if (!state.list) {
      state.pending = range;
      return;
    }
    const list = state.list;
    const fight = list.fights.find((f) => f.start === range.start && f.end === range.end);
    state.selected = { start: range.start, end: range.end, number: fight?.number ?? null,
      whole: range.start === list.start && range.end === list.end };
    state.actor = null;
    state.all = false;
    markChosen(reveal);
    if (announce) {
      document.dispatchEvent(new CustomEvent('forge:select-range', { detail: { start: range.start, end: range.end, source: 'fights' } }));
    }
    const ticket = ++state.detailTicket;
    parts.detail.classList.add('loading');
    parts.detail.setAttribute('aria-busy', 'true');
    const detail = await request('fight', { start: range.start, end: range.end }, parts.error);
    if (ticket !== state.detailTicket) return;
    parts.detail.classList.remove('loading');
    parts.detail.removeAttribute('aria-busy');
    if (!detail) return;
    state.detail = detail;
    renderDetail();
  }

  // Another view (the timeline, say) chose a time range.
  document.addEventListener('forge:select-range', (event) => {
    const { start, end, source } = event.detail ?? {};
    if (source === 'fights' || !call || !root || root.hidden || typeof start !== 'string' || typeof end !== 'string') return;
    if (state.selected?.start === start && state.selected?.end === end) return;
    select({ start, end }, { announce: false, reveal: true });
  });

  // The segment picker (segments.js) chose some stretches: the list shows only the fights they touch.
  document.addEventListener('forge:select-segments', (event) => {
    const { ranges, fights, all } = event.detail ?? {};
    if (!state.list || !Array.isArray(ranges)) return;
    state.picks = all ? null : { ranges, fights: Array.isArray(fights) ? new Set(fights) : null };
    renderList();
  });

  function picked(f) {
    const picks = state.picks;
    if (!picks) return true;
    if (picks.fights) return picks.fights.has(f.number);
    return picks.ranges.some((r) => f.start <= r.end && f.end >= r.start);
  }

  // The fight before or after the selection; for a range that isn't a fight, the nearest one starting before or after it.
  function neighbour(offset) {
    const fights = state.list.fights;
    const selected = state.selected;
    const at = fights.findIndex((f) => f.number === selected.number);
    if (at >= 0) return fights[at + offset];
    return offset > 0 ? fights.find((f) => f.start >= selected.start) : fights.findLast((f) => f.start < selected.start);
  }

  function step(offset) {
    const next = neighbour(offset);
    if (next) select(next, { reveal: true });
  }

  // ---------- The fight list ----------

  function fightColumns() {
    const list = state.list;
    return [
      { key: 'number', label: '#', num: true, ascending: true, title: 'Sort in order', value: (f) => f.number ?? 0, cell: (f) => f.number ?? '' },
      { key: 'start', label: 'Start', ascending: true, value: (f) => f.start,
        cell: (f) => el('span', { title: `${when(f.start)} – ${when(f.end)}` }, time(f.start)) },
      { key: 'seconds', label: 'Duration', num: true, value: (f) => f.seconds, cell: (f) => duration(f.seconds) },
      { key: 'target', label: 'Leading target', className: 'target', value: (f) => f.target.toLowerCase(),
        cell: (f) => f.whole ? el('b', {}, 'Whole raid') : f.target },
      { key: 'events', label: 'Combat events', num: true, value: (f) => f.events },
      ...list.logs.map((name, i) => ({
        key: `log${i}`, label: [dot(i), name], text: name, num: true, className: 'log',
        title: `How much of each fight's combat ${name}'s log recorded`,
        value: (f) => ratio(f.seen[i], f.events) ?? -1,
        cell: (f) => el('span', { class: 'cover', title: `${name} saw ${count(f.seen[i])} of ${count(f.events)} combat events` },
          el('span', {}, percent(ratio(f.seen[i], f.events))), bar('mini', ratio(f.seen[i], f.events), color(i)))
      }))
    ];
  }

  function renderList() {
    const list = state.list;
    const rows = list.fights.filter(picked);
    const table = sortable({
      className: 'fights-table', columns: fightColumns(), rows, sort: state.fightSort, pinned: [wholeRaid()],
      onSort: (c) => { state.fightSort = nextSort(state.fightSort, c); renderList(); },
      decorate: (tr, f) => {
        tr.className = `fight-row${f.whole ? ' whole' : ''}`;
        tr.tabIndex = 0;
        tr.dataset.start = f.start;
        tr.dataset.end = f.end;
        tr.dataset.events = f.events;
        tr.addEventListener('click', () => select(f));
        tr.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          select(f);
        });
      }
    });
    const scroller = parts.list.querySelector('.scroll');
    const top = scroller?.scrollTop ?? 0;
    const fresh = el('div', { class: 'scroll fights-scroll' }, table);
    parts.list.replaceChildren(
      el('p', { class: 'hint list-note' }, (state.picks ? `${count(rows.length)} of ` : '') +
        `${count(list.fights.length)} ${list.fights.length === 1 ? 'fight' : 'fights'}` +
        (state.picks ? ', the ones picked above' : '') +
        (list.logs.length > 1 ? '. Each log\'s column is how much of the fight\'s combat it recorded.' : '.')),
      fresh);
    fresh.scrollTop = top;
    markChosen(false);
  }

  // Marks the chosen fight's row, if it is one, and scrolls the list (not the page) to show it when asked.
  function markChosen(reveal) {
    const selected = state.selected;
    let chosen = null;
    for (const tr of parts.list.querySelectorAll('tr.fight-row')) {
      const on = !!selected && tr.dataset.start === selected.start && tr.dataset.end === selected.end;
      tr.classList.toggle('chosen', on);
      tr.setAttribute('aria-selected', on ? 'true' : 'false');
      if (on) chosen = tr;
    }
    const scroller = parts.list.querySelector('.scroll');
    if (!reveal || !chosen || !scroller) return;
    const row = chosen.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    const head = scroller.querySelector('thead')?.getBoundingClientRect().height ?? 0;
    if (row.top < view.top + head || row.bottom > view.bottom) scroller.scrollTop += row.top - view.top - head;
  }

  // ---------- The chosen fight ----------

  // Columns of the amounts table after the actor and per-log ones. To show another figure for each actor (such as
  // EQLogParser-identical DPS), add it to FightAmount in Bridge.Fights.cs and a column here.
  const AMOUNT_COLUMNS = [
    { key: 'union', label: 'Union', title: 'Everything the merged logs saw', value: (r) => r.union },
    { key: 'missing', label: (list) => `+ vs ${list.logs[0]}`, title: (list) => `What the merge added to ${list.logs[0]}'s log`,
      value: (r) => r.missing, cell: (r) => plus(r.missing), className: 'gain' },
    { key: 'uncertain', label: 'Uncertain', title: 'Uncertain one-second matches, counted once', value: (r) => r.uncertain },
    { key: 'low', label: 'Low', title: 'Union if every possible-lag pair were one event recorded late', value: (r) => r.low },
    { key: 'high', label: 'High', title: 'Union if every uncertain one-second match were two separate events', value: (r) => r.high }
  ];

  function amountColumns(metric) {
    const list = state.list;
    const single = list.logs.length < 2;
    const total = (r) => single ? r.seen[0] : r.union;
    const top = Math.max(1, ...metric.rows.map(total));
    return [
      { key: 'actor', label: metric.who, className: 'actor', value: (r) => r.actor.toLowerCase(),
        cell: (r) => [bar('meter', total(r) / top), el('span', { class: 'name' }, r.actor)] },
      ...list.logs.map((name, i) => ({ key: `seen${i}`, label: [dot(i), name], text: name, num: true, className: 'log',
        title: `What ${name}'s log saw`, value: (r) => r.seen[i] })),
      ...(single ? [] : AMOUNT_COLUMNS.map((c) => ({ ...c, num: true,
        label: typeof c.label === 'function' ? c.label(list) : c.label,
        title: typeof c.title === 'function' ? c.title(list) : c.title })))
    ];
  }

  function renderDetail() {
    const list = state.list;
    const d = state.detail;
    const selected = state.selected;
    const single = list.logs.length < 2;
    const metric = d.metrics.find((m) => m.key === state.metric) ?? d.metrics[0];
    const fight = selected.number ? list.fights.find((f) => f.number === selected.number) : null;
    parts.detail.dataset.start = d.start;
    parts.detail.dataset.end = d.end;
    parts.detail.dataset.metric = metric.key;

    const kicker = fight ? `Fight ${fight.number} of ${list.fights.length}` : selected.whole ? 'Whole raid'
      : 'Selected interval';
    const title = fight ? fight.target : selected.whole ? `All ${count(list.fights.length)} fights` : `${time(d.start)} – ${time(d.end)}`;
    const previous = neighbour(-1);
    const following = neighbour(1);
    const nav = el('div', { class: 'fight-nav' },
      el('button', { type: 'button', 'data-focus': 'previous', onclick: () => step(-1), hidden: !previous,
        title: previous ? `Fight ${previous.number}: ${previous.target} at ${time(previous.start)}` : null }, '‹ Previous'),
      el('button', { type: 'button', 'data-focus': 'next', onclick: () => step(1), hidden: !following,
        title: following ? `Fight ${following.number}: ${following.target} at ${time(following.start)}` : null }, 'Next ›'),
      selected.whole ? null : el('button', { type: 'button', 'data-focus': 'whole',
        onclick: () => select({ start: list.start, end: list.end }, { reveal: true }) }, 'Whole raid'));

    const tabs = el('div', { class: 'metric-tabs', role: 'tablist', 'aria-label': 'What to compare' }, d.metrics.map((m) =>
      el('button', { type: 'button', role: 'tab', 'aria-selected': m.key === metric.key ? 'true' : 'false',
        class: m.key === metric.key ? 'on' : null, 'data-focus': `metric-${m.key}`,
        onclick: () => { state.metric = m.key; state.actor = null; state.all = false; state.amountSort = null; renderDetail(); }
      }, m.name)));

    // Drawing again mustn't drop the keyboard user's place.
    const focused = parts.detail.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    parts.detail.replaceChildren(
      el('div', { class: 'fight-head' },
        el('div', {},
          el('div', { class: 'kicker' }, kicker),
          el('h3', {}, title),
          el('div', { class: 'meta' },
            `${day(d.start)} · ${time(d.start)} – ${time(d.end)} · ${duration(d.seconds)} · ${count(d.events)} combat events`)),
        nav),
      el('p', { class: 'hint scope' }, single ? `Recorded   ${brief(d.start)} – ${brief(d.end)}`
        : `Comparing   ${brief(d.start)} – ${brief(d.end)}     /     Export always covers the whole raid`),
      tabs,
      recovered(metric, single),
      amounts(metric, single));
    if (focused) {
      (parts.detail.querySelector(`[data-focus="${focused}"]:not([hidden])`) ??
        parts.detail.querySelector('.fight-nav button:not([hidden])'))?.focus();
    }
  }

  // What each log saw of the chosen fight, and what the merge recovered from the others that it missed.
  function recovered(metric, single) {
    const list = state.list;
    const d = state.detail;
    const rows = list.logs.map((name, i) => ({ name, i, seen: d.seen[i], missed: d.recovered[i], amount: metric.seen[i],
      added: metric.recovered[i] }));
    const columns = [
      { key: 'name', label: 'Log', value: (r) => r.i, ascending: true,
        cell: (r) => [dot(r.i), r.name, r.i === 0 ? el('span', { class: 'tag' }, ' reference clock') : null] },
      { key: 'seen', label: 'Combat events seen', num: true, className: 'share', value: (r) => r.seen,
        cell: (r) => el('span', { class: 'cover wide' }, bar('mini', ratio(r.seen, d.events), color(r.i)),
          el('span', {}, `${count(r.seen)} of ${count(d.events)}`), el('span', { class: 'pct' }, percent(ratio(r.seen, d.events)))) },
      ...(single ? [] : [{ key: 'missed', label: 'Recovered events', num: true, className: 'gain',
        title: 'Combat events this log missed that the other logs saw', value: (r) => r.missed, cell: (r) => plus(r.missed) }]),
      { key: 'amount', label: `${metric.name} seen`, num: true, className: 'share', value: (r) => r.amount,
        cell: (r) => el('span', { class: 'cover wide' }, bar('mini', ratio(r.amount, metric.union), color(r.i)),
          el('span', {}, count(r.amount)), el('span', { class: 'pct' }, percent(ratio(r.amount, metric.union)))) },
      ...(single ? [] : [{ key: 'added', label: `Recovered ${metric.measure}`, num: true, className: 'gain',
        title: `${metric.name} this log missed that the other logs saw`, value: (r) => r.added, cell: (r) => plus(r.added) }])
    ];
    const box = el('section', { class: 'panel recovered' },
      el('h4', {}, single ? 'What the log saw' : 'What the merge recovered'),
      el('p', { class: 'hint' }, single
        ? 'Only one log lined up, so there is nothing to recover. Coverage comparisons need two aligned logs.'
        : `How much of this fight each log recorded, and what the merge recovered from the other logs that it missed. ` +
          `Together the logs saw ${count(d.events)} combat events and ${count(metric.union)} ${metric.measure} ` +
          `(${metric.name.toLowerCase()}).`),
      el('div', { class: 'scroll' }, sortable({
        className: 'recovered-table', columns, rows, sort: state.logSort,
        onSort: (c) => { state.logSort = nextSort(state.logSort, c); box.replaceWith(recovered(metric, single)); }
      })));
    return box;
  }

  function amounts(metric, single) {
    const columns = amountColumns(metric);
    const find = state.find.trim().toLowerCase();
    const rows = find ? metric.rows.filter((r) => r.actor.toLowerCase().includes(find)) : metric.rows;
    const limit = state.all ? Infinity : AMOUNT_ROWS;
    const plain = single || !differs;
    const inspect = el('button', { type: 'button', class: 'inspect', hidden: plain,
      title: 'Compare the selected row\'s exact events in every log', onclick: () => state.actor && openDiffered(state.actor) },
    'What differed?');
    const sync = () => {
      inspect.setAttribute('aria-disabled', state.actor ? 'false' : 'true');
      inspect.textContent = state.actor ? `What differed? · ${state.actor}` : 'What differed?';
    };
    const table = sortable({
      className: 'amounts', columns, rows, sort: state.amountSort, limit,
      onSort: (c) => { state.amountSort = nextSort(state.amountSort, c); box.replaceWith(amounts(metric, single)); },
      decorate: (tr, row) => {
        tr.tabIndex = 0;
        tr.dataset.actor = row.actor;
        tr.classList.add(`metric-${metric.key}`);
        if (row.actor === state.actor) tr.classList.add('chosen');
        tr.setAttribute('aria-selected', row.actor === state.actor ? 'true' : 'false');
        const choose = () => {
          state.actor = row.actor;
          for (const other of tr.parentElement.children) {
            other.classList.toggle('chosen', other === tr);
            other.setAttribute('aria-selected', other === tr ? 'true' : 'false');
          }
          sync();
        };
        tr.addEventListener('click', choose);
        if (plain) return;
        tr.addEventListener('dblclick', () => openDiffered(row.actor));
        tr.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') openDiffered(row.actor);
          else if (event.key === ' ') {
            event.preventDefault();
            choose();
          }
        });
      }
    });
    sync();
    const search = el('input', { type: 'search', class: 'find', placeholder: `Find ${metric.who.toLowerCase()}`, value: state.find,
      'aria-label': `Find ${metric.who.toLowerCase()}`, spellcheck: 'false' });
    search.addEventListener('input', () => {
      state.find = search.value;
      state.all = false;
      const fresh = amounts(metric, single);
      box.replaceWith(fresh);
      const input = fresh.querySelector('.find');
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
    const hidden = rows.length - Math.min(rows.length, limit);
    const box = el('section', { class: 'panel' },
      el('div', { class: 'panel-head' },
        el('h4', {}, `${metric.name} by ${metric.who.toLowerCase()}`),
        el('div', { class: 'tools' }, search, inspect)),
      el('p', { class: 'hint' }, single
        ? 'Raw amounts, including NPCs. With one log these are only what it recorded.'
        : !differs ? 'Raw amounts, including NPCs.'
        : 'Raw amounts, including NPCs. Double-click a row, or select it and click What differed?, to compare its ' +
          'exact events.'),
      rows.length === 0
        ? el('p', { class: 'empty' }, find ? 'No names match.' : `No ${metric.name.toLowerCase()} in this range.`)
        : el('div', { class: 'scroll' }, table),
      hidden > 0 ? el('button', { type: 'button', class: 'link more',
        onclick: () => { state.all = true; box.replaceWith(amounts(metric, single)); } }, `Show all ${count(rows.length)} rows`) : null);
    return box;
  }

  // ---------- What differed? ----------

  const differ = { query: null, data: null, ticket: 0, evidenceTicket: 0, chosen: null, summaryHidden: false, typing: 0,
    refocus: null, refocusContext: null, keepScroll: false };

  function differSkeleton() {
    const p = {};
    p.title = el('h3', { id: 'differ-title' });
    p.ticks = el('span', { class: 'ticks' });
    p.shared = el('input', { type: 'checkbox' });
    p.shared.addEventListener('change', () => {
      differ.query.shared = p.shared.checked;
      if (p.shared.checked && differ.data?.filters[differ.query.filter] === OUTSIDE_SPAN) differ.query.filter = 0;
      refilter();
    });
    p.span = el('p', { class: 'span' });
    p.headline = el('div', { class: 'headline' });
    p.groups = el('ul', { class: 'groups' });
    p.range = el('p', { class: 'range' });
    p.filter = el('select', { 'aria-label': 'Which events' });
    p.filter.addEventListener('change', () => {
      differ.query.filter = Number(p.filter.value);
      if (differ.data?.filters[differ.query.filter] === OUTSIDE_SPAN) differ.query.shared = false;
      refilter();
    });
    p.search = el('input', { type: 'search', placeholder: 'Search', title: 'Filter by target, spell, amount or context',
      'aria-label': 'Search events', spellcheck: 'false' });
    p.search.addEventListener('input', () => {
      clearTimeout(differ.typing);
      differ.typing = setTimeout(() => {
        differ.query.search = p.search.value;
        refilter();
      }, 250);
    });
    p.filtered = el('span', { class: 'filtered' });
    p.toggle = el('button', { type: 'button', class: 'small', onclick: () => {
      differ.summaryHidden = !differ.summaryHidden;
      p.contexts.hidden = differ.summaryHidden;
      p.toggle.textContent = differ.summaryHidden ? 'Show summary' : 'Hide summary';
    } }, 'Hide summary');
    p.clear = el('button', { type: 'button', class: 'small', hidden: true, onclick: () => focus(-1, -1) }, 'Clear focus');
    p.contexts = el('div', { class: 'contexts' });
    p.events = el('div', { class: 'scroll events' });
    p.more = el('button', { type: 'button', class: 'link more', hidden: true, onclick: () => {
      differ.query.limit = Math.min(differ.query.limit + EVENT_ROWS, MAX_EVENT_ROWS);
      differ.keepScroll = true;
      refresh();
    } });
    p.evidence = el('div', { class: 'evidence', 'aria-live': 'polite' });
    p.error = el('p', { class: 'notice error', role: 'alert', hidden: true });
    p.body = el('div', { class: 'differ-body' },
      el('div', { class: 'compare' }, el('span', { class: 'label' }, 'Compare'), p.ticks,
        el('label', { class: 'check', title: 'Only times when every selected file has timestamps. A file can still have gaps.' },
          p.shared, 'Shared time span only')),
      p.span, p.error,
      el('div', { class: 'totals' }, p.headline, p.groups, p.range),
      el('div', { class: 'filters' }, p.filter, p.search, p.filtered),
      el('section', { class: 'by-context' },
        el('div', { class: 'context-head' },
          el('b', {}, 'By context'),
          el('span', { class: 'hint' }, 'Select a row or a time bar to inspect events. Share is within each group; an event ' +
            'several logs missed appears under each.'),
          p.clear, p.toggle),
        p.contexts),
      p.events, p.more, p.evidence,
      el('p', { class: 'legend' }, '✓ seen  ·  ✗ missed while that file was running, with what that log shows at the time  ·  ' +
        "no file: outside that log's time span. Only and missed refer to the ticked logs. Context is not proof of cause. " +
        '±1s matches count once (Range shows the total if they were two hits); clock lean matches are one-second matches ' +
        "in the direction these logs' clocks consistently lean; possible lag rows remain separate."));
    p.dialog = el('dialog', { class: 'differ', 'aria-labelledby': 'differ-title' },
      el('div', { class: 'differ-top' }, p.title,
        el('button', { type: 'button', class: 'close', onclick: () => p.dialog.close() }, 'Close')),
      p.body);
    p.dialog.addEventListener('close', () => { differ.ticket++; differ.evidenceTicket++; });
    return p;
  }

  function openDiffered(actor) {
    const list = state.list;
    const d = state.detail;
    if (!list || !d || list.logs.length < 2) return;
    if (!parts.differ) parts.differ = differSkeleton();
    const p = parts.differ;
    if (!p.dialog.isConnected) root.append(p.dialog);
    const metric = d.metrics.find((m) => m.key === state.metric);
    differ.query = { start: d.start, end: d.end, metric: metric.key, actor, logs: [...list.logs], shared: false, filter: 0,
      search: '', focus: -1, bucket: -1, sort: null, descending: false, limit: EVENT_ROWS };
    differ.data = null;
    differ.chosen = null;
    p.title.replaceChildren(el('b', {}, actor), el('span', { class: 'muted' },
      `  /  ${metric.name}  •  ${when(d.start)} – ${when(d.end)}`));
    p.ticks.replaceChildren(...list.logs.map((name, i) => {
      const box = el('input', { type: 'checkbox', checked: true, value: name });
      box.addEventListener('change', () => tick(box));
      const label = el('label', { class: 'check' }, box, dot(i), name);
      return label;
    }));
    p.search.value = '';
    p.shared.checked = false;
    p.contexts.hidden = differ.summaryHidden;
    for (const part of [p.headline, p.groups, p.range, p.contexts, p.events, p.evidence]) part.replaceChildren();
    p.span.textContent = p.filtered.textContent = '';
    p.more.hidden = true;
    p.error.hidden = true;
    p.body.classList.add('loading');
    p.dialog.showModal();
    refresh();
  }

  function tick(box) {
    const p = parts.differ;
    const ticked = [...p.ticks.querySelectorAll('input')].filter((b) => b.checked).map((b) => b.value);
    if (ticked.length < 2) {
      box.checked = true;
      p.span.textContent = 'Keep at least two logs ticked to compare them.';
      return;
    }
    Object.assign(differ.query, { logs: ticked, filter: 0, search: '', focus: -1, bucket: -1, limit: EVENT_ROWS });
    p.search.value = '';
    refresh();
  }

  function refilter() {
    Object.assign(differ.query, { focus: -1, bucket: -1, limit: EVENT_ROWS });
    refresh();
  }

  function focus(context, bucket) {
    const q = differ.query;
    const same = q.focus === context && q.bucket === bucket;
    Object.assign(q, same ? { focus: -1, bucket: -1 } : { focus: context, bucket }, { limit: EVENT_ROWS });
    refresh();
  }

  async function refresh() {
    const p = parts.differ;
    const ticket = ++differ.ticket;
    p.body.classList.add('loading');
    const data = await request('whatDiffered', { query: differ.query }, p.error);
    if (ticket !== differ.ticket) return;
    p.body.classList.remove('loading');
    if (!data) return;
    differ.data = data;
    renderDiffered();
  }

  function renderDiffered() {
    const p = parts.differ;
    const x = differ.data;
    const q = differ.query;
    const n = x.logs.length;
    const files = n === 2 ? 'both files' : `all ${n} files`;
    p.span.textContent = x.sharedFirst
      ? `Shared time span of ${files}: ${when(x.sharedFirst)} – ${when(x.sharedLast)}   /   ${x.reference} clock   /   ` +
        `${count(x.outsideShared)} events outside this span`
      : `No time span shared by ${files}.`;
    p.shared.disabled = !x.sharedFirst;
    p.shared.checked = x.shared;
    q.shared = x.shared;

    const stat = (label, value, extra) => el('span', { class: 'stat' }, el('span', { class: 'label' }, label), value,
      extra ? el('span', { class: 'muted' }, ` ${extra}`) : null);
    p.headline.replaceChildren(...(n === 2
      ? [stat(x.logs[0], count(x.totals[0].seenAmount)), stat(x.logs[1], count(x.totals[1].seenAmount)),
        stat(`${x.logs[0]} minus ${x.logs[1]}`, signed(x.pairDifference)), stat('Pair union', count(x.union))]
      : [stat(`Union of ${n} logs`, count(x.union)), stat('Seen by all', count(x.seenByAll), `(${percent(x.seenByAllShare)})`),
        stat('Seen by only some', count(x.union - x.seenByAll))]));
    p.groups.replaceChildren(...x.totals.map((t, i) => el('li', {}, dot(x.colors[i]), el('b', {}, `${t.log}:`),
      ` saw ${count(t.seenAmount)} (${percent(t.share)})  ·  missed ${count(t.missedAmount)} in ${count(t.missed)} events ` +
      'while their file ran' +
      (t.outsideFile > 0 ? `  ·  ${count(t.outsideAmount)} in ${count(t.outsideFile)} events outside their file` : ''))),
    x.otherLogs > 0 ? el('li', {}, dot(-2), el('b', {}, 'Other logs only:'), ` ${count(x.otherLogs)}`) : '');
    p.range.replaceChildren(el('b', {}, 'Range '), `${count(x.low)} – ${count(x.high)}  ·  ` +
      `uncertain one-second matches: ${count(x.uncertain)} (${count(x.uncertainAmount)}), counted once  ·  ` +
      `possible-lag copies: ${count(x.lagCopies)} (${count(x.lagAmount)}), counted separately  ·  ` +
      `clock lean matches: ${count(x.leanMatches)}`);

    p.filter.replaceChildren(...x.filters.map((label, i) => el('option', { value: String(i) }, label)));
    p.filter.value = String(x.filter);
    q.filter = x.filter;
    p.filtered.textContent = `Showing ${count(x.shown)} events · ${count(x.shownAmount)} ${x.measure}` +
      (x.focusStart ? `   /   ${time(x.focusStart)} – ${time(x.focusEnd)}` : '');
    p.clear.hidden = x.focus < 0;
    renderContexts(x);
    renderEvents(x);
  }

  function renderContexts(x) {
    const p = parts.differ;
    const header = el('div', { class: 'context-row header', 'aria-hidden': 'true' },
      el('span', {}, 'Group'), el('span', {}, 'Context'), el('span', { class: 'num' }, 'Events'),
      el('span', { class: 'num' }, x.measure), el('span', { class: 'num' }, 'Share'),
      el('span', { class: 'axis' }, el('span', {}, time(x.axisStart)), el('span', {}, x.axisMiddle ? time(x.axisMiddle) : ''),
        el('span', {}, time(x.axisEnd))));
    if (x.contexts.length === 0) {
      p.contexts.replaceChildren(header, el('p', { class: 'empty' }, 'No events match the current filters.'));
      return;
    }
    p.contexts.replaceChildren(header, ...x.contexts.map((c, index) => {
      const tint = color(c.color);
      const description = `${c.side}  /  ${c.context}`;
      const track = el('span', { class: 'track' });
      c.buckets.forEach((b, i) => {
        const node = el('span', { class: `bucket${x.focus === index && x.bucket === i ? ' on' : ''}`,
          title: `${description}\n${time(b.start)} – ${time(b.end)}\n${count(b.count)} events · ${count(b.amount)} ${x.measure}\n` +
            'Click to inspect this interval' });
        node.style.left = `${b.x * 100}%`;
        node.style.width = `max(1px, calc(${b.width * 100}% - 1px))`;
        node.style.height = `${5 + 20 * b.height}px`;
        node.style.background = tint;
        node.addEventListener('click', (event) => {
          event.stopPropagation();
          focus(index, i);
        });
        track.append(node);
      });
      const side = el('span', { class: 'side' }, c.side);
      side.style.color = tint;
      const amount = el('span', { class: 'num' }, count(c.amount));
      amount.style.color = tint;
      const row = el('div', { class: `context-row${x.focus === index ? ' on' : ''}`, role: 'button', tabindex: '0',
        title: `${description}\n${count(c.count)} events · ${count(c.amount)} ${x.measure}`,
        'aria-pressed': x.focus === index && x.bucket < 0 ? 'true' : 'false',
        onclick: () => focus(index, -1),
        onkeydown: (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          differ.refocusContext = index;
          focus(index, -1);
        }
      }, side, el('span', { class: 'context' }, c.context), el('span', { class: 'num' }, count(c.count)), amount,
      el('span', { class: 'num' }, percent(c.share)), track);
      return row;
    }));
    if (differ.refocusContext !== null) {
      p.contexts.querySelectorAll('.context-row:not(.header)')[differ.refocusContext]?.focus();
      differ.refocusContext = null;
    }
  }

  function renderEvents(x) {
    const p = parts.differ;
    const q = differ.query;
    const columns = [
      { key: 'time', label: 'Aligned', cell: (e) => time(e.time) },
      { key: 'seenBy', label: 'Seen by', cell: (e) => e.seenBy },
      ...x.logs.map((name, i) => ({ key: `mark:${i}`, label: [dot(x.colors[i]), name], className: 'mark',
        cell: (e) => el('span', { class: e.marks[i] === '✓' ? 'seen' : e.marks[i] === 'no file' ? 'nofile' : 'missed' }, e.marks[i]) })),
      { key: 'amount', label: 'Amount', num: true, cell: (e) => count(e.amount) },
      { key: 'action', label: 'Normalized event', className: 'action', cell: (e) => e.action },
      { key: 'match', label: 'Match', cell: (e) => e.match },
      { key: 'context', label: 'Context', className: 'context', cell: (e) => e.context }
    ];
    const sort = q.sort ? { key: q.sort, dir: q.descending ? -1 : 1 } : { key: 'time', dir: q.descending ? -1 : 1 };
    const table = sortable({
      className: 'events-table', columns, rows: x.events, sort: null,
      onSort: (c) => {
        const next = sort.key === c.key ? { key: c.key, dir: -sort.dir } : { key: c.key, dir: c.num ? -1 : 1 };
        q.sort = next.key === 'time' ? null : next.key;
        q.descending = next.dir < 0;
        q.limit = EVENT_ROWS;
        differ.refocus = c.key;
        refresh();
      },
      decorate: (tr, e) => {
        tr.tabIndex = 0;
        tr.dataset.index = e.index;
        if (e.index === differ.chosen) tr.classList.add('chosen');
        tr.addEventListener('click', () => evidence(e.index, tr));
        tr.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          evidence(e.index, tr);
        });
      }
    });
    // The server sorts; show its arrow.
    const th = [...table.tHead.rows[0].cells][columns.findIndex((c) => c.key === sort.key)];
    th?.setAttribute('aria-sort', sort.dir > 0 ? 'ascending' : 'descending');
    if (th) th.querySelector('.arrow').textContent = sort.dir > 0 ? '▲' : '▼';
    const top = differ.keepScroll ? p.events.scrollTop : 0;
    p.events.replaceChildren(x.events.length ? table : el('p', { class: 'empty' },
      'No matching events. Choose All events to include shared observations.'));
    p.events.scrollTop = top;
    differ.keepScroll = false;
    if (differ.refocus) {
      table.querySelector(`th button.sort[data-key="${differ.refocus}"]`)?.focus();
      differ.refocus = null;
    }
    const capped = x.events.length >= MAX_EVENT_ROWS;
    p.more.hidden = x.shown <= x.events.length;
    p.more.disabled = capped;
    p.more.textContent = capped
      ? `Showing the first ${count(MAX_EVENT_ROWS)} of ${count(x.shown)}. Narrow the filter or search to see the rest.`
      : `Show ${count(Math.min(EVENT_ROWS, x.shown - x.events.length))} more of ${count(x.shown)}`;
    const keep = x.events.find((e) => e.index === differ.chosen) ?? x.events[0];
    if (keep) evidence(keep.index, table.tBodies[0].querySelector(`tr[data-index="${keep.index}"]`));
    else {
      differ.chosen = null;
      p.evidence.replaceChildren();
    }
  }

  async function evidence(index, tr) {
    const p = parts.differ;
    differ.chosen = index;
    for (const row of p.events.querySelectorAll('tbody tr')) row.classList.toggle('chosen', row === tr);
    const ticket = ++differ.evidenceTicket;
    const e = await request('whatDifferedEvent', { query: differ.query, index }, p.error);
    if (ticket !== differ.evidenceTicket || !e) return;
    p.evidence.replaceChildren(
      el('div', { class: 'evidence-head' }, el('b', {}, when(e.time)), `  ${e.action}`),
      el('table', { class: 'grid evidence-table' }, el('tbody', {}, e.lines.map((line) => el('tr', {},
        el('th', { scope: 'row' }, line.log),
        line.matched
          ? [el('td', { class: 'file' }, line.file), el('td', { class: 'num' }, `line ${count(line.line)}`),
            el('td', { class: 'num' }, `${when(line.local)} → ${when(line.aligned)}`), el('td', { class: 'text' }, line.text)]
          : el('td', { colspan: '4', class: 'missing' }, `no matched line.  ${line.reason}`))))));
  }

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { fights: { show, clear } });
})();
