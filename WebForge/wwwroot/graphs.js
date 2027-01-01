// The graph at the top of the Damage Done, Healing and Damage Taken tabs (tabs.js moves it into whichever is open, and
// it draws that tab's measure): per second over the fights picked in the segment picker
// (segments.js), as a raid total and a line for each chosen actor, with deaths, kills, wipes, resets, fight starts and
// ends and what mobs said marked above. Several fights share one axis with the time between them folded away (a zigzag
// marks each fold). Dragging over the graph zooms in and announces the stretch with 'forge:select-range'; the table
// in the fold under the graph (where the lines to draw are picked) adds up the zoomed stretch, while the tab's own table
// below keeps the whole pick. The graph follows ranges other views announce.
//   ForgeViews.graphs.show(call, result, options) / clear()
//   ForgeViews.graphs.table(): what the table shows (for the end-to-end checks, Tools/web-e2e/graphs.cjs).
// The data is one graphs-N.json per fight (Core/RaidGraphs.cs): bucket i covers Step seconds from the fight's Start;
// a negative number in a row skips that many empty buckets.
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const METRICS = [
    { key: 'dealt', tab: 'damageDone', name: 'Damage Done', rate: 'DPS' },
    { key: 'healing', tab: 'healing', name: 'Healing', rate: 'HPS' },
    { key: 'taken', tab: 'damageTaken', name: 'Damage Taken', rate: 'DTPS' }
  ];
  // On the Summary tab (raid.html), as on Warcraft Logs: the raid's damage done, damage taken and healing together.
  const SUMMARY = { key: 'summary', tab: 'summary', name: 'Damage and healing', rate: 'per second' };
  const SUMS = [
    { key: 'dealt', name: 'Damage Done', rate: 'DPS', color: '#e8b85a' },
    { key: 'taken', name: 'Damage Taken', rate: 'DTPS', color: '#f08080' },
    { key: 'healing', name: 'Healing', rate: 'HPS', color: '#7fd1c7' }
  ];
  const SMOOTHING = [{ s: 0, label: 'Off' }, { s: 5, label: '5 s' }, { s: 10, label: '10 s' }, { s: 30, label: '30 s' }];
  const PALETTE = ['#62e8c2', '#87cefa', '#e69f00', '#cc79a7', '#f0e442', '#d55e00', '#56b4e9', '#b8f28c', '#f4a3c0', '#c3a6ff'];
  const DEATH = 0, KILL = 1, SPEECH = 2, WIPE = 3, RESET = 4;
  const FOLD = 16;            // pixels between two fights on the axis
  const TOP = 5;              // actors drawn until the reader picks their own
  const LIMIT = 25;           // table rows until Show all
  const H = { labels: 20, lane: 22, plot: 260, summary: 200, axis: 22 };
  const LEFT = 56, RIGHT = 56;

  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const compact = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 1 : 2)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}K` : count(n);
  const parse = (stamp) => {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(stamp ?? '');
    return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
  };
  const stamp = (ms) => {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
      `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  };
  const clock = (ms) => stamp(ms).slice(11);
  const duration = (s) => s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${pad(s % 60)}s`;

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

  function svg(tag, attrs = {}, ...children) {
    const node = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) if (value !== null && value !== undefined) node.setAttribute(key, value);
    for (const child of children.flat()) if (child) node.append(child);
    return node;
  }

  function swatch(color) {
    const node = el('span', { class: 'gr-swatch', 'aria-hidden': 'true' });
    node.style.setProperty('--c', color);
    return node;
  }

  // ---------- State ----------

  let call = null;
  let root = null;
  let token = 0;
  let observer = null, resizer = null, waiting = null;
  let visible = false;
  let pick = null;          // ForgeViews.segments.breakdown()
  let fights = null;        // the picked fights' graphs, in time order (see prepare)
  let old = false;          // a raid merged before the graphs
  let failed = false;       // the last load failed (a tab switch tries again)
  let busy = false;         // loading a new pick
  let loads = 0;
  let zoom = null;          // [from, to) in axis seconds (each fight's seconds, one after another)
  let pending = null;       // a range announced before the data came
  let drag = null;
  const loaded = new WeakMap();   // the merge's key -> Map(fight number -> Promise of its graphs)
  const parts = {};
  // open: the fold with the table, as the reader left it unzoomed; zoomOpen: the same while zoomed (opened by each zoom);
  // off: the Summary's lines the reader switched off. Pets are in their owners' lines unless shown apart (pets.js).
  const view = { metric: 'dealt', smooth: 5, total: true, mobs: false, chosen: {}, more: false, open: false, zoomOpen: true, off: {} };
  const pets = () => window.ForgeViews?.pets;
  // Pets folded into their owners: only when the raid names them (pets.js), and the reader hasn't asked for them apart.
  const folded = () => !!pets()?.known() && !pets().separate();
  // A mark drawn: a pet's death only when pets' deaths are shown.
  const drawnMark = (m) => m.kind !== DEATH || !pets()?.hideDeath(m.who);

  // The measure of the tab the graph is in (SUMMARY on the Summary tab).
  const docked = () => [...METRICS, SUMMARY].find((m) => m.tab === root?.closest('[data-panel]')?.dataset.panel) ?? null;
  const title = () => `${(docked() ?? METRICS.find((m) => m.key === view.metric)).name} per second`;
  const hint = () => 'Each second over the fights you picked above. ' +
    `${docked() === SUMMARY ? 'Hover for the numbers at that moment, click a total to hide or show its line' : 'Hover for who did the most at that moment'}; ` +
    'drag over the graph to zoom in.';
  function heading() {
    if (parts.title) parts.title.textContent = title();
    if (parts.hint) parts.hint.textContent = hint();
  }

  function show(engineCall, result, options = {}) {
    clear();
    call = engineCall;
    root = document.getElementById('graphs-view');
    if (!root) return;
    const mine = token;
    root.hidden = false;
    root.replaceChildren(el('div', { class: 'gr-head' }, parts.title = el('h2', {}, title()), parts.hint = el('p', { class: 'hint' }, hint())),
    parts.body = el('div', { class: 'gr-body' }, el('p', { class: 'hint gr-wait' }, 'The graph loads when you scroll to it.')));
    observer = new IntersectionObserver((entries) => {
      const now = entries.some((e) => e.isIntersecting);
      if (now && !visible && mine === token) { visible = true; refresh(); }
    });
    observer.observe(root);
    resizer = new ResizeObserver(() => { if (fights && parts.chart && parts.width !== parts.chart.clientWidth) drawChart(); });
    resizer.observe(root);
  }

  function clear() {
    token++;
    observer?.disconnect();
    resizer?.disconnect();
    clearInterval(waiting);
    observer = resizer = waiting = null;
    visible = false;
    pick = fights = zoom = pending = drag = null;
    old = busy = failed = false;
    hideTip();
    if (root) {
      root.hidden = true;
      root.replaceChildren();
    }
    root = null;
    for (const k of Object.keys(parts)) delete parts[k];
  }

  // The pick changed (or the view came into sight): load what's missing and draw.
  async function refresh() {
    if (!root || !visible) return;
    const mine = token;
    const next = window.ForgeViews?.segments?.breakdown?.() ?? null;
    if (!next) {
      // The picker loads on its own; ask again until it has.
      if (!waiting) waiting = setInterval(() => { if (window.ForgeViews?.segments?.breakdown?.()) { clearInterval(waiting); waiting = null; refresh(); } }, 250);
      return;
    }
    if (!next.fights.length) {
      loads++;
      busy = failed = false;
      pick = next;
      fights = [];
      zoom = null;
      return draw();
    }
    parts.body.setAttribute('aria-busy', 'true');
    busy = true;
    const ticket = ++loads;
    let got;
    try {
      got = await Promise.all(next.fights.map((f) => graphs(next.call ?? call, next.key ?? call, f.number)));
    } catch (error) {
      if (mine !== token || ticket !== loads) return;
      busy = false;
      // The earlier pick's graphs are no longer this pick's: nothing is drawn from them until a load works.
      failed = true;
      pick = fights = zoom = null;
      delete parts.rows;
      parts.body.removeAttribute('aria-busy');
      parts.body.replaceChildren(el('p', { class: 'notice error' }, `The graphs couldn't be loaded: ${error.message || error}`));
      return;
    }
    if (mine !== token || ticket !== loads) return;
    busy = failed = false;
    parts.body.removeAttribute('aria-busy');
    old = got.some((g) => !g);
    pick = next;
    fights = old ? [] : prepare(next, got);
    zoom = null;
    draw();
    if (pending) { const p = pending; pending = null; follow(p.start, p.end); }
  }

  function graphs(engine, key, number) {
    if (!loaded.has(key)) loaded.set(key, new Map());
    const map = loaded.get(key);
    if (!map.has(number)) {
      const p = engine('graphs', { number });
      p.catch(() => map.delete(number));
      map.set(number, p);
    }
    return map.get(number);
  }

  // ---------- The data ----------

  function decode(row, from, n) {
    const out = new Float64Array(n);
    let at = 0;
    for (let i = from; i < row.length; i++) {
      if (row[i] < 0) at -= row[i];
      else out[at++] = row[i];
    }
    return out;
  }

  // Each picked fight's rows decoded, with where it sits on the axis (base: the axis seconds before it).
  function prepare(p, got) {
    const list = got.map((g, i) => {
      const n = Math.ceil(g.seconds / g.step);
      const mobs = p.fights[i].mobs ? new Set(p.fights[i].mobs) : null;
      const rows = (source, mob) => source.map((r) => ({ who: g.names[r[0]], mob: mob ? r[1] : -1, amounts: decode(r, mob ? 2 : 1, n) }))
        .filter((r) => !mobs || r.mob < 0 || mobs.has(r.mob));
      const raid = new Set(g.raid.map((i) => g.names[i]));
      const owners = new Map(g.pets.map(([pet, owner]) => [g.names[pet], g.names[owner]]));
      const marks = g.marks.filter((m) => {
        // Deaths and kills count as in the Summary: with their mob, or with the whole fight when they have none.
        if (m[1] === DEATH || m[1] === KILL) return m[4] < 0 || !mobs || mobs.has(m[4]);
        return true;
      }).map(([at, kind, who, other, mob]) => ({ at, kind, who: who >= 0 ? g.names[who] : null,
        other: kind === SPEECH ? g.names[other] : kind === DEATH && other >= 0 ? g.names[other] : other, mob }));
      return { number: g.number, label: p.labels?.[g.number] ?? `Fight ${g.number}`, from: parse(g.start), seconds: g.seconds,
        step: g.step, n, raid, owners, marks, rows: { dealt: rows(g.dealt, true), taken: rows(g.taken, true), healing: rows(g.healing, false) } };
    }).sort((a, b) => a.from - b.from);
    let base = 0;
    for (const f of list) { f.base = base; base += f.seconds; }
    return list;
  }

  const span = () => fights.reduce((n, f) => n + f.seconds, 0);

  // The lines for the metric: every actor's amounts per bucket of each fight (a pet's in its owner's unless pets are
  // shown apart), and the raid's total. Each actor's pet: its owner (pets.js; an older raid's, its fight's); pets: the
  // pets in it.
  function series() {
    const actors = new Map();
    const totals = [];
    const known = !!pets()?.known();
    fights.forEach((f, i) => {
      const total = new Float64Array(f.n);
      for (const r of f.rows[view.metric]) {
        const ours = f.raid.has(r.who);
        if (ours) for (let b = 0; b < f.n; b++) total[b] += r.amounts[b];
        if (!ours && !view.mobs) continue;
        const into = folded() ? pets().owner(r.who) : null;
        const name = into ?? r.who;
        let a = actors.get(name);
        if (!a) actors.set(name, a = { name, ours: ours || f.raid.has(name),
          pet: into ? null : known ? pets().ownerOf(r.who) : f.owners.get(r.who) ?? null, pets: new Set(), fights: fights.map(() => null) });
        if (into) a.pets.add(r.who);
        const sums = a.fights[i] ??= new Float64Array(f.n);
        for (let b = 0; b < f.n; b++) sums[b] += r.amounts[b];
      }
      totals.push(total);
    });
    return { actors: [...actors.values()], total: totals };
  }

  // What a stretch of the axis adds up to: a fight's bucket counts when it starts inside [from, to).
  function within(perFight, from, to) {
    let sum = 0;
    fights.forEach((f, i) => {
      const values = perFight[i];
      if (!values) return;
      const lo = Math.max(from, f.base) - f.base, hi = Math.min(to, f.base + f.seconds) - f.base;
      if (hi <= lo) return;
      for (let b = Math.ceil(lo / f.step); b * f.step < hi && b < f.n; b++) sum += values[b];
    });
    return sum;
  }

  function seconds(from, to) {
    return fights.reduce((n, f) => n + Math.max(0, Math.min(to, f.base + f.seconds) - Math.max(from, f.base)), 0);
  }

  // The lines drawn until the reader picks their own: the top ones, of the class the meter shows if it shows one (classes.js).
  function chosen(list) {
    const own = view.chosen[`${view.metric}/${folded()}/${view.mobs}`];
    if (own) return own;
    return new Set((window.ForgeClasses?.lines(view.metric, list) ?? list).slice(0, TOP).map((a) => a.name));
  }

  // ---------- Drawing ----------

  function draw() {
    if (!root || !parts.body) return;
    hideTip();
    const docks = docked();
    const summary = docks === SUMMARY;
    if (docks && !summary) view.metric = docks.key;
    heading();
    if (old) {
      parts.mode = null;
      parts.body.replaceChildren(el('p', { class: 'notice gr-old' }, 'This raid was merged before the timeline graphs existed — ' +
        'they will appear after the next merge.'));
      return;
    }
    if (!fights?.length) {
      parts.mode = null;
      parts.body.replaceChildren(el('p', { class: 'hint gr-empty' }, 'Pick a fight above to see its graph.'));
      return;
    }
    parts.mode = summary ? 'summary' : 'metric';
    if (summary) return drawSummary();
    const m = METRICS.find((x) => x.key === view.metric);
    const toggle = (label, key, title) => el('label', { class: 'gr-check', title },
      el('input', { type: 'checkbox', 'data-option': key, checked: view[key] ? true : null,
        onchange: (e) => { view[key] = e.target.checked; draw(); } }), label);
    parts.chart = el('div', { class: 'gr-chart' });
    parts.table = el('div', { class: 'gr-table-box' });
    parts.foldHead = el('summary', {});
    parts.fold = el('details', { class: 'gr-picks' }, parts.foldHead, parts.table);
    const fold = parts.fold;
    fold.addEventListener('toggle', () => {
      if (fold !== parts.fold) return;
      if (zoom) view.zoomOpen = fold.open; else view.open = fold.open;
    });
    parts.zoomed = el('span', { class: 'gr-zoomed' });
    parts.clear = el('button', { type: 'button', class: 'link gr-clear', hidden: true, onclick: () => unzoom(true) }, 'Clear zoom');
    parts.body.replaceChildren(
      el('div', { class: 'gr-bar' },
        el('label', { class: 'gr-smooth' }, 'Smoothing ', el('select', { 'data-option': 'smooth',
          onchange: (e) => { view.smooth = +e.target.value; drawChart(); } },
        SMOOTHING.map((s) => el('option', { value: s.s, selected: s.s === view.smooth ? true : null }, s.label)))),
        pets()?.checkbox('separate') ?? null,
        toggle('Raid total', 'total', 'Draw everyone in the raid together, as a shaded area'),
        toggle('Include mobs', 'mobs', 'Also list the mobs')),
      el('div', { class: 'gr-zoom' }, parts.zoomed, parts.clear),
      parts.chart,
      el('p', { class: 'hint gr-legend' }, legend()),
      parts.fold);
    parts.lines = series();
    parts.lines.actors.forEach((a) => { a.sum = a.fights.reduce((n, v) => n + (v ? v.reduce((x, y) => x + y, 0) : 0), 0); });
    parts.lines.actors.sort((a, b) => b.sum - a.sum || (a.name < b.name ? -1 : 1));
    parts.lines.actors.forEach((a, i) => { a.color = PALETTE[i % PALETTE.length]; });
    parts.metric = m;
    drawChart();
  }

  // The Summary's graph: the raid's three totals, each a button that hides or shows its line, over one chart.
  function drawSummary() {
    parts.chart = el('div', { class: 'gr-chart' });
    parts.zoomed = el('span', { class: 'gr-zoomed' });
    parts.clear = el('button', { type: 'button', class: 'link gr-clear', hidden: true, onclick: () => unzoom(true) }, 'Clear zoom');
    parts.sums = {};
    const buttons = SUMS.map((s) => {
      const amount = el('b', { class: 'gr-sum-amount' }), rate = el('span', { class: 'gr-sum-rate' });
      const button = el('button', { type: 'button', class: `gr-sum ${s.key}`, 'data-sum': s.key,
        onclick: () => { view.off[s.key] = !view.off[s.key]; drawChart(); } },
      swatch(s.color), el('span', { class: 'gr-sum-name' }, s.name), amount, rate);
      parts.sums[s.key] = { button, amount, rate };
      return button;
    });
    parts.body.replaceChildren(
      el('div', { class: 'gr-sums', role: 'group', 'aria-label': 'The raid\'s totals over the picked fights; each shows or hides its line' }, buttons),
      el('div', { class: 'gr-bar' },
        el('label', { class: 'gr-smooth' }, 'Smoothing ', el('select', { 'data-option': 'smooth',
          onchange: (e) => { view.smooth = +e.target.value; drawChart(); } },
        SMOOTHING.map((s) => el('option', { value: s.s, selected: s.s === view.smooth ? true : null }, s.label)))),
        el('span', { class: 'gr-zoom' }, parts.zoomed, parts.clear)),
      parts.chart,
      el('p', { class: 'hint gr-legend' }, legend()));
    // Each total per bucket of each fight, over the players and pets as the Summary's cards count them (everyone but the
    // picker's mobs), so the two agree; without the picker, the raid's players and pets as on the meters' graphs.
    const mobs = window.ForgeViews?.segments?.mobActors?.() ?? null;
    const ours = (f, who) => mobs ? !mobs.has(who) : f.raid.has(who);
    const sums = SUMS.map((s) => ({ ...s, fights: fights.map((f) => {
      const out = new Float64Array(f.n);
      for (const r of f.rows[s.key]) if (ours(f, r.who)) for (let b = 0; b < f.n; b++) out[b] += r.amounts[b];
      return out;
    }) }));
    parts.lines = { actors: [], total: [], sums };
    parts.metric = SUMMARY;
    drawChart();
  }

  function legend() {
    const item = (cls, text) => el('span', {}, el('i', { class: `gr-key ${cls}`, 'aria-hidden': 'true' }), text);
    return [item('death', 'Death'), item('kill', 'Kill'), item('boss', 'Boss kill'), item('wipe', 'Wipe'), item('reset', 'Reset'),
      item('speech', 'Mob speech'), item('fold', 'Time between fights left out')];
  }

  // The axis: each fight in view as a piece, side by side with a fold between them.
  function layout(width) {
    const [from, to] = zoom ?? [0, span()];
    const pieces = [];
    for (const f of fights) {
      const lo = Math.max(from, f.base), hi = Math.min(to, f.base + f.seconds);
      if (hi > lo) pieces.push({ f, lo, hi });
    }
    const inner = width - LEFT - RIGHT - FOLD * (pieces.length - 1);
    const shown = pieces.reduce((n, p) => n + p.hi - p.lo, 0);
    const pps = inner / Math.max(1, shown);
    let x = LEFT;
    for (const p of pieces) {
      p.x0 = x;
      p.x1 = x + (p.hi - p.lo) * pps;
      x = p.x1 + FOLD;
    }
    return { from, to, pieces, pps };
  }

  const xOf = (L, piece, axis) => piece.x0 + (axis - piece.lo) * L.pps;

  function at(L, x) {
    for (let i = 0; i < L.pieces.length; i++) {
      const p = L.pieces[i];
      if (x < p.x1 || i === L.pieces.length - 1) {
        const clamped = Math.max(p.x0, Math.min(p.x1, x));
        return { piece: p, axis: Math.max(p.lo, Math.min(p.hi, p.lo + (clamped - p.x0) / L.pps)) };
      }
      if (x < L.pieces[i + 1].x0) return { piece: x - p.x1 < L.pieces[i + 1].x0 - x ? p : L.pieces[i + 1],
        axis: x - p.x1 < L.pieces[i + 1].x0 - x ? p.hi : L.pieces[i + 1].lo };
    }
    return null;
  }

  // Per-second rates for one fight's buckets, smoothed with a centered average that never crosses into another fight.
  function rates(values, f) {
    const out = new Float64Array(f.n);
    const k = view.smooth ? Math.max(1, Math.round(view.smooth / f.step)) : 1;
    const half = Math.floor(k / 2);
    let sum = 0, lo = 0, hi = -1;
    for (let b = 0; b < f.n; b++) {
      const want0 = Math.max(0, b - half), want1 = Math.min(f.n - 1, b - half + k - 1);
      while (hi < want1) sum += values[++hi];
      while (lo < want0) sum -= values[lo++];
      const width = Math.min(f.seconds, (hi + 1) * f.step) - lo * f.step;
      out[b] = sum / width;
    }
    return out;
  }

  function drawChart() {
    const chart = parts.chart;
    if (!chart) return;
    const width = Math.max(320, chart.clientWidth || 900);
    parts.width = chart.clientWidth;
    const L = layout(width);
    parts.layout = L;
    const { actors, total } = parts.lines;
    const summary = parts.mode === 'summary';
    const plotH = summary ? H.summary : H.plot;
    const pick = chosen(actors);
    const drawn = actors.filter((a) => pick.has(a.name));
    const lines = [];
    if (summary) {
      for (const s of parts.lines.sums) {
        if (!view.off[s.key]) lines.push({ name: s.name, color: s.color, rate: s.rate, sum: s.key, per: s.fights.map((v, i) => rates(v, fights[i])) });
      }
    } else {
      if (view.total) lines.push({ name: 'Raid total', color: '#e8b85a', total: true, per: total.map((v, i) => rates(v, fights[i])) });
      for (const a of drawn) lines.push({ name: a.name, color: a.color, per: a.fights.map((v, i) => v ? rates(v, fights[i]) : null) });
    }
    parts.drawn = lines;
    // A point per pixel at most (the bucket values in a pixel averaged); the scale fits what's drawn. With players'
    // lines drawn, the raid total gets its own axis on the right, so it doesn't flatten them.
    const split = !summary && view.total && lines.length > 1;
    let max = 0, most = 0;
    for (const line of lines) {
      line.pieces = L.pieces.map((p) => {
        const v = line.per[fights.indexOf(p.f)], f = p.f, pts = [];
        const b0 = Math.floor((p.lo - f.base) / f.step), b1 = Math.ceil((p.hi - f.base) / f.step);
        let px = null, sum = 0, n = 0;
        for (let b = b0; b < b1 && b < f.n; b++) {
          const mid = Math.min(f.base + f.seconds, Math.max(p.lo, f.base + (b + 0.5) * f.step));
          const x = Math.round(xOf(L, p, Math.min(p.hi, mid)) * 2) / 2;
          if (px !== null && x !== px) { pts.push([px, sum / n]); sum = n = 0; }
          px = x;
          sum += v ? v[b] : 0;
          n++;
        }
        if (n) pts.push([px, sum / n]);
        if (pts.length === 1) pts.push([pts[0][0] + 1, pts[0][1]]);
        for (const [, value] of pts) if (split && line.total) most = Math.max(most, value); else max = Math.max(max, value);
        return pts;
      });
    }
    const ticks = niceTicks(max);
    const top = ticks[ticks.length - 1] || 1;
    const y0 = H.labels + H.lane, y1 = y0 + plotH;
    const y = (v) => y1 - (v / top) * plotH;
    const right = split ? niceTicks(most) : null;
    const yTotal = split ? (v) => y1 - (v / (right[right.length - 1] || 1)) * plotH : y;
    const height = y1 + H.axis;
    const g = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, class: 'gr-svg', role: 'img',
      'aria-label': `${parts.metric.name} per second over time` });
    const grid = svg('g', { class: 'gr-grid' });
    for (const t of ticks) {
      grid.append(svg('line', { x1: LEFT, x2: width - RIGHT, y1: y(t), y2: y(t) }));
      const label = svg('text', { x: LEFT - 6, y: y(t) + 4, 'text-anchor': 'end' });
      label.textContent = compact(t);
      grid.append(label);
    }
    for (const t of right ?? []) {
      const label = svg('text', { class: 'gr-right', x: width - RIGHT + 6, y: yTotal(t) + 4, 'text-anchor': 'start' });
      label.textContent = compact(t);
      grid.append(label);
    }
    if (right) {
      const name = svg('text', { class: 'gr-right', x: width - 4, y: y0 - 4, 'text-anchor': 'end' });
      name.textContent = 'Raid total';
      grid.append(name);
    }
    g.append(grid);
    // Fights: a band each, their start and end, the name above and the clock below.
    const bands = svg('g', { class: 'gr-fights' });
    const folds = svg('g', { class: 'gr-folds' });
    L.pieces.forEach((p, i) => {
      bands.append(svg('rect', { class: 'gr-band', x: p.x0, y: y0, width: Math.max(1, p.x1 - p.x0), height: plotH }));
      if (p.lo === p.f.base) bands.append(svg('line', { class: 'gr-edge start', x1: p.x0, x2: p.x0, y1: H.labels, y2: y1, 'data-fight': p.f.number }));
      if (p.hi === p.f.base + p.f.seconds) bands.append(svg('line', { class: 'gr-edge end', x1: p.x1, x2: p.x1, y1: H.labels, y2: y1, 'data-fight': p.f.number }));
      const room = p.x1 - p.x0;
      if (room > 40) {
        const t = svg('text', { class: 'gr-fight-name', x: p.x0 + 4, y: H.labels - 6 });
        t.textContent = fit(`${p.f.number}. ${p.f.label}`, room - 6);
        t.append(svg('title', {}, document.createTextNode(`Fight ${p.f.number}: ${p.f.label} (${duration(p.f.seconds)})`)));
        bands.append(t);
      }
      if (i > 0) {
        const xm = (L.pieces[i - 1].x1 + p.x0) / 2;
        const gap = Math.round((p.f.from - (L.pieces[i - 1].f.from + L.pieces[i - 1].f.seconds * 1000)) / 1000);
        const fold = svg('g', { class: 'gr-fold', 'data-gap': gap },
          svg('path', { d: `M${xm - 3} ${y0} L${xm + 3} ${y0 + 6} L${xm - 3} ${y0 + 12} L${xm + 3} ${y0 + 18}` +
            ` M${xm - 3} ${y1 - 18} L${xm + 3} ${y1 - 12} L${xm - 3} ${y1 - 6} L${xm + 3} ${y1}` }),
          svg('line', { x1: xm, x2: xm, y1: y0 + 20, y2: y1 - 20 }),
          svg('title', {}, document.createTextNode(gap > 0 ? `${duration(gap)} between the fights left out` : 'The next fight')));
        folds.append(fold);
      }
    });
    g.append(bands, folds);
    // The clock under each piece.
    const axis = svg('g', { class: 'gr-axis' });
    const every = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].find((s) => s * L.pps >= 70) ?? 7200;
    for (const p of L.pieces) {
      const start = p.f.from / 1000 + (p.lo - p.f.base);
      const first = Math.ceil(start / every) * every;
      for (let t = first; t <= p.f.from / 1000 + (p.hi - p.f.base); t += every) {
        const x = xOf(L, p, p.f.base + t - p.f.from / 1000);
        if (x > p.x1 - 8 && p.x1 - p.x0 > 60) continue;
        axis.append(svg('line', { x1: x, x2: x, y1: y1, y2: y1 + 4 }));
        const label = svg('text', { x, y: y1 + 16, 'text-anchor': 'middle' });
        label.textContent = every < 60 ? clock(t * 1000) : clock(t * 1000).slice(0, 5);
        axis.append(label);
      }
    }
    g.append(axis);
    const plot = svg('g', { class: 'gr-lines' });
    for (const line of lines) {
      let d = '', area = '';
      for (const pts of line.pieces) {
        if (!pts.length) continue;
        const at = line.total ? yTotal : y;
        const path = pts.map(([x, value], k) => `${k ? 'L' : 'M'}${x} ${at(value).toFixed(1)}`).join('');
        d += path;
        if (line.total) area += `${path}L${pts[pts.length - 1][0]} ${y1}L${pts[0][0]} ${y1}Z`;
      }
      if (line.total) plot.append(svg('path', { class: `gr-area${split ? ' own' : ''}`, d: area }));
      const node = svg('path', { class: `gr-line${line.total ? ' total' : ''}${line.total && split ? ' own' : ''}${line.sum ? ` sum ${line.sum}` : ''}`,
        d, stroke: line.color, 'data-name': line.name });
      plot.append(node);
    }
    g.append(plot);
    // The marks in their lane above the plot.
    const lane = svg('g', { class: 'gr-marks' });
    const markY = H.labels + H.lane / 2;
    for (const p of L.pieces) {
      for (const m of p.f.marks) {
        if (!drawnMark(m)) continue;
        const axisAt = p.f.base + Math.max(0, Math.min(p.f.seconds - 1, m.at));
        if (axisAt < p.lo || axisAt >= p.hi) continue;
        const x = xOf(L, p, axisAt + 0.5);
        lane.append(mark(m, x, markY, y1, p.f));
      }
    }
    g.append(lane);
    // Zoom band and hover line.
    parts.band = svg('rect', { class: 'gr-drag', x: 0, y: y0, width: 0, height: plotH, visibility: 'hidden' });
    parts.cross = svg('line', { class: 'gr-cross', x1: 0, x2: 0, y1: y0, y2: y1, visibility: 'hidden' });
    g.append(parts.band, parts.cross);
    const hit = svg('rect', { class: 'gr-hit', x: LEFT, y: y0, width: width - LEFT - RIGHT, height: plotH });
    g.append(hit);
    hit.addEventListener('pointerdown', down);
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerup', up);
    hit.addEventListener('pointerleave', () => { if (!drag) { hideTip(); parts.cross.setAttribute('visibility', 'hidden'); } });
    parts.svg = g;
    parts.y = { top, y };
    chart.replaceChildren(g);
    drawZoom();
    drawTable();
  }

  function fit(text, px) {
    const most = Math.max(1, Math.floor(px / 6.2));
    return text.length <= most ? text : `${text.slice(0, Math.max(1, most - 1))}…`;
  }

  function mark(m, x, cy, y1, f) {
    const when = clock(f.from + m.at * 1000);
    let shape, title, cls;
    if (m.kind === DEATH) {
      cls = 'death';
      shape = svg('path', { d: `M${x - 4} ${cy - 4}L${x + 4} ${cy + 4}M${x + 4} ${cy - 4}L${x - 4} ${cy + 4}` });
      title = `${when} ${m.who} died${typeof m.other === 'string' ? ` (killed by ${m.other})` : ''}`;
    } else if (m.kind === KILL) {
      cls = m.other === 1 ? 'kill boss' : 'kill';
      const r = m.other === 1 ? 6 : 4;
      shape = svg('path', { d: `M${x} ${cy - r}L${x + r} ${cy}L${x} ${cy + r}L${x - r} ${cy}Z` });
      title = `${when} ${m.who} was killed${m.other === 1 ? ' (boss)' : ''}`;
    } else if (m.kind === SPEECH) {
      cls = 'speech';
      shape = svg('path', { d: `M${x - 5} ${cy - 5}h10v7h-5l-3 3v-3h-2Z` });
      title = `${clock(f.from + m.at * 1000)} ${m.who} says, '${m.other}'`;
    } else {
      cls = m.kind === WIPE ? 'wipe' : 'reset';
      shape = svg('g', {}, svg('line', { x1: x, x2: x, y1: cy + 6, y2: y1 }), svg('rect', { x: x - 4, y: cy - 4, width: 8, height: 8, rx: 2 }));
      title = m.kind === WIPE ? `${when} The raid wiped` : `${when} The fight reset`;
    }
    return svg('g', { class: `gr-mark ${cls}`, 'data-kind': cls.split(' ')[0], 'data-fight': f.number, 'data-at': m.at },
      shape, svg('title', {}, document.createTextNode(title)));
  }

  function niceTicks(max) {
    if (!(max > 0)) return [0, 1];
    const raw = max / 4;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => s >= raw);
    const out = [];
    for (let t = 0; t <= max + step * 0.999; t += step) out.push(t);
    return out;
  }

  // ---------- Zoom ----------

  function pointer(event) {
    const box = parts.svg.getBoundingClientRect();
    return event.clientX - box.left;
  }

  // Snapped to bucket starts, and to fight ends.
  function snap(axis, up) {
    const f = fights.find((x) => axis >= x.base && axis <= x.base + x.seconds) ?? fights[fights.length - 1];
    const local = axis - f.base;
    const b = up ? Math.ceil(local / f.step) : Math.floor(local / f.step);
    return f.base + Math.min(f.seconds, b * f.step);
  }

  function down(event) {
    if (event.button !== 0) return;
    const spot = at(parts.layout, pointer(event));
    if (!spot) return;
    drag = { x: pointer(event), axis: spot.axis };
    event.target.setPointerCapture?.(event.pointerId);
    hideTip();
  }

  function move(event) {
    const x = pointer(event);
    if (drag) {
      const lo = Math.min(drag.x, x), hi = Math.max(drag.x, x);
      parts.band.setAttribute('x', Math.max(LEFT, lo));
      parts.band.setAttribute('width', Math.max(0, Math.min(hi, parts.width - RIGHT) - Math.max(LEFT, lo)));
      parts.band.setAttribute('visibility', 'visible');
      return;
    }
    tip(event, x);
  }

  function up(event) {
    if (!drag) return;
    const x = pointer(event);
    const spot = at(parts.layout, x);
    const start = drag;
    drag = null;
    parts.band.setAttribute('visibility', 'hidden');
    if (!spot || Math.abs(x - start.x) < 4) return;
    const from = snap(Math.min(start.axis, spot.axis), false);
    let to = snap(Math.max(start.axis, spot.axis), true);
    if (to <= from) to = snap(from + 1, true);
    zoomTo(from, to, true);
  }

  function zoomTo(from, to, announce) {
    const whole = span();
    const next = from <= 0 && to >= whole ? null : [from, to];
    // Each new zoom opens the stretch's table.
    if (next && (!zoom || next[0] !== zoom[0] || next[1] !== zoom[1])) view.zoomOpen = true;
    zoom = next;
    drawChart();
    if (announce) {
      const r = range(zoom ?? [0, whole]);
      document.dispatchEvent(new CustomEvent('forge:select-range', { detail: { ...r, source: 'graphs' } }));
    }
  }

  function unzoom(announce) {
    zoomTo(0, span(), announce);
  }

  // The reference-clock stretch [from, to) on the axis covers, as 'forge:select-range' gives it (both ends inclusive).
  function range([from, to]) {
    const first = fights.find((f) => from < f.base + f.seconds) ?? fights[0];
    const last = [...fights].reverse().find((f) => to > f.base) ?? fights[fights.length - 1];
    return { start: stamp(first.from + (Math.max(from, first.base) - first.base) * 1000),
      end: stamp(last.from + (Math.min(to, last.base + last.seconds) - last.base - 1) * 1000) };
  }

  // Another view's range: zoom to the part of the picked fights inside it, or show everything when it covers them all.
  function follow(start, end) {
    const a = parse(start), b = parse(end);
    if (!(a <= b)) return;
    if (!fights) { pending = { start, end }; return; }
    if (!fights.length) return;
    let from = null, to = null;
    for (const f of fights) {
      const lo = Math.max(a, f.from), hi = Math.min(b, f.from + (f.seconds - 1) * 1000);
      if (hi < lo) continue;
      const l = f.base + Math.floor((lo - f.from) / 1000 / f.step) * f.step;
      const h = f.base + Math.min(f.seconds, Math.ceil(((hi - f.from) / 1000 + 1) / f.step) * f.step);
      from ??= l;
      to = h;
    }
    if (from === null) return;
    zoomTo(from, to, false);
  }

  function drawZoom() {
    if (!parts.zoomed) return;
    if (!zoom) {
      parts.zoomed.textContent = `Showing all ${fights.length === 1 ? 'of the fight' : `${fights.length} fights`} (${duration(span())}${fights.length > 1 ? ' of fighting' : ''}).`;
      parts.clear.hidden = true;
      return;
    }
    const r = range(zoom);
    parts.zoomed.textContent = `Zoomed to ${clock(parse(r.start))} – ${clock(parse(r.end))} (${duration(seconds(...zoom))}). ` +
      (parts.mode === 'summary' ? 'The totals above are this stretch\'s.'
        : 'This stretch\'s totals are just under the graph; the table below still covers the whole pick.');
    parts.clear.hidden = false;
  }

  // ---------- Hover ----------

  function tip(event, x) {
    const L = parts.layout;
    const spot = at(L, x);
    if (!spot) return;
    const f = spot.piece.f, i = fights.indexOf(f);
    const b = Math.min(f.n - 1, Math.floor((spot.axis - f.base) / f.step));
    const cx = xOf(L, spot.piece, Math.min(spot.piece.hi, f.base + (b + 0.5) * f.step));
    parts.cross.setAttribute('x1', cx);
    parts.cross.setAttribute('x2', cx);
    parts.cross.setAttribute('visibility', 'visible');
    const rate = parts.metric.rate;
    const lines = parts.drawn.map((line) => ({ name: line.name, color: line.color, value: line.per[i]?.[b] ?? 0, total: line.total, rate: line.rate ?? rate }));
    const all = parts.lines.actors.map((a) => ({ name: a.name, value: a.fights[i] ? rates(a.fights[i], f)[b] : 0 }))
      .filter((a) => a.value > 0).sort((a, c) => c.value - a.value).slice(0, 3);
    const marks = f.marks.filter((m) => drawnMark(m) && Math.abs(xOf(L, spot.piece, f.base + Math.max(0, Math.min(f.seconds - 1, m.at)) + 0.5) - cx) <= 6);
    const from = f.from + b * f.step * 1000;
    const box = el('div', { class: 'gr-tip-in' },
      el('div', { class: 'gr-tip-time' }, f.step > 1 ? `${clock(from)}–${clock(from + (f.step - 1) * 1000)}` : clock(from),
        el('span', {}, ` · ${f.number}. ${f.label}`)),
      el('div', { class: 'gr-tip-what' }, `${parts.metric.name} per second${view.smooth ? ` (${view.smooth} s smoothing)` : ''}`),
      el('table', {}, el('tbody', {}, lines.map((l) => el('tr', { class: l.total ? 'total' : null },
        el('td', {}, swatch(l.color), l.name), el('td', { class: 'num' }, `${compact(l.value)} ${l.rate}`))))),
      all.length ? el('div', { class: 'gr-tip-top' }, 'Most at this moment: ',
        all.map((a) => `${a.name} ${compact(a.value)}`).join(', ')) : null,
      marks.length ? el('ul', {}, marks.slice(0, 6).map((m) => el('li', {}, describe(m)))) : null);
    if (!parts.tip) parts.tip = document.body.appendChild(el('div', { class: 'gr-tip', role: 'tooltip' }));
    parts.tip.replaceChildren(box);
    parts.tip.hidden = false;
    const w = parts.tip.offsetWidth, h = parts.tip.offsetHeight;
    const left = event.clientX + 16 + w > window.innerWidth ? event.clientX - 16 - w : event.clientX + 16;
    parts.tip.style.left = `${Math.max(4, left)}px`;
    parts.tip.style.top = `${Math.max(4, Math.min(window.innerHeight - h - 4, event.clientY - h / 2))}px`;
  }

  function describe(m) {
    if (m.kind === DEATH) return `✕ ${m.who} died${typeof m.other === 'string' ? ` (${m.other})` : ''}`;
    if (m.kind === KILL) return `◆ ${m.who} was killed`;
    if (m.kind === SPEECH) return `💬 ${m.who}: ${m.other}`;
    return m.kind === WIPE ? '■ Wipe' : '■ Reset';
  }

  function hideTip() {
    if (parts.tip) {
      parts.tip.remove();
      delete parts.tip;
    }
  }

  // ---------- The table ----------

  function drawTable() {
    if (parts.mode === 'summary') return drawSums();
    const [from, to] = zoom ?? [0, span()];
    // Unzoomed, the rates use the pick's time, as the Summary does (a part of a fight counts from its mobs' first to last hit).
    const time = zoom ? seconds(from, to) : pick.seconds;
    const { actors, total } = parts.lines;
    const rows = actors.map((a) => ({ a, amount: within(a.fights, from, to) })).filter((r) => r.amount > 0)
      .sort((x, y) => y.amount - x.amount || (x.a.name < y.a.name ? -1 : 1));
    const raid = within(total, from, to);
    const whole = rows.filter((r) => r.a.ours).reduce((n, r) => n + r.amount, 0);
    const pickSet = chosen(actors);
    const rate = parts.metric.rate;
    parts.rows = { metric: view.metric, seconds: time, range: zoom ? range(zoom) : null, raid,
      rows: rows.map((r) => ({ actor: r.a.name, amount: r.amount, owner: r.a.pet, pets: [...r.a.pets] })) };
    const drawnCount = rows.filter((r) => pickSet.has(r.a.name)).length;
    parts.foldHead.textContent = zoom
      ? `Totals for the zoomed stretch, and the lines to draw (${drawnCount} drawn)`
      : `Choose the lines to draw (${drawnCount} of ${count(rows.length)} drawn)`;
    const open = zoom ? view.zoomOpen : view.open;
    if (parts.fold.open !== open) parts.fold.open = open;
    const toggle = (name, on) => {
      const key = `${view.metric}/${folded()}/${view.mobs}`;
      const set = new Set(chosen(actors));
      if (on) set.add(name); else set.delete(name);
      view.chosen[key] = set;
      drawChart();
    };
    parts.table.replaceChildren(
      el('table', { class: 'grid gr-table', 'data-seconds': time, 'data-raid': raid },
        el('thead', {}, el('tr', {}, el('th', { class: 'show' }, el('span', { class: 'sr' }, 'Draw')), el('th', {}, 'Name'),
          el('th', { class: 'num' }, parts.metric.name), el('th', { class: 'num' }, rate), el('th', { class: 'num' }, '%'))),
        el('tbody', {}, rows.slice(0, view.more ? rows.length : LIMIT).map((r) => el('tr', { 'data-actor': r.a.name, 'data-amount': r.amount,
          'data-owner': r.a.pet, 'data-pets': r.a.pets.size || null, class: r.a.ours ? null : 'mob' },
          el('td', { class: 'show' }, el('label', { title: `Draw ${r.a.name}` }, el('input', { type: 'checkbox', checked: pickSet.has(r.a.name) ? true : null,
            'aria-label': `Draw ${r.a.name}`, onchange: (e) => toggle(r.a.name, e.target.checked) }), swatch(pickSet.has(r.a.name) ? r.a.color : 'transparent'))),
          el('td', { class: 'name', title: r.a.pet ? `${r.a.name} (${r.a.pet}'s pet)` : r.a.pets.size ? `${r.a.name}, with ${[...r.a.pets].join(', ')}` : r.a.name || 'Unnamed' },
            r.a.name || el('i', {}, 'Unnamed'),
            r.a.pet && !r.a.name.toLowerCase().startsWith(r.a.pet.toLowerCase()) ? el('span', { class: 'gr-pet' }, ` ${r.a.pet}'s pet`) : null,
            r.a.pets.size ? el('span', { class: 'gr-pet gr-with' }, r.a.pets.size === 1 ? ` + ${[...r.a.pets][0]}` : ` + ${r.a.pets.size} pets`) : null),
          el('td', { class: 'num' }, count(r.amount)),
          el('td', { class: 'num' }, time > 0 ? count(r.amount / time) : '—'),
          el('td', { class: 'num muted' }, r.a.ours && whole > 0 ? `${(r.amount / whole * 100).toFixed(1)}%` : '')))),
        el('tfoot', {}, el('tr', {}, el('td'), el('td', {}, 'Raid total'), el('td', { class: 'num' }, count(raid)),
          el('td', { class: 'num' }, time > 0 ? count(raid / time) : '—'), el('td')))),
      rows.length > LIMIT ? el('button', { type: 'button', class: 'more gr-more', onclick: () => { view.more = !view.more; drawTable(); } },
        view.more ? 'Show fewer' : `Show all ${count(rows.length)}`) : '',
      rows.length ? '' : el('p', { class: 'hint' }, 'Nothing in this stretch.'));
  }

  // The Summary's totals: the raid's, over the pick (rates over its time, as the Summary's) or the zoomed stretch.
  function drawSums() {
    const [from, to] = zoom ?? [0, span()];
    const time = zoom ? seconds(from, to) : pick.seconds;
    const totals = {};
    for (const s of parts.lines.sums) {
      const amount = totals[s.key] = within(s.fights, from, to);
      const on = !view.off[s.key];
      const b = parts.sums[s.key];
      b.amount.textContent = compact(amount);
      b.rate.textContent = time > 0 ? `${compact(amount / time)} ${s.rate}` : '—';
      b.button.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.button.title = `${count(amount)} ${s.name.toLowerCase()} over ${duration(time)}${zoom ? ' (the zoomed stretch)' : ''}. ` +
        `${on ? 'Hide' : 'Show'} its line.`;
    }
    parts.rows = { metric: 'summary', seconds: time, range: zoom ? range(zoom) : null, totals };
  }

  // ---------- Events ----------

  document.addEventListener('forge:select-segments', (event) => {
    if (!root || !call) return;
    // A range announced before the graphs came belongs to the earlier pick.
    pending = null;
    if (!event.detail?.fights?.length && !window.ForgeViews?.segments?.breakdown?.()) return;
    if (visible) refresh();
  });

  document.addEventListener('forge:select-range', (event) => {
    const { start, end, source } = event.detail ?? {};
    if (source === 'graphs' || !root || !call || typeof start !== 'string' || typeof end !== 'string') return;
    // The picker's own range comes with a new pick, which refresh() takes care of.
    if (source === 'segments') return;
    follow(start, end);
  });

  // The meter's class shown changed (classes.js), or was just worked out: its lines, in place of any picked by hand for
  // the measure when it changed.
  document.addEventListener('forge:meter-class', (event) => {
    const d = event.detail ?? {};
    if (!root || !fights || parts.mode !== 'metric' || METRICS.find((m) => m.key === view.metric)?.tab !== d.tab) return;
    if (d.changed) for (const key of Object.keys(view.chosen)) if (key.startsWith(`${view.metric}/`)) delete view.chosen[key];
    drawChart();
  });

  document.addEventListener('forge:open', (event) => {
    const d = event.detail ?? {};
    if (![...METRICS, SUMMARY].some((m) => m.tab === d.tab) || !root || !call) return;
    // After the tab shell has moved the graph into the tab (its own listener may come later).
    queueMicrotask(() => {
      if (!root) return;
      const docks = docked();
      if (failed) {
        heading();
        refresh();
      } else if (fights && docks && (docks === SUMMARY ? parts.mode !== 'summary' : parts.mode !== 'metric' || docks.key !== view.metric)) draw();
      else heading();
      if (typeof d.start === 'string' && typeof d.end === 'string') follow(d.start, d.end);
    });
  });

  // Pets folded in or shown apart: the lines again; their deaths shown or not: the marks.
  document.addEventListener('forge:pets', () => {
    if (root && fights && !old && parts.mode) draw();
  });

  // What the table shows: the metric, the seconds its rates use, the zoomed range (null for everything), every row (with
  // a pet's owner, and the pets in an owner's).
  const table = () => parts.rows ? JSON.parse(JSON.stringify(parts.rows)) : null;
  const ready = () => !busy && (!!(fights && parts.rows) || old);

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { graphs: { show, clear, table, ready, isOld: () => old } });
})();
