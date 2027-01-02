// EQ Log Forge page: the Events tab, in the manner of Warcraft Logs' Events view: every line of the merged raid in the
// fights picked, in order, with who did what to whom, the amount, the spell, the line itself and how many logs saw it.
// The rows are exactly the master log's lines over each fight. Filters narrow them by kind, actor and target (with their
// pets, if you like) and text; the time range follows the other views ('forge:select-range' and the segment picker's
// 'forge:select-segments'). Clicking a time picks the 10 seconds either side of it for the other views; clicking a name
// opens that player's breakdown (breakdown.js).
// The engine sends one fight at a time (Core/RaidEventList.cs through Bridge.Events.cs, or a shared raid's events-N.json),
// as columns over a string table, and only once this view is on screen. Big fights hold tens of thousands of lines, so the
// list draws only the rows in view, and filtering runs over the columns.
//   ForgeViews.events.show(call, result, options) / clear()
// 'forge:open' with { tab: 'events', fight, at, actor, target, kind } shows that fight from that moment with those filters;
// with mark: { kind, actor, target } as well (any of them), it marks the first row of that second that matches, without
// filtering (a busy second holds hundreds of rows), else the first row of that second.
(function () {
  'use strict';

  const ROW = 28;          // px per row (style.css .ev-row)
  const OVERSCAN = 8;
  const MARKS = /[\u0001-\u0004]/g;
  const KINDS = {
    damage: { name: 'Damage', tip: 'Hits that did damage' },
    avoided: { name: 'Avoided', tip: 'Misses, ripostes, parries, dodges, blocks and other hits avoided' },
    heal: { name: 'Heals', tip: 'Heals and heals over time' },
    cast: { name: 'Casts', tip: 'Spells and songs begun' },
    ability: { name: 'Abilities', tip: 'Abilities activated' },
    effect: { name: 'Effects', tip: 'Spell effects that landed or wore off' },
    death: { name: 'Deaths', tip: 'Players, pets and mobs slain' },
    speech: { name: 'Speech', tip: 'What mobs said, shouted or emoted' },
    interrupt: { name: 'Interrupts', tip: 'Spells interrupted' },
    taunt: { name: 'Taunts', tip: 'Taunts, and failed taunts' },
    unconscious: { name: 'Unconscious', tip: 'Knocked unconscious, and coming to again' },
    mez: { name: 'Mez breaks', tip: 'Mesmerized mobs woken, and who woke them' },
    loot: { name: 'Loot', tip: 'Loot, rolls and hand-outs' },
    zone: { name: 'Zone', tip: 'The raid moved to another zone' },
    other: { name: 'Other', tip: 'Other lines the master log keeps, such as pets naming their owner' }
  };
  const ORDER = Object.keys(KINDS);

  // ---------- Formatting (times are 'yyyy-MM-dd HH:mm:ss' on the reference clock) ----------

  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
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
  const offset = (s) => s < 3600 ? `${Math.floor(s / 60)}:${pad(s % 60)}` : `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  // ---------- State ----------

  let call = null;
  let generation = 0;   // bumps with every show and clear, so an older raid's answers are dropped
  let root = null;
  let observer = null;
  let visible = false;
  let list = null;      // the engine's FightList: numbers, starts and ends
  let cache = new Map(); // fight number -> Promise of its decoded rows
  let missing = false;  // a shared raid merged before this view
  let pick = null;      // { fights: Set, ranges: [{ from, to }] } from the segment picker; null for everything
  let range = null;     // { from, to, source } a time range another view chose; null for the pick
  let pending = null;   // a 'forge:open' that came before the rows
  let scope = [];       // the decoded fights shown
  let shown = [];       // per scope fight: Int32Array of the rows that pass the filters
  let starts = [];      // where each fight's rows begin in the list
  let total = 0;
  let focus = null;     // { fight, row, at, mark } the row to mark (row -1: the first shown at or after at, see reveal)
  let refreshes = 0;   // bumps with every refresh, so only the latest one draws
  let drawn = 0;        // how many times the list was filtered, so the checks can wait for it
  const filters = { kinds: null, actor: '', target: '', pets: true, search: '' };
  const parts = {};

  // ---------- Showing and clearing (called by app.js and raid.js) ----------

  function show(engineCall) {
    clear();
    call = engineCall;
    root = document.getElementById('events-view');
    if (!root) return;
    const mine = generation;
    root.hidden = false;
    build();
    parts.status.textContent = 'The lines load when you open this tab.';
    observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting) || visible) return;
      visible = true;
      if (mine === generation) load(mine);
    });
    observer.observe(root);
  }

  function clear() {
    generation++;
    observer?.disconnect();
    observer = null;
    visible = false;
    list = null;
    cache = new Map();
    missing = false;
    pick = range = focus = null;
    scope = shown = starts = [];
    total = 0;
    Object.assign(filters, { kinds: null, actor: '', target: '', pets: true, search: '' });
    if (root) {
      root.hidden = true;
      root.replaceChildren();
    }
  }

  async function load(mine) {
    try {
      list = await call('fights', {});
    } catch (error) {
      if (mine === generation) fail(error);
      return;
    }
    if (mine !== generation) return;
    if (!list?.fights?.length) {
      parts.status.textContent = 'No combat in this window, so there are no fights to list.';
      return;
    }
    await refresh(mine);
  }

  function fail(error) {
    parts.error.hidden = false;
    parts.error.textContent = `The events couldn't be loaded: ${error?.message || error}`;
  }

  // One fight's rows, decoded once: its texts are put together the first time a filter or the list needs them.
  function fight(number) {
    if (!cache.has(number)) {
      cache.set(number, Promise.resolve(call('events', { number })).then((data) => data && decode(data)));
    }
    return cache.get(number);
  }

  function decode(d) {
    const start = parse(d.start);
    const lower = d.names.map((n) => n.toLowerCase());
    const byName = new Map();
    lower.forEach((n, i) => { if (!byName.has(n)) byName.set(n, i); });
    const owners = new Map();
    for (const [pet, owner] of d.pets) owners.set(pet, owner);
    let texts = null, search = null;
    const f = {
      number: d.number, start, end: start + (d.seconds - 1) * 1000, seconds: d.seconds, data: d, n: d.at.length, byName, owners,
      lower,
      text(i) {
        if (!texts) texts = new Array(d.at.length);
        let t = texts[i];
        if (t === undefined) {
          t = texts[i] = d.lines[d.text[i]].replace(MARKS, (m) => m === '\u0001' ? d.names[d.actor[i]] : m === '\u0002'
            ? d.names[d.target[i]] : m === '\u0003' ? String(d.amount[i]) : d.names[d.spell[i]]);
        }
        return t;
      },
      search() {
        if (!search) {
          search = new Array(d.at.length);
          for (let i = 0; i < d.at.length; i++) search[i] = f.text(i).toLowerCase();
        }
        return search;
      }
    };
    return f;
  }

  // ---------- What's in scope ----------

  // The fights the time range or the pick touches, and the stretches within them.
  function wanted() {
    if (!list) return { numbers: [], ranges: null };
    const fights = list.fights.map((f) => ({ number: f.number, from: parse(f.start), to: parse(f.end) }));
    if (range) {
      return { numbers: fights.filter((f) => f.from <= range.to && f.to >= range.from).map((f) => f.number),
        ranges: [{ from: range.from, to: range.to }] };
    }
    if (pick) return { numbers: fights.filter((f) => pick.fights.has(f.number)).map((f) => f.number), ranges: pick.ranges };
    return { numbers: fights.map((f) => f.number), ranges: null };
  }

  async function refresh(mine = generation) {
    if (!list || !visible) return;
    if (pending) {
      apply(pending);
      pending = null;
    }
    const token = ++refreshes;
    const latest = () => token === refreshes && mine === generation;
    const want = wanted();
    parts.error.hidden = true;
    let done = 0;
    if (want.numbers.some((n) => !cache.has(n))) parts.status.textContent = 'Reading the lines…';
    const loading = want.numbers.map((n) => fight(n).then((f) => {
      done++;
      if (want.numbers.length > 1 && latest()) parts.status.textContent = `Reading the lines… ${done} of ${want.numbers.length} fights`;
      return f;
    }));
    let fights;
    try {
      fights = await Promise.all(loading);
    } catch (error) {
      if (latest()) fail(error);
      return;
    }
    // A later refresh (another range, pick or 'forge:open') has taken over.
    if (!latest()) return;
    if (fights.some((f) => !f)) {
      missing = true;
      parts.status.textContent = '';
      parts.body.replaceChildren(el('p', { class: 'notice ev-missing' }, 'This raid was merged before the Events list ' +
        'existed, so it has none yet. It will appear after the next merge (adding a clip or choosing Merge again does it).'));
      return;
    }
    scope = fights.map((f) => ({ f, ranges: want.ranges }));
    drawFilters();
    run();
  }

  // ---------- Filtering ----------

  // The names a filter means in a fight: the name itself, and its pets when asked.
  function who(f, name) {
    if (!name) return null;
    const index = f.byName.get(name.toLowerCase());
    const set = new Set();
    if (index !== undefined) set.add(index);
    if (filters.pets) for (const [pet, owner] of f.owners) if (f.lower[owner] === name.toLowerCase()) set.add(pet);
    return set;
  }

  function within(t, ranges) {
    if (!ranges) return true;
    for (const r of ranges) if (t >= r.from && t <= r.to) return true;
    return false;
  }

  function filter(s) {
    const { f, ranges } = s;
    const d = f.data;
    const kinds = filters.kinds ? d.kinds.map((k) => filters.kinds.has(k)) : null;
    const actors = who(f, filters.actor), targets = who(f, filters.target);
    const query = filters.search.trim().toLowerCase();
    const texts = query ? f.search() : null;
    const out = new Int32Array(f.n);
    let n = 0;
    for (let i = 0; i < f.n; i++) {
      if (kinds && !kinds[d.kind[i]]) continue;
      if (actors && !actors.has(d.actor[i])) continue;
      if (targets && !targets.has(d.target[i])) continue;
      if (ranges && !within(f.start + d.at[i] * 1000, ranges)) continue;
      if (texts && !texts[i].includes(query)) continue;
      out[n++] = i;
    }
    return out.subarray(0, n);
  }

  // Lines of each kind in scope before the kind filter, for the chips.
  function kindCounts() {
    const counts = Object.fromEntries(ORDER.map((k) => [k, 0]));
    for (const { f, ranges } of scope) {
      const d = f.data;
      for (let i = 0; i < f.n; i++) {
        if (ranges && !within(f.start + d.at[i] * 1000, ranges)) continue;
        counts[d.kinds[d.kind[i]]] = (counts[d.kinds[d.kind[i]]] ?? 0) + 1;
      }
    }
    return counts;
  }

  function run({ keep = false } = {}) {
    const top = parts.scroll?.scrollTop ?? 0;
    shown = scope.map(filter);
    drawn++;
    starts = [];
    total = 0;
    for (const rows of shown) {
      starts.push(total);
      total += rows.length;
    }
    drawHead();
    parts.space.style.height = `${total * ROW}px`;
    parts.empty.hidden = total > 0;
    if (!keep) parts.scroll.scrollTop = 0;
    else parts.scroll.scrollTop = top;
    if (focus) reveal();
    draw();
  }

  // ---------- Drawing ----------

  function build() {
    parts.error = el('p', { class: 'notice error', role: 'alert', hidden: true });
    parts.status = el('p', { class: 'hint ev-status', 'aria-live': 'polite' });
    parts.filters = el('div', { class: 'ev-filters' });
    parts.space = el('div', { class: 'ev-space' });
    parts.rows = el('div', { class: 'ev-rows', role: 'rowgroup' });
    parts.space.append(parts.rows);
    parts.scroll = el('div', { class: 'ev-scroll', tabindex: '0', 'aria-label': 'Events' }, parts.space);
    parts.scroll.addEventListener('scroll', () => requestAnimationFrame(draw), { passive: true });
    parts.empty = el('p', { class: 'ev-empty', hidden: true }, 'No lines match. Clear a filter or pick more of the raid.');
    parts.table = el('div', { class: 'ev-table', role: 'table', 'aria-label': 'Events' },
      el('div', { class: 'ev-row ev-header', role: 'row' }, ['Time', 'Kind', 'Actor', 'Target', 'Amount', 'Spell', 'Line', 'Logs']
        .map((h, i) => el('span', { role: 'columnheader', class: i === 4 || i === 7 ? 'num' : null }, h))),
      parts.scroll, parts.empty);
    parts.body = el('div', { class: 'ev-body' }, parts.filters, parts.table);
    root.replaceChildren(
      el('div', { class: 'ev-top' },
        el('h2', {}, 'Events'),
        parts.status),
      el('p', { class: 'hint ev-hint' }, 'Every line of the merged log in the fights picked, in order. Click a time to show ' +
        'the 10 seconds around it in the other views, or a name to open that player\'s breakdown. Hover the logs count to ' +
        'see whose logs saw the line.'),
      parts.error, parts.body);
  }

  function drawHead() {
    const lines = scope.reduce((n, s) => n + s.f.n, 0);
    const whole = range && list?.fights.find((f) => parse(f.start) === range.from && parse(f.end) === range.to);
    const what = whole ? `Fight ${whole.number}${label(whole.number)}, ${clock(range.from)} – ${clock(range.to)}`
      : range ? `${clock(range.from)} – ${clock(range.to)}`
      : scope.length === 1 ? `Fight ${scope[0].f.number}${label(scope[0].f.number)}`
      : `${plural(scope.length, 'fight')}`;
    parts.status.replaceChildren(
      el('span', { class: 'ev-count' }, `${count(total)} ${total === 1 ? 'line' : 'lines'}`),
      total !== lines && !scope.some((s) => s.ranges) ? ` of ${count(lines)}` : '',
      ` · ${what}`,
      range ? el('button', { type: 'button', class: 'link ev-whole', onclick: () => { range = null; refresh(); } },
        pick ? 'Show the whole pick' : 'Show every fight') : '');
  }

  function label(number) {
    const target = list?.fights.find((f) => f.number === number)?.target;
    return target ? `: ${target}` : '';
  }

  function drawFilters() {
    const counts = kindCounts();
    const present = ORDER.filter((k) => counts[k] > 0);
    const chip = (key, name, n, tip) => {
      const on = key === 'all' ? !filters.kinds : !!filters.kinds?.has(key);
      return el('button', { type: 'button', class: `ev-chip ${key}`, 'data-kind': key, 'aria-pressed': on ? 'true' : 'false', title: tip,
        onclick: () => toggleKind(key) }, el('span', { class: 'ev-dot', 'aria-hidden': 'true' }), name,
      el('span', { class: 'n' }, count(n)));
    };
    const names = new Map();
    for (const { f } of scope) for (const n of f.data.names) names.set(n.toLowerCase(), names.get(n.toLowerCase()) ?? n);
    // Only actors and targets, not spells.
    const people = new Set();
    for (const { f } of scope) {
      const d = f.data;
      for (let i = 0; i < f.n; i++) {
        if (d.actor[i] >= 0) people.add(f.lower[d.actor[i]]);
        if (d.target[i] >= 0) people.add(f.lower[d.target[i]]);
      }
    }
    const sorted = [...people].map((k) => names.get(k)).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
    const picker = (key, label, none) => {
      const select = el('select', { class: `ev-${key}`, 'aria-label': label },
        el('option', { value: '' }, none), sorted.map((n) => el('option', { value: n }, n)));
      if (filters[key] && !people.has(filters[key].toLowerCase())) select.append(el('option', { value: filters[key] }, filters[key]));
      select.value = filters[key];
      select.addEventListener('change', () => { filters[key] = select.value; focus = null; run(); });
      return el('label', { class: 'ev-field' }, el('span', {}, label), select);
    };
    const pets = el('input', { type: 'checkbox', class: 'ev-pets' });
    pets.checked = filters.pets;
    pets.addEventListener('change', () => { filters.pets = pets.checked; run(); });
    const search = el('input', { type: 'search', class: 'ev-search', placeholder: 'Find text in the lines…', 'aria-label': 'Find text' });
    search.value = filters.search;
    let timer = 0;
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { filters.search = search.value; focus = null; run(); }, 150);
    });
    parts.filters.replaceChildren(
      el('div', { class: 'ev-chips', role: 'group', 'aria-label': 'Kinds of lines' },
        chip('all', 'Everything', present.reduce((n, k) => n + counts[k], 0), 'Show every kind of line'),
        present.map((k) => chip(k, KINDS[k].name, counts[k], KINDS[k].tip))),
      el('div', { class: 'ev-fields' },
        picker('actor', 'Actor', 'Anyone'),
        picker('target', 'Target', 'Anyone'),
        el('label', { class: 'ev-check', title: 'Count what their pets did, and what was done to them, as theirs' }, pets, 'With their pets'),
        search));
  }

  function toggleKind(key) {
    if (key === 'all') filters.kinds = null;
    else {
      const on = new Set(filters.kinds ?? []);
      if (on.has(key)) on.delete(key); else on.add(key);
      filters.kinds = on.size ? on : null;
    }
    for (const b of parts.filters.querySelectorAll('.ev-chip')) {
      const k = b.dataset.kind;
      b.setAttribute('aria-pressed', (k === 'all' ? !filters.kinds : !!filters.kinds?.has(k)) ? 'true' : 'false');
    }
    run();
  }

  // The list position of row `at` (0-based) as [scope index, row index in its fight].
  function locate(at) {
    let low = 0, high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= at) low = mid; else high = mid - 1;
    }
    return [low, shown[low][at - starts[low]]];
  }

  function draw() {
    if (!parts.scroll || !scope.length) return;
    const height = parts.scroll.clientHeight || 600;
    const first = Math.max(0, Math.floor(parts.scroll.scrollTop / ROW) - OVERSCAN);
    const last = Math.min(total, Math.ceil((parts.scroll.scrollTop + height) / ROW) + OVERSCAN);
    parts.rows.style.transform = `translateY(${first * ROW}px)`;
    const rows = [];
    for (let at = first; at < last; at++) {
      const [s, i] = locate(at);
      rows.push(row(scope[s].f, i, at));
    }
    parts.rows.replaceChildren(...rows);
  }

  function row(f, i, at) {
    const d = f.data;
    const kind = d.kinds[d.kind[i]];
    const t = f.start + d.at[i] * 1000;
    const name = (index, side) => index < 0 ? el('span', { class: 'ev-none' }) :
      el('button', { type: 'button', class: 'ev-name', title: `Open ${d.names[index]}'s breakdown`,
        onclick: () => openBreakdown(d.names[index], side === 'target' ? 'taken' : kind === 'heal' ? 'healing' : 'dealt') },
      d.names[index]);
    const seen = d.sets[d.seen[i]];
    const logs = seen.map((l) => d.logs[l]);
    const text = f.text(i);
    const marked = focus && focus.fight === f.number && focus.row === i;
    return el('div', { class: `ev-row${marked ? ' focus' : ''}${at % 2 ? ' odd' : ''}`, role: 'row', 'data-kind': kind,
      'data-fight': f.number, 'data-row': i, 'data-time': stamp(t) },
    el('span', { class: 'ev-time', role: 'cell' },
      el('button', { type: 'button', class: 'ev-at', title: 'Show the 10 seconds either side in the other views',
        onclick: () => pickAround(t, f.number, i) }, clock(t)),
      el('span', { class: 'ev-into', title: `Into fight ${f.number}` }, `+${offset(d.at[i])}`)),
    el('span', { class: `ev-kind ${kind}`, role: 'cell' }, KINDS[kind]?.name ?? kind),
    el('span', { class: 'ev-who', role: 'cell' }, name(d.actor[i], 'actor')),
    el('span', { class: 'ev-who', role: 'cell' }, name(d.target[i], 'target')),
    el('span', { class: 'num ev-amount', role: 'cell' }, amount(kind, d.amount[i])),
    spellCell(d.spell[i] >= 0 ? d.names[d.spell[i]] : ''),
    el('span', { class: 'ev-text', role: 'cell', title: text }, text),
    el('span', { class: 'num ev-logs', role: 'cell', title: logs.length ? `Seen by ${logs.join(', ')}` : 'Agreed by the logs' },
      `${logs.length}/${d.logs.length}`));
  }

  // A spell or ability's name; hovering it shows what it does, when the spell catalog (spells.js) knows it.
  const described = new Map();
  function describe(name) {
    if (!described.has(name)) {
      described.set(name, Promise.resolve(window.ForgeSpells?.describe?.(name)).then((spell) => {
        if (!spell) return name;
        const lasts = typeof spell.duration === 'number' ? (spell.duration ? `Lasts ${spell.duration} s` : '') : spell.duration ? `Lasts ${spell.duration}` : '';
        const when = [lasts, [spell.classes ?? []].flat().join(', ')].filter(Boolean).join(' · ');
        return [spell.name || name, spell.description, when].filter(Boolean).join('\n');
      }, () => name));
    }
    return described.get(name);
  }

  function spellCell(name) {
    const cell = el('span', { class: 'ev-spell', role: 'cell', title: name || null }, name);
    if (name && window.ForgeSpells?.describe) {
      cell.addEventListener('mouseenter', () => describe(name).then((tip) => { cell.title = tip; }), { once: true });
    }
    return cell;
  }

  function amount(kind, n) {
    if (kind === 'damage' || kind === 'heal') return count(n);
    if (kind === 'effect') return n ? 'landed' : 'wore off';
    if (kind === 'taunt') return n ? '' : 'failed';
    if (kind === 'unconscious') return n ? '' : 'came to';
    return '';
  }

  // ---------- Clicks ----------

  function pickAround(t, number, i) {
    focus = { fight: number, row: i, at: t };
    for (const r of parts.rows.querySelectorAll('.ev-row.focus')) r.classList.remove('focus');
    parts.rows.querySelector(`.ev-row[data-fight="${number}"][data-row="${i}"]`)?.classList.add('focus');
    document.dispatchEvent(new CustomEvent('forge:select-range',
      { detail: { start: stamp(t - 10000), end: stamp(t + 10000), source: 'events' } }));
  }

  function openBreakdown(actor, tab) {
    const breakdown = window.ForgeViews?.breakdown;
    if (!breakdown?.open) return;
    const pickNow = window.ForgeViews?.segments?.breakdown?.();
    const numbers = scope.map((s) => s.f.number);
    const context = pickNow && !range ? pickNow : { call, key: pickNow?.key ?? cache, fights: numbers,
      labels: Object.fromEntries(numbers.map((n) => [n, label(n).slice(2) || `Fight ${n}`])) };
    breakdown.open({ ...context, actor, tab });
  }

  // Scrolls the marked row into the middle of the list; a row asked for by time is the first shown at or after it, or the
  // first of that second that matches focus.mark.
  function reveal() {
    const s = scope.findIndex((x) => x.f.number === focus.fight);
    if (s < 0) return;
    const rows = shown[s];
    const f = scope[s].f;
    let at = 0;
    if (focus.row < 0) {
      while (at < rows.length && f.start + f.data.at[rows[at]] * 1000 < focus.at) at++;
      if (at >= rows.length) return;
      const found = focus.mark ? marked(f, rows, at) : -1;
      if (found >= 0) at = found;
      focus.row = rows[at];
    } else {
      while (at < rows.length && rows[at] < focus.row) at++;
      if (at >= rows.length) return;
    }
    const top = (starts[s] + at) * ROW - (parts.scroll.clientHeight || 600) / 2 + ROW;
    parts.scroll.scrollTop = Math.max(0, top);
  }

  // Where in rows (from the first at the asked-for moment) the first row of that second matching focus.mark is; -1 if none.
  function marked(f, rows, from) {
    const d = f.data, { kind, actor, target } = focus.mark;
    const second = d.at[rows[from]];
    for (let k = from; k < rows.length && d.at[rows[k]] === second; k++) {
      const i = rows[k];
      if (kind && d.kinds[d.kind[i]] !== kind) continue;
      if (actor && (d.actor[i] < 0 || f.lower[d.actor[i]] !== actor)) continue;
      if (target && (d.target[i] < 0 || f.lower[d.target[i]] !== target)) continue;
      return k;
    }
    return -1;
  }

  // A 'forge:open' for this tab: that fight (or the one at that moment), from that moment, with those filters.
  function apply(detail) {
    const { fight: number, at, actor, target, kind, mark } = detail;
    filters.actor = typeof actor === 'string' ? actor : '';
    filters.target = typeof target === 'string' ? target : '';
    filters.kinds = typeof kind === 'string' && KINDS[kind] ? new Set([kind]) : null;
    filters.search = '';
    const when = parse(at);
    const f = list?.fights.find((x) => x.number === Number(number)) ??
      (Number.isFinite(when) ? list?.fights.find((x) => parse(x.start) <= when && parse(x.end) >= when) : null);
    if (f) range = { from: parse(f.start), to: parse(f.end) };
    const text = (x) => typeof x === 'string' && x ? x.toLowerCase() : '';
    // From the address (tabs.js) the mark comes back as the JSON it was written as.
    let asked = mark;
    if (typeof asked === 'string') {
      try { asked = JSON.parse(asked); } catch { asked = null; }
    }
    const wanted = asked && typeof asked === 'object' ? { kind: text(asked.kind), actor: text(asked.actor), target: text(asked.target) } : null;
    focus = f && Number.isFinite(when)
      ? { fight: f.number, row: -1, at: when, mark: wanted && (wanted.kind || wanted.actor || wanted.target) ? wanted : null } : null;
  }

  document.addEventListener('forge:open', (event) => {
    const detail = event.detail ?? {};
    if (detail.tab !== 'events' || !root || root.hidden) return;
    if (!visible) {
      // Opened by name before it scrolled into view: load now.
      visible = true;
      pending = detail;
      load(generation);
      return;
    }
    if (!list) {
      pending = detail;
      return;
    }
    apply(detail);
    refresh();
  });
  // Another view chose a time range.
  document.addEventListener('forge:select-range', (event) => {
    const { start, end, source } = event.detail ?? {};
    if (source === 'events' || !root || root.hidden) return;
    const from = parse(start), to = parse(end);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return;
    if (range && range.from === from && range.to === to) return;
    range = { from, to };
    focus = null;
    refresh();
  });

  // The segment picker's pick: its fights, and the picked mobs' stretches in them.
  document.addEventListener('forge:select-segments', (event) => {
    const { ranges, fights, all } = event.detail ?? {};
    if (!root || root.hidden) return;
    pick = all || !Array.isArray(fights) ? null : { fights: new Set(fights),
      ranges: (ranges ?? []).map((r) => ({ from: parse(r.start), to: parse(r.end) })) };
    range = null;
    focus = null;
    refresh();
  });

  // For the end-to-end checks (Tools/web-e2e/events.cjs): a fight's lines, all of them, as the list writes them.
  async function lines(number) {
    const f = await fight(number);
    if (!f) return null;
    const out = [];
    for (let i = 0; i < f.n; i++) out.push(`${stamp(f.start + f.data.at[i] * 1000)} ${f.text(i)}`);
    return out;
  }

  // What the list shows now, also for the checks.
  function current() {
    return { total, fights: scope.map((s) => s.f.number), range: range && { start: stamp(range.from), end: stamp(range.to) },
      filters: { ...filters, kinds: filters.kinds ? [...filters.kinds] : null }, missing, focus, drawn };
  }

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { events: { show, clear, lines, current, fights: () => list?.fights ?? null } });
})();
