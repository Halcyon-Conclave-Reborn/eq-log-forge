// EQ Log Forge page: the report's Damage Done, Healing and Damage Taken tabs, Warcraft Logs-style tables over the fight
// pick (segments.js): one row per player and pet with the amount (and its bar), share and per second over the picked
// time. Click a row to open that actor's breakdown (breakdown.js) under it. Damage Taken also groups the raid's damage
// taken by the mob that dealt it and by ability, "what hurt the raid". The figures are the Summary's own (segments.js),
// and the abilities and overheal the breakdown's; nothing new is asked of the engine.
// Healing has each healer's Overheal and Overheal %, from the log's bracketed number ("for 0 (4359) hit points"); heals
// without one have an unknown overheal and aren't counted. They come from the breakdowns, a moment after the table: a
// raid page built before overheal was kept shows "—" and says so.
// The tables by player have a Class column (inferred from the spells cast, or from a raid dump) that sorts by class, and a
// row of classes to show just one, kept in the address too (classes.js).
// The open row is in the address (tabs.js): { tab: 'damageDone', actor }, { tab: 'damageTaken', by: 'source', source }
// or { tab: 'damageTaken', by: 'ability', ability }.
// Pets are counted in their owners' rows (pets.js): an owner's open row lists its pets' rows under it, and a pet's
// (actor=<pet>) opens its owner's row at the pet's breakdown; by source and by ability, the players a mob hit count their
// pets' damage taken. "Show pets separately" gives each pet its own row again. Every pet's row, folded in or apart,
// keeps its owner: the row's owner and the table row's data-owner.
(function () {
  'use strict';

  const METERS = [
    { key: 'damageDone', metric: 'dealt', title: 'Damage Done', rate: 'DPS', tab: 'dealt', color: 'dealt',
      hint: 'Damage each player and pet dealt over the pick. Click a name for their abilities and targets.' },
    { key: 'healing', metric: 'healing', title: 'Healing', rate: 'HPS', tab: 'healing', color: 'healing',
      hint: 'Healing each player and pet did over the pick. Click a name for their spells.' },
    { key: 'damageTaken', metric: 'taken', title: 'Damage Taken', rate: 'DTPS', tab: 'taken', color: 'taken',
      hint: 'Damage the raid took over the pick: by player, by the mob that dealt it, or by ability. Click a row for more.' }
  ];
  const MODES = [
    { key: 'player', label: 'By player', param: 'actor' },
    { key: 'source', label: 'By source', param: 'source' },
    { key: 'ability', label: 'By ability', param: 'ability' }
  ];
  const KINDS = ['Melee', 'Spell', 'DoT', 'Damage shield', 'Other'];   // breakdown.js, Breakdowns.Melee ... Other
  const ROWS = 50;

  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const compact = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M`
    : n >= 1e4 ? `${(n / 1e3).toFixed(1)}K` : count(n);
  const share = (part, whole) => whole > 0 ? `${(part / whole * 100).toFixed(1)}%` : '—';
  const duration = (s) => s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${pad(s % 60)}s`
    : `${Math.floor(s / 3600)}h ${pad(Math.floor(s / 60) % 60)}m`;
  const shown = (name) => name || '(no name)';
  const lower = (name) => (name ?? '').toLowerCase();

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

  function bar(part) {
    const node = el('span', { class: 'meter-bar', 'aria-hidden': 'true' }, el('i'));
    node.style.setProperty('--w', `${Math.max(0, Math.min(1, part || 0)) * 100}%`);
    return node;
  }

  const segments = () => window.ForgeViews?.segments;
  const breakdowns = () => window.ForgeViews?.breakdown;
  const pets = () => window.ForgeViews?.pets;
  // Pets counted in their owners' rows: when the raid names them (pets.js) and they aren't shown apart.
  const folded = () => !!pets()?.known() && !pets().separate();
  const open = (detail) => document.dispatchEvent(new CustomEvent('forge:open', { detail }));
  // The rows ({ name, amount }) with each pet's in its owner's (pets.js fold()).
  const fold = (rows) => pets()?.fold(rows) ?? rows.map((r) => ({ ...r, own: r.amount, pets: [], owner: null }));
  // Who a player or pet's amounts are counted under: a folded pet's owner, else themselves.
  const under = (name) => pets()?.owner(name) ?? name;
  function counted(targets, via, name, amount) {
    const who = under(name);
    targets.set(who, (targets.get(who) ?? 0) + amount);
    if (who === name) return;
    if (!via.has(who)) via.set(who, new Set());
    via.get(who).add(name);
  }

  // Each meter's state: its root, the open row, the mode (Damage Taken), mobs shown, all rows shown.
  const state = Object.fromEntries(METERS.map((m) => [m.key, { root: null, open: null, mode: 'player', mobs: false, more: false, ticket: 0 }]));
  let active = false;

  function show() {
    active = true;
    for (const m of METERS) {
      const s = state[m.key];
      s.root = document.getElementById(`${m.key}-view`);
      if (s.root) s.root.classList.add('meter', m.color);
    }
    draw();
  }

  function clear() {
    active = false;
    for (const m of METERS) {
      const s = state[m.key];
      Object.assign(s, { open: null, mode: 'player', mobs: false, more: false, ticket: s.ticket + 1 });
      if (!s.root) continue;
      s.root.hidden = true;
      s.root.replaceChildren();
    }
  }

  // Redrawn when the pick changes, or a row or mode is opened.
  function draw(only) {
    if (!active) return;
    const now = segments()?.current?.();
    for (const m of METERS) {
      if (only && only !== m.key) continue;
      const s = state[m.key];
      if (!s.root) continue;
      if (!now) {
        s.root.hidden = true;
        continue;
      }
      s.root.hidden = false;
      drawMeter(m, s, now);
    }
  }

  document.addEventListener('forge:select-segments', () => draw());
  document.addEventListener('forge:segments-ready', () => draw());
  document.addEventListener('forge:pets', () => draw());

  // The open row and mode, from the tab shell (a click here, a link or Back/Forward).
  document.addEventListener('forge:open', (event) => {
    const detail = event.detail ?? {};
    const m = METERS.find((x) => x.key === detail.tab);
    if (!m) return;
    const s = state[m.key];
    const mode = m.key === 'damageTaken' ? MODES.find((x) => x.key === detail.by) ?? MODES[0] : MODES[0];
    const target = detail[mode.param];
    s.mode = mode.key;
    s.open = typeof target === 'string' || typeof target === 'number' ? String(target) : null;
    draw(m.key);
    if (s.open && s.root) requestAnimationFrame(() => s.root.querySelector('tr.meter-row.open')?.scrollIntoView({ block: 'nearest' }));
  });

  function drawMeter(m, s, now) {
    const mobs = segments().mobs();
    const isMob = (name) => mobs.has(lower(name)) || !name;
    const seconds = now.seconds || 1;
    const mode = m.key === 'damageTaken' ? s.mode : 'player';
    const head = el('div', { class: 'meter-head' },
      el('h2', {}, m.title),
      el('span', { class: 'meter-total' }),
      mode === 'player' ? el('label', { class: 'seg-check meter-mobs' }, (() => {
        const box = el('input', { type: 'checkbox' });
        box.checked = s.mobs;
        box.addEventListener('change', () => { s.mobs = box.checked; s.more = false; draw(m.key); s.root.querySelector('.meter-mobs input')?.focus(); });
        return box;
      })(), 'Show mobs too') : null,
      pets()?.checkbox('separate') ?? null);
    const modes = m.key === 'damageTaken' ? el('div', { class: 'metric-tabs meter-modes', role: 'group', 'aria-label': 'Group by' },
      MODES.map((x) => el('button', { type: 'button', class: x.key === mode ? 'on' : null, 'aria-pressed': x.key === mode ? 'true' : 'false',
        'data-mode': x.key, onclick: () => open(x.key === 'player' ? { tab: m.key } : { tab: m.key, by: x.key }) }, x.label))) : null;
    const body = el('div', { class: 'meter-body' });
    s.root.replaceChildren(...[head, el('p', { class: 'hint' }, m.hint), modes, body].filter(Boolean));
    if (now.fights.length === 0) {
      body.append(el('p', { class: 'seg-empty' }, 'Nothing picked. Pick some fights at the top.'));
      head.querySelector('.meter-total').textContent = '';
      return;
    }
    const ticket = ++s.ticket;
    if (mode === 'ability') {
      body.append(el('p', { class: 'bd-loading' }, 'Adding up the abilities…'));
      byAbility(m, s, now, isMob).then((out) => {
        if (ticket !== s.ticket) return;
        body.replaceChildren(...out.nodes.filter(Boolean));
        head.querySelector('.meter-total').textContent = out.total;
      }, (error) => {
        if (ticket !== s.ticket) return;
        body.replaceChildren(el('p', { class: 'notice error' }, `The abilities couldn't be loaded: ${error.message || error}`));
      });
      return;
    }
    const out = mode === 'source' ? bySource(m, s, seconds, isMob) : byActor(m, s, now, seconds, isMob);
    body.replaceChildren(...out.nodes.filter(Boolean));
    head.querySelector('.meter-total').textContent = out.total;
  }

  const totalLine = (total, seconds, rate) => `${count(total)} · ${count(total / seconds)} ${rate} · ${duration(Math.round(seconds))} picked`;

  // One row per player and pet (mobs too when asked), opening onto their breakdown; a folded pet's row is under its
  // owner's.
  function byActor(m, s, now, seconds, isMob) {
    const row = (r) => ({ key: r.name, label: shown(r.name), amount: r.amount, own: r.own, owner: r.owner });
    const rows = fold(now[m.metric].filter((a) => a.union > 0 && (s.mobs || !isMob(a.actor))).map((a) => ({ name: a.actor, amount: a.union })))
      .sort((a, b) => b.amount - a.amount || shown(a.name).localeCompare(shown(b.name)))
      .map((r) => ({ ...row(r), pets: r.pets.map(row) }));
    const total = rows.reduce((n, r) => n + r.amount, 0);
    const classes = window.ForgeClasses?.meter(m.key, rows, () => draw(m.key));
    const late = [];
    const nodes = table(m, s, classes?.rows ?? rows, classes?.total ?? total, seconds, [...(classes?.columns ?? []), ...lateColumns(m, late)], (row) => {
      const box = el('div', { class: 'meter-breakdown' });
      const options = segments().breakdown();
      if (options) breakdowns()?.show(box, { ...options, actor: row.key, tab: m.tab });
      return box;
    }, 'actor');
    if (late.length) fill(s, late, s.ticket);
    return { nodes: [classes?.chips, ...nodes], total: totalLine(classes?.total ?? total, seconds, m.rate) };
  }

  const OVERHEAL = 'What their heals could have healed beyond what they did: the log\'s bracketed number less the amount, as ' +
    'in "for 0 (4359) hit points". Heals without the number have an unknown overheal and aren\'t counted.';

  // Healing's Overheal and Overheal %: placeholders that fill() fills in once the breakdowns are in, so the table isn't
  // held up for them.
  function lateColumns(m, late) {
    const column = (key, label, title) => ({ label, title, key, cell: (row) => {
      const node = el('span', { class: 'meter-late', 'data-late': key }, '…');
      late.push({ row, key, node });
      return node;
    } });
    if (m.key !== 'healing') return [];
    return [column('overheal', 'Overheal', OVERHEAL),
      column('overhealShare', 'Overheal %', 'Overheal\'s share of what their heals could have healed: overheal ÷ (amount + overheal)')];
  }

  async function fill(s, late, ticket) {
    const options = segments().breakdown();
    let sums = null, failed = null;
    try {
      // Always after the table is in place, even when nothing has to load.
      sums = await (options && breakdowns() ? breakdowns().totals(options) : null);
    } catch (error) {
      failed = error;
    }
    if (ticket !== s.ticket) return;
    const why = failed ? `The breakdowns couldn't be loaded: ${failed.message || failed}`
      : !sums ? 'This raid page was built before player breakdowns.'
        : !sums.kept ? 'This raid page was built before overhealing was kept.' : null;
    for (const { row, key, node } of late) {
      node.classList.remove('meter-late');
      if (why) {
        node.replaceChildren('—');
        node.title = why;
        continue;
      }
      // An owner's row counts all their pets' heals too, as their breakdown does (a pet healing only for 0 has no row).
      const theirs = folded() && !row.owner ? pets().petsOf(row.key) : [];
      const heals = [row.key, ...theirs].flatMap((name) => [...sums.actors.get(lower(name))?.healing.values() ?? []]);
      const o = breakdowns().overheals(heals);
      node.dataset.overheal = o.overheal;
      node.dataset.known = o.known;
      if (!o.known) {
        node.replaceChildren('—');
        node.title = 'None of their heals had a bracketed number in the log, so their overheal is unknown.';
        continue;
      }
      node.replaceChildren(key === 'overheal' ? count(o.overheal) : share(o.overheal, row.amount + o.overheal));
      if (o.known < o.hits) node.classList.add('partial');
      node.title = o.known === o.hits ? `Known for all ${count(o.hits)} heals.`
        : `${count(o.hits - o.known)} of ${count(o.hits)} heals had no bracketed number in the log: their overheal is unknown ` +
          'and not counted, so it may be higher.';
    }
    if (why && !failed) {
      s.root.querySelector('.meter-body')?.prepend(el('p', { class: 'notice meter-old' },
        `${why} Overheal appears once the raid is merged again, for example when someone adds a log.`));
    }
  }

  // The raid's damage taken by who dealt it, opening onto the players and pets it hit (a folded pet's in its owner's).
  function bySource(m, s, seconds, isMob) {
    const sources = new Map();
    for (const p of segments().pairs()) {
      if (isMob(p.target) || p.amount <= 0) continue;
      let a = sources.get(lower(p.source));
      if (!a) sources.set(lower(p.source), a = { key: p.source, label: shown(p.source), amount: 0, targets: new Map(), via: new Map(), mob: isMob(p.source) });
      a.amount += p.amount;
      counted(a.targets, a.via, p.target, p.amount);
    }
    const rows = [...sources.values()].sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label));
    const total = rows.reduce((n, r) => n + r.amount, 0);
    const nodes = table(m, s, rows, total, seconds, [
      { label: 'Hit', title: 'Players and pets it hit', cell: (r) => count(r.targets.size) }
    ], (row) => split(`Who ${row.label} hit`, row.targets, row.amount, seconds, m.rate, row.via), 'source');
    return { nodes, total: totalLine(total, seconds, m.rate) };
  }

  // The raid's damage taken by ability, whoever used it, opening onto who it hit. From the breakdowns.
  async function byAbility(m, s, now, isMob) {
    const options = segments().breakdown();
    const sums = options && await breakdowns()?.totals(options);
    if (!sums) {
      return { total: '', nodes: [el('p', { class: 'notice' }, 'This raid page was built before player breakdowns. Damage ' +
        'taken by ability appears here once the raid is merged again, for example when someone adds a log.')] };
    }
    const seconds = options.seconds > 0 ? options.seconds : sums.seconds || 1;
    const abilities = new Map();
    for (const a of sums.actors.values()) {
      if (isMob(a.name)) continue;
      for (const source of a.taken.values()) {
        for (const [key, ab] of source.abilities) {
          let x = abilities.get(key);
          if (!x) {
            abilities.set(key, x = { key: `${ab.kind}|${ab.name ?? ''}`, label: shown(ab.name), kind: ab.kind, amount: 0, hits: 0, max: 0,
              targets: new Map(), via: new Map(), sources: new Set() });
          }
          x.amount += ab.amount;
          x.hits += ab.hits;
          x.max = Math.max(x.max, ab.max);
          counted(x.targets, x.via, a.name, ab.amount);
          x.sources.add(lower(source.name));
        }
      }
    }
    const rows = [...abilities.values()].filter((r) => r.amount > 0).sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label));
    const total = rows.reduce((n, r) => n + r.amount, 0);
    const nodes = table(m, s, rows, total, seconds, [
      { label: 'Hits', cell: (r) => count(r.hits) },
      { label: 'Max', cell: (r) => count(r.max) },
      { label: 'Hit', title: 'Players and pets it hit', cell: (r) => count(r.targets.size) }
    ], (row) => split(`Who ${row.label} hit`, row.targets, row.amount, seconds, m.rate, row.via), 'ability',
    (r) => [el('span', { class: `bd-kind k${r.kind}` }, KINDS[r.kind] ?? ''),
      r.sources.size > 1 ? el('span', { class: 'bd-from' }, `${r.sources.size} sources`) : null]);
    return { nodes, total: totalLine(total, seconds, m.rate) };
  }

  // A small table of who a source or ability hit; via: the pets counted in each (pets.js).
  function split(caption, targets, whole, seconds, rate, via) {
    const rows = [...targets].sort((a, b) => b[1] - a[1]);
    const top = rows[0]?.[1] || 1;
    return el('div', { class: 'meter-split' },
      el('table', { class: 'meter-table meter-sub' },
        el('caption', {}, caption),
        el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Name'), el('th', { scope: 'col', class: 'num' }, 'Amount'),
          el('th', { scope: 'col', class: 'num' }, '%'), el('th', { scope: 'col', class: 'num' }, rate))),
        el('tbody', {}, rows.map(([name, amount]) => el('tr', { 'data-name': name, 'data-owner': pets()?.ownerOf(name) ?? null },
          el('td', { class: 'who' }, shown(name), via?.has(name) ? withPets([...via.get(name)]) : null),
          el('td', { class: 'num amount' }, el('div', { class: 'meter-amount' }, bar(amount / top), el('span', {}, count(amount)))),
          el('td', { class: 'num muted' }, share(amount, whole)),
          el('td', { class: 'num' }, count(amount / seconds)))))));
  }

  // The pets counted in an owner's row.
  const withPets = (names) => el('span', { class: 'meter-with', title: `Counting ${names.map(shown).join(', ')}` },
    names.length === 1 ? `+ ${shown(names[0])}` : `+ ${names.length} pets`);

  // The meter's table: rank, name, amount with its bar, share, per second and any extra columns; the open row has
  // what detail() makes under it. An owner's open row (pets.js) lists its pets' rows under it, each opening the pet's
  // breakdown in place of the owner's.
  function table(m, s, rows, total, seconds, extra, detail, param, tags) {
    if (rows.length === 0) return [el('p', { class: 'seg-empty' }, 'None in the pick.')];
    const top = rows[0].amount || 1;
    const named = (key) => s.open !== null && lower(key) === lower(s.open);
    const at = s.open === null ? -1 : rows.findIndex((r) => named(r.key) || r.pets?.some((p) => named(p.key)));
    const limit = s.more || at >= ROWS ? Infinity : ROWS;
    const columns = 5 + extra.length;
    const cells = (row, rank, who) => [
      el('td', { class: 'num rank' }, rank),
      who,
      el('td', { class: 'num amount' }, el('div', { class: 'meter-amount' },
        bar(row.amount / top), el('span', { title: count(row.amount) }, count(row.amount)))),
      el('td', { class: 'num muted' }, share(row.amount, total)),
      extra.map((c) => el('td', { class: c.key ? `num ${c.key}` : 'num', title: c.title ?? null }, c.cell(row))),
      el('td', { class: 'num rate' }, count(row.amount / seconds))];
    const body = [];
    rows.slice(0, limit).forEach((row, i) => {
      const opened = i === at;
      const pet = opened ? row.pets?.find((p) => named(p.key)) ?? null : null;
      // The open row closes; one open at a pet's breakdown goes to its own.
      const toggle = () => open(opened && !pet ? base(m, s) : { ...base(m, s), [param]: row.key });
      const kept = row.pets?.length ? row.pets.map((p) => p.label) : [];
      // A pet's owner, unless its name says so already ("Fennix`s pet").
      const of = row.owner && !lower(row.label).startsWith(lower(row.owner)) ? `${row.owner}'s pet` : null;
      body.push(el('tr', { class: `meter-row${opened ? ' open' : ''}`, 'data-name': row.label, 'data-amount': row.amount,
        'data-owner': row.owner ?? null, 'data-pets': kept.length || null, onclick: toggle },
      cells(row, String(i + 1), el('td', { class: 'who', title: kept.length ? `${row.label}, with ${kept.join(', ')}`
        : row.owner ? `${row.label}, ${row.owner}'s pet` : row.label },
        el('button', { type: 'button', class: 'meter-name', 'aria-expanded': opened ? 'true' : 'false',
          onclick: (e) => { e.stopPropagation(); toggle(); } }, row.label),
        kept.length ? withPets(kept) : null,
        of ? el('span', { class: 'meter-pet-of' }, of) : null,
        tags ? tags(row) : null))));
      if (!opened) return;
      for (const p of row.pets ?? []) {
        const mine = p === pet;
        const choose = () => open({ ...base(m, s), [param]: mine ? row.key : p.key });
        body.push(el('tr', { class: `meter-pet${mine ? ' open' : ''}`, 'data-name': p.label, 'data-amount': p.amount,
          'data-owner': p.owner ?? row.key, onclick: choose },
        cells(p, '', el('td', { class: 'who', title: `${p.label}, ${row.label}'s pet` },
          el('button', { type: 'button', class: 'meter-name', 'aria-expanded': mine ? 'true' : 'false',
            onclick: (e) => { e.stopPropagation(); choose(); } }, p.label),
          el('span', { class: 'meter-pet-tag' }, 'pet')))));
      }
      body.push(el('tr', { class: 'meter-detail' }, el('td', { colspan: columns }, detail(pet ?? row))));
    });
    const missing = s.open !== null && at < 0
      ? el('p', { class: 'notice' }, `${shown(s.open)} isn't in this table for the pick.`) : null;
    return [
      missing,
      el('div', { class: 'scroll meter-scroll' }, el('table', { class: 'meter-table', 'data-meter': m.key },
        el('thead', {}, el('tr', {},
          el('th', { scope: 'col', class: 'num rank' }, '#'),
          el('th', { scope: 'col' }, param === 'ability' ? 'Ability' : param === 'source' ? 'Source' : 'Name'),
          el('th', { scope: 'col', class: 'num' }, 'Amount'),
          el('th', { scope: 'col', class: 'num' }, '%'),
          extra.map((c) => el('th', { scope: 'col', class: c.key ? `num ${c.key}` : 'num', title: c.title ?? null, 'data-column': c.key ?? null }, c.label)),
          el('th', { scope: 'col', class: 'num', title: 'Over the picked time' }, m.rate))),
        el('tbody', {}, body))),
      rows.length > limit ? el('button', { type: 'button', class: 'more', onclick: () => { s.more = true; draw(m.key); } },
        `Show all ${count(rows.length)}`) : null
    ];
  }

  const base = (m, s) => m.key === 'damageTaken' && s.mode !== 'player' ? { tab: m.key, by: s.mode }
    : { tab: m.key, ...window.ForgeClasses?.params(m.key) };

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { meters: { show, clear } });
})();
