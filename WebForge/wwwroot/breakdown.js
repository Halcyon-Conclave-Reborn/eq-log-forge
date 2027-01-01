// EQ Log Forge page: one player's breakdown over the fights and mobs picked in the segment picker's Summary, in the
// manner of a Warcraft Logs report (without rankings): damage done by ability (each melee verb, spell, damage over time,
// damage shield), healing by spell, damage taken by source and ability, and a recap of each death. Every fight's rows
// come from the engine once (Core/Breakdowns.cs through Bridge.Breakdown.cs, or a shared raid's breakdown-N.json); they
// are additive, so any pick is summed here: amounts, hits and crits add up and the largest hit is the largest of the
// parts. A player's rows add up to their row in the Summary, which counts their pets' in it (pets.js): the pets' rows are
// in the player's tables, labelled with the pet's name, unless "Show pets separately" is ticked, when they're listed
// apart under the player's own, labelled with their owner. EQ logs don't record hit points, so a death recap lists
// what happened and nothing more.
//
//   ForgeViews.breakdown.show(container, { fights, actor, tab, call, key, seconds, labels, death })
//   ForgeViews.breakdown.open({ ...the same }) shows it in a dialog.
// fights: fight numbers (whole fights) or { number, mobs: [mob indexes in the fight] }; tab: 'dealt', 'healing', 'taken'
// or 'deaths'; call: the engine (the last one given is kept); key: an object that changes with the merge (the segment
// data), so a new merge isn't answered from the old one's rows; seconds: the picked time for per-second rates (the whole
// fights' otherwise); labels: { number: what the fight was }; death: { fight, index } opens that death's recap.
// Healing shows each spell's overheal: what the heals could have healed beyond what they did, from the log's bracketed
// number ("for 0 (4359) hit points"). A heal whose line has none has an unknown overheal and isn't counted in it.
(function () {
  'use strict';

  // Damage kinds (Breakdowns.Melee ... Other) and healing kinds, and where a row's figures start.
  const KINDS = ['Melee', 'Spell', 'DoT', 'Damage shield', 'Other'];
  const HEALS = ['Heal', 'Heal over time'];
  const TABS = [
    { key: 'dealt', name: 'Damage Done', rate: 'DPS' },
    { key: 'healing', name: 'Healing', rate: 'HPS' },
    { key: 'taken', name: 'Damage Taken', rate: 'DTPS' },
    { key: 'deaths', name: 'Deaths' }
  ];
  const ROWS = 60;
  const RECAP = 10;   // Breakdowns.RecapSeconds

  // ---------- Formatting (times are 'yyyy-MM-dd HH:mm:ss' on the reference clock) ----------

  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
  const compact = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M`
    : n >= 1e4 ? `${(n / 1e3).toFixed(1)}K` : count(n);
  const percent = (part, whole) => whole > 0 ? `${(part / whole * 100).toFixed(1)}%` : '—';
  const duration = (s) => s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${pad(s % 60)}s`
    : `${Math.floor(s / 3600)}h ${pad(Math.floor(s / 60) % 60)}m`;
  const parse = (stamp) => {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(stamp);
    return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  };
  const clock = (ms) => {
    const d = new Date(ms);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  };
  const shown = (name) => name || '(no name)';
  const lower = (name) => name.toLowerCase();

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

  // A bar's length, as a share of its track (CSSOM, which the page's Content-Security-Policy allows).
  function bar(part) {
    const node = el('span', { class: 'bd-bar', 'aria-hidden': 'true' }, el('i'));
    node.style.setProperty('--w', `${Math.max(0, Math.min(1, part || 0)) * 100}%`);
    return node;
  }

  // ---------- The rows ----------

  let lastCall = null;
  const loaded = new WeakMap();    // key -> Map(fight number -> Promise of its rows)

  function rows(call, key, number) {
    if (!loaded.has(key)) loaded.set(key, new Map());
    const fights = loaded.get(key);
    if (!fights.has(number)) {
      fights.set(number, Promise.resolve(call('breakdown', { number })).catch((error) => {
        fights.delete(number);
        throw error;
      }));
    }
    return fights.get(number);
  }

  // The pick as [{ number, mobs: Set or null for all }].
  const picks = (fights) => (fights ?? []).map((f) => typeof f === 'number' ? { number: f, mobs: null }
    : { number: f.number, mobs: Array.isArray(f.mobs) ? new Set(f.mobs) : null });

  const blank = () => ({ amount: 0, hits: 0, crits: 0, max: 0 });
  const add = (a, amount, hits, crits, max) => {
    a.amount += amount;
    a.hits += hits;
    a.crits += crits;
    if (max > a.max) a.max = max;
  };
  const entry = (map, key, make) => {
    let a = map.get(key);
    if (!a) map.set(key, a = make());
    return a;
  };

  // Everyone's sums over the pick, from the fights' rows: by lower-case name, each actor's damage done by ability and by
  // target, damage taken by source and ability, healing by spell (with its overheal); the pets' owners; the deaths that go
  // with the pick. Kept is false for a raid page built before overheal was kept: its healing rows lack it.
  function sum(fights, pick) {
    const actors = new Map();
    const owners = new Map();
    const deaths = [];
    const actor = (name) => entry(actors, lower(name), () => ({
      name, dealt: new Map(), targets: new Map(), taken: new Map(), healing: new Map()
    }));
    let seconds = 0;
    let kept = true;
    fights.forEach((fight, f) => {
      if (!fight) return;
      const mobs = pick[f].mobs;
      const names = fight.names;
      seconds += fight.seconds;
      for (const [pet, owner] of fight.pets) owners.set(lower(names[pet]), names[owner]);
      for (const [mob, by, to, kind, ability, amount, hits, crits, max] of fight.damage) {
        if (mobs && !mobs.has(mob)) continue;
        const name = names[ability];
        const key = `${kind}|${lower(name)}`;
        const source = actor(names[by]);
        add(entry(source.dealt, key, () => ({ kind, name, ...blank() })), amount, hits, crits, max);
        add(entry(source.targets, lower(names[to]), () => ({ name: names[to], ...blank() })), amount, hits, crits, max);
        const from = entry(actor(names[to]).taken, lower(names[by]), () => ({ name: names[by], abilities: new Map(), ...blank() }));
        add(from, amount, hits, crits, max);
        add(entry(from.abilities, key, () => ({ kind, name, ...blank() })), amount, hits, crits, max);
      }
      for (const row of fight.healing) {
        const [healer, kind, spell, amount, hits, crits, max, overheal = 0, known = 0] = row;
        if (row.length < 9) kept = false;
        const name = spell < 0 ? null : names[spell];
        const a = entry(actor(names[healer]).healing, `${kind}|${name === null ? '' : lower(name)}`,
          () => ({ kind, name, ...blank(), overheal: 0, known: 0 }));
        add(a, amount, hits, crits, max);
        a.overheal += overheal;
        a.known += known;
      }
      fight.deaths.forEach((d, index) => {
        if (d.mob >= 0 && mobs && !mobs.has(d.mob)) return;
        deaths.push({ fight, index, at: parse(fight.start) + d.at * 1000, who: names[d.who],
          killer: d.killer >= 0 ? names[d.killer] : null, blow: d.blow, events: d.events });
      });
    });
    return { actors, owners, deaths, seconds, kept };
  }

  const total = (map) => { const a = blank(); for (const x of map.values()) add(a, x.amount, x.hits, x.crits, x.max); return a; };
  // Heals' overheal: { overheal, known (the heals with a bracketed number), hits }.
  const overheals = (list) => {
    const o = { overheal: 0, known: 0, hits: 0 };
    for (const x of list) {
      o.overheal += x.overheal ?? 0;
      o.known += x.known ?? 0;
      o.hits += x.hits;
    }
    return o;
  };

  async function gather(options) {
    const call = options.call ?? lastCall;
    if (!call) throw new Error('Nothing merged yet.');
    lastCall = call;
    const pick = picks(options.fights);
    const fights = await Promise.all(pick.map((p) => rows(call, options.key ?? call, p.number)));
    if (fights.some((f) => f === null)) return null;
    return { pick, fights, sums: sum(fights, pick) };
  }

  // Each actor's totals as the breakdown adds them up from its ability rows (for the end-to-end checks): damage done,
  // damage taken and healing (with its overheal and the heals that gave one), by lower-case name, and the deaths of the pick.
  async function sums(options) {
    const got = await gather(options);
    if (!got) return null;
    const out = {};
    for (const [key, a] of got.sums.actors) {
      const o = overheals(a.healing.values());
      out[key] = { name: a.name, dealt: total(a.dealt).amount, taken: [...a.taken.values()].reduce((n, s) => n + total(s.abilities).amount, 0),
        healing: total(a.healing).amount, overheal: o.overheal, known: o.known, heals: o.hits };
    }
    return { actors: out, owners: Object.fromEntries(got.sums.owners), kept: got.sums.kept,
      deaths: got.sums.deaths.map((d) => ({ fight: d.fight.number, index: d.index, who: d.who })), seconds: got.sums.seconds };
  }

  // ---------- The view ----------

  // Each container's latest show: an older answer for the same container is dropped (the dialog and the report's inline
  // breakdowns each have their own).
  const tokens = new WeakMap();
  const bump = (container) => {
    const mine = (tokens.get(container) ?? 0) + 1;
    tokens.set(container, mine);
    return mine;
  };

  async function show(container, options = {}) {
    const mine = bump(container);
    const stale = () => tokens.get(container) !== mine;
    const state = { ...options, tab: options.tab === 'damage' ? 'dealt' : options.tab ?? 'dealt', modes: {}, open: new Set(), more: {} };
    if (options.death) state.open.add(`${options.death.fight}/${options.death.index}`);
    container.classList.add('bd');
    container.replaceChildren(el('p', { class: 'bd-loading' }, 'Adding up the abilities…'));
    let got;
    try {
      got = await gather(options);
    } catch (error) {
      if (stale()) return;
      container.replaceChildren(el('p', { class: 'notice error' }, `The breakdown couldn't be loaded: ${error.message || error}`));
      return;
    }
    if (stale()) return;
    if (!got) {
      container.replaceChildren(el('p', { class: 'notice' }, 'This raid page was built before player breakdowns. They ' +
        'appear here once the raid is merged again, for example when someone adds a log.'));
      return;
    }
    state.got = got;
    state.seconds = options.seconds > 0 ? options.seconds : got.sums.seconds;
    draw(container, state);
    if (options.death) container.querySelector('.bd-death.open')?.scrollIntoView({ block: 'nearest' });
  }

  function draw(container, state) {
    const { sums: s } = state.got;
    const who = state.actor ?? '';
    const me = s.actors.get(lower(who));
    // The pets (pets.js): folded into their owner, their rows are in the owner's tables and figures, labelled with the
    // pet's name; shown apart (or on a raid page built before pets were matched to owners), listed under the owner's own.
    const P = window.ForgeViews.pets;
    const known = P?.known() ?? false;
    const folded = known && !P.separate();
    const owner = known ? P.ownerOf(who) : s.owners.get(lower(who));
    const pets = (known ? P.petsOf(who).map(lower) : [...s.owners].filter(([, o]) => lower(o) === lower(who)).map(([pet]) => pet))
      .map((pet) => s.actors.get(pet)).filter(Boolean);
    const all = [me, ...folded ? pets : []].filter(Boolean);
    const deaths = s.deaths.filter((d) => lower(d.who) === lower(who));
    const figures = {
      dealt: all.reduce((n, a) => n + total(a.dealt).amount, 0),
      healing: all.reduce((n, a) => n + total(a.healing).amount, 0),
      taken: all.reduce((n, a) => n + [...a.taken.values()].reduce((m, x) => m + x.amount, 0), 0),
      deaths: deaths.length
    };
    const fights = state.got.pick.length;
    const partly = state.got.pick.some((p) => p.mobs);
    const tabs = el('div', { class: 'bd-tabs', role: 'tablist', 'aria-label': 'Breakdown' }, TABS.map((t) =>
      el('button', { type: 'button', role: 'tab', class: `bd-tab ${t.key}${t.key === state.tab ? ' on' : ''}`, 'data-tab': t.key,
        'data-total': figures[t.key], 'aria-selected': t.key === state.tab ? 'true' : 'false',
        onclick: () => { state.tab = t.key; draw(container, state); container.querySelector(`.bd-tab[data-tab="${t.key}"]`)?.focus(); } },
      el('span', { class: 'k' }, t.name),
      el('span', { class: 'v', title: t.rate ? count(figures[t.key]) : null },
        t.rate ? compact(figures[t.key]) : count(figures[t.key])),
      el('span', { class: 's' }, t.rate ? `${count(figures[t.key] / state.seconds)} ${t.rate}`
        : figures.deaths ? 'With what hit them last' : 'None in the pick'))));
    const body = state.tab === 'deaths' ? deathList(state, deaths, who)
      : state.tab === 'healing' ? abilities(state, me, pets, 'healing', figures.healing, folded)
      : state.tab === 'taken' ? taken(state, me, folded ? pets : [], figures.taken)
        : abilities(state, me, pets, 'dealt', figures.dealt, folded);
    const withPets = folded ? pets.filter((p) => p.dealt.size || p.healing.size || p.taken.size).map((p) => shown(p.name)) : [];
    state.container = container;
    container.dataset.actor = who;
    container.dataset.tab = state.tab;
    container.replaceChildren(
      el('header', { class: 'bd-head' },
        el('div', { class: 'bd-who' },
          el('h3', {}, shown(who)),
          owner ? el('span', { class: 'bd-pet-of', title: folded ? `Counted in ${owner}'s row in the Summary and the tables`
            : 'Pets have their own rows in the Summary' }, `Pet of ${owner}`) : null,
          withPets.length ? el('span', { class: 'bd-pet-of bd-with', title: 'Their pets\' amounts are counted in theirs, each ' +
            'row labelled with the pet\'s name. "Show pets separately" lists the pets apart.' }, `With ${withPets.join(', ')}`) : null),
        el('p', { class: 'bd-scope' }, `${plural(fights, 'fight')}${partly ? ', only the picked mobs' : ''} · ` +
          `${duration(state.seconds)} picked`)),
      tabs,
      el('div', { class: 'bd-body', role: 'tabpanel' }, body));
  }

  // Sortable columns, as in the Summary's Compare logs.
  function table(state, id, columns, list, options = {}) {
    const sort = state.modes[`sort/${id}`] ?? { key: 'amount', dir: -1 };
    const column = columns.find((c) => c.key === sort.key) ?? columns.find((c) => c.key === 'amount');
    const ordered = [...list].sort((a, b) => {
      const x = column.value(a), y = column.value(b);
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sort.dir || b.amount - a.amount;
    });
    const top = Math.max(1, ...list.map((r) => r.amount));
    const limit = state.more[id] ? Infinity : ROWS;
    const head = el('tr', {}, columns.map((c) => {
      const active = c.key === column.key;
      return el('th', { scope: 'col', class: c.num ? 'num' : null, 'aria-sort': active ? (sort.dir > 0 ? 'ascending' : 'descending') : null },
        el('button', { type: 'button', class: 'sort', title: c.title ?? `Sort by ${c.label}`, onclick: () => {
          state.modes[`sort/${id}`] = active ? { key: c.key, dir: -sort.dir } : { key: c.key, dir: c.num ? -1 : 1 };
          options.redraw();
          state.container.querySelector(`.bd-table[data-id="${id}"] th button[data-key="${c.key}"]`)?.focus();
        }, 'data-key': c.key },
        c.label, el('span', { class: 'arrow', 'aria-hidden': 'true' }, active ? (sort.dir > 0 ? '▲' : '▼') : '')));
    }));
    const body = [];
    for (const row of ordered.slice(0, limit)) {
      body.push(el('tr', { class: row.className ?? null, 'data-amount': row.amount, 'data-name': row.label, 'data-pet': row.pet ?? null },
        columns.map((c) => el('td', { class: [c.num ? 'num' : '', c.className ?? ''].join(' ').trim() || null },
          c.key === 'amount' ? [bar(row.amount / top), el('span', {}, count(row.amount))] : c.cell ? c.cell(row) : c.value(row)))));
      if (options.under) body.push(...options.under(row, columns.length));
    }
    return [
      el('div', { class: 'scroll bd-scroll' }, el('table', { class: 'bd-table', 'data-id': id }, el('thead', {}, head), el('tbody', {}, body))),
      ordered.length > limit ? el('button', { type: 'button', class: 'more', onclick: () => { state.more[id] = true; options.redraw(); } },
        `Show all ${count(ordered.length)}`) : null
    ];
  }

  // The usual columns after the name: amount (with its bar), share, hits, crits, largest, average and per second.
  function figures(state, whole, rate, hits = 'Hits') {
    return [
      { key: 'amount', label: 'Amount', num: true, className: 'amount', value: (r) => r.amount },
      { key: 'share', label: '%', num: true, className: 'muted', value: (r) => r.amount, cell: (r) => percent(r.amount, whole) },
      { key: 'hits', label: hits, num: true, value: (r) => r.hits, cell: (r) => count(r.hits) },
      { key: 'crit', label: 'Crit %', num: true, title: 'Critical hits (and crippling blows, deadly strikes, finishing blows)',
        value: (r) => r.hits ? r.crits / r.hits : 0, cell: (r) => percent(r.crits, r.hits) },
      { key: 'max', label: 'Max', num: true, value: (r) => r.max, cell: (r) => count(r.max) },
      { key: 'average', label: 'Average', num: true, value: (r) => r.hits ? r.amount / r.hits : 0,
        cell: (r) => r.hits ? count(r.amount / r.hits) : '—' },
      { key: 'rate', label: rate, num: true, title: 'Over the picked time', value: (r) => r.amount / state.seconds,
        cell: (r) => count(r.amount / state.seconds) }
    ];
  }

  // Overheal and its share of what the heals could have healed, after the share in the healing tables. A heal whose line
  // has no bracketed number has an unknown overheal: it isn't counted, and the cell's tooltip says how many there were.
  function overheal() {
    const note = (r) => r.known === r.hits ? `Known for all ${plural(r.hits, 'heal')}.`
      : `${count(r.hits - r.known)} of ${plural(r.hits, 'heal')} had no bracketed number in the log: their overheal is ` +
        'unknown and not counted, so it may be higher.';
    const cell = (r, text) => r.known ? el('span', { class: `bd-oh${r.known < r.hits ? ' partial' : ''}`, title: note(r) }, text)
      : el('span', { class: 'bd-oh none', title: 'None of these heals had a bracketed number in the log, so their overheal is unknown.' }, '—');
    return [
      { key: 'overheal', label: 'Overheal', num: true, className: 'overheal',
        title: 'What the heals could have healed beyond what they did: the log\'s bracketed number less the amount, as in ' +
          '"for 0 (4359) hit points". Heals without the number have an unknown overheal and aren\'t counted.',
        value: (r) => r.known ? r.overheal : -1, cell: (r) => cell(r, count(r.overheal)) },
      { key: 'overhealShare', label: 'Overheal %', num: true, className: 'overheal-share',
        title: 'Overheal\'s share of what the heals could have healed: overheal ÷ (amount + overheal)',
        value: (r) => r.known ? r.overheal / Math.max(1, r.amount + r.overheal) : -1,
        cell: (r) => cell(r, percent(r.overheal, r.amount + r.overheal)) }
    ];
  }

  const abilityName = (a, healing) => a.name ?? (a.kind === 1 ? 'Heals over time, no spell named' : 'Heals, no spell named');
  const kindTag = (a, healing) => el('span', { class: `bd-kind k${healing ? `h${a.kind}` : a.kind}` },
    healing ? HEALS[a.kind] : KINDS[a.kind]);

  function modes(state, key, choices, redraw) {
    const now = state.modes[key] ?? choices[0].key;
    return el('div', { class: 'metric-tabs bd-modes', role: 'group' }, choices.map((c) =>
      el('button', { type: 'button', class: c.key === now ? 'on' : null, 'aria-pressed': c.key === now ? 'true' : 'false',
        'data-mode': c.key, onclick: () => { state.modes[key] = c.key; redraw(); } }, c.label)));
  }

  // Damage done (by ability or by target) or healing (by spell). Folded pets (pets.js) are in the table: each ability row
  // of theirs labelled with the pet's name, and by target their damage added to the actor's. Pets shown apart are listed
  // under the actor's own.
  function abilities(state, me, pets, metric, whole, folded) {
    const healing = metric === 'healing';
    const rate = healing ? 'HPS' : 'DPS';
    const redraw = () => draw(state.container, state);
    const mode = healing ? 'ability' : state.modes.dealt ?? 'ability';
    const out = [];
    if (!healing) out.push(modes(state, 'dealt', [{ key: 'ability', label: 'By ability' }, { key: 'target', label: 'By target' }], redraw));
    const list = (a) => [...(healing ? a.healing : mode === 'target' ? a.targets : a.dealt).values()]
      .map((x) => ({ ...x, label: mode === 'target' ? shown(x.name) : abilityName(x, healing) }));
    const name = mode === 'target'
      ? { key: 'name', label: 'Target', className: 'name', value: (r) => r.label.toLowerCase(),
        cell: (r) => r.with?.length ? [el('span', { class: 'bd-label', title: r.label }, r.label),
          el('span', { class: 'bd-pet-tag', title: `Counting ${r.with.join(', ')}'s damage to it` }, `with ${r.with.join(', ')}`)] : r.label }
      : { key: 'name', label: healing ? 'Spell' : 'Ability', className: 'name', value: (r) => r.label.toLowerCase(),
        cell: (r) => [el('span', { class: 'bd-label', title: r.label }, r.label), kindTag(r, healing),
          r.pet ? el('span', { class: 'bd-pet-tag', title: `${r.pet}'s, ${shown(state.actor)}'s pet` }, r.pet) : null] };
    const kept = state.got.sums.kept;
    const columns = (whole) => {
      const list = figures(state, whole, rate, healing ? 'Heals' : 'Hits');
      if (healing && kept) list.splice(2, 0, ...overheal());
      return [name, ...list];
    };
    if (healing && !kept) {
      out.push(el('p', { class: 'notice bd-overheal-old' }, 'This raid page was built before overhealing was kept, so it ' +
        'isn\'t shown. It appears once the raid is merged again, for example when someone adds a log.'));
    }
    let mine = me ? list(me) : [];
    if (folded && mode === 'target') {
      const merged = new Map();
      for (const a of [me, ...pets].filter(Boolean)) {
        for (const [key, x] of a.targets) {
          const m = entry(merged, key, () => ({ name: x.name, label: shown(x.name), with: [], ...blank() }));
          add(m, x.amount, x.hits, x.crits, x.max);
          if (a !== me && !m.with.includes(shown(a.name))) m.with.push(shown(a.name));
        }
      }
      mine = [...merged.values()];
    } else if (folded) {
      mine = [...mine, ...pets.flatMap((pet) => list(pet).map((r) => ({ ...r, pet: shown(pet.name), className: 'pet' })))];
    }
    out.push(mine.length ? table(state, metric, columns(whole), mine, { redraw })
      : el('p', { class: 'bd-empty' }, healing ? 'No healing in the pick.' : 'No damage done in the pick.'));
    const theirs = folded ? [] : pets.map((pet) => ({ pet, rows: list(pet) })).filter((p) => p.rows.length);
    if (theirs.length && mode === 'ability') {
      out.push(el('h4', { class: 'bd-pets-head' }, 'Pets'),
        el('p', { class: 'hint' }, window.ForgeViews.pets?.known()
          ? 'Pets are shown separately, each with its own row in the Summary, so their amounts aren\'t in the total above.'
          : 'Each pet has its own row in the Summary, so its amounts aren\'t in the total above.'));
      for (const { pet, rows: list } of theirs) {
        const sum = list.reduce((n, r) => n + r.amount, 0);
        out.push(el('div', { class: 'bd-pet', 'data-pet': pet.name },
          el('span', { class: 'bd-pet-name' }, shown(pet.name)), el('span', { class: 'bd-pet-of' }, `Pet of ${shown(state.actor)}`),
          el('span', { class: 'bd-pet-sum' }, `${count(sum)} · ${count(sum / state.seconds)} ${rate}`)),
        table(state, `${metric}/pet/${lower(pet.name)}`, columns(sum), list.map((r) => ({ ...r, className: 'pet' })), { redraw }));
      }
    }
    return out;
  }

  // Damage taken: by source, each opening onto its abilities, or by ability whoever used it. Folded pets' (pets.js) rows
  // are in the table too, each labelled "on" the pet.
  function taken(state, me, pets, whole) {
    const redraw = () => draw(state.container, state);
    const mode = state.modes.taken ?? 'source';
    const out = [modes(state, 'taken', [{ key: 'source', label: 'By source' }, { key: 'ability', label: 'By ability' }], redraw)];
    const victims = [me, ...pets].filter(Boolean);
    if (!victims.some((v) => v.taken.size)) return [...out, el('p', { class: 'bd-empty' }, 'No damage taken in the pick.')];
    const on = (v) => v === me ? null : shown(v.name);
    const tag = (pet) => pet ? el('span', { class: 'bd-pet-tag', title: `Damage ${pet}, ${shown(state.actor)}'s pet, took` }, `on ${pet}`) : null;
    const columns = (label) => [{ key: 'name', label, className: 'name', value: (r) => r.label.toLowerCase(), cell: (r) => r.cell ?? r.label },
      ...figures(state, whole, 'DTPS')];
    if (mode === 'ability') {
      const merged = new Map();
      for (const v of victims) {
        for (const source of v.taken.values()) {
          for (const [key, a] of source.abilities) {
            const m = entry(merged, `${lower(v.name)}/${key}`, () => ({ kind: a.kind, name: a.name, sources: 0, pet: on(v), ...blank() }));
            add(m, a.amount, a.hits, a.crits, a.max);
            m.sources++;
          }
        }
      }
      const list = [...merged.values()].map((a) => ({ ...a, label: a.name, className: a.pet ? 'pet' : null,
        cell: [el('span', { class: 'bd-label', title: a.name }, a.name), kindTag(a, false),
          a.sources > 1 ? el('span', { class: 'bd-from' }, `${a.sources} sources`) : null, tag(a.pet)] }));
      out.push(table(state, 'taken/ability', columns('Ability'), list, { redraw }));
      return out;
    }
    const list = victims.flatMap((v) => [...v.taken.values()].map((source) => {
      const pet = on(v);
      const key = pet ? `taken/pet/${lower(pet)}/${lower(source.name)}` : `taken/${lower(source.name)}`;
      const open = state.open.has(key);
      return { ...source, label: shown(source.name), pet, className: pet ? 'pet' : null, cell: [el('button', { type: 'button', class: 'bd-toggle',
        'aria-expanded': open ? 'true' : 'false', title: open ? 'Hide its abilities' : 'Show its abilities',
        onclick: () => { if (open) state.open.delete(key); else state.open.add(key); redraw(); } }, shown(source.name)), tag(pet)], key, open };
    }));
    out.push(table(state, 'taken', columns('Source'), list, {
      redraw,
      under: (row) => row.open ? [...row.abilities.values()].sort((a, b) => b.amount - a.amount).map((a) => {
        const r = { ...a, label: a.name };
        return el('tr', { class: 'bd-sub' }, columns('').map((c) => el('td', { class: [c.num ? 'num' : '', c.className ?? ''].join(' ').trim() || null },
          c.key === 'name' ? [el('span', { class: 'bd-label', title: a.name }, a.name), kindTag(a, false)]
            : c.key === 'amount' ? el('span', {}, count(a.amount)) : c.key === 'share' ? percent(a.amount, row.amount)
              : c.cell ? c.cell(r) : c.value(r))));
      }) : []
    }));
    return out;
  }

  // The actor's deaths in the pick, each opening onto its recap.
  function deathList(state, deaths, who) {
    const redraw = () => draw(state.container, state);
    if (deaths.length === 0) return el('p', { class: 'bd-empty' }, `${shown(who)} didn't die in the pick.`);
    const label = (n) => state.labels?.[n] ? `Fight ${n}: ${state.labels[n]}` : `Fight ${n}`;
    return [
      el('p', { class: 'hint' }, 'EQ logs don\'t record hit points, so a recap is what happened in the last ' +
        'seconds, not how much health was left. Heals are what the log saw land.'),
      el('ol', { class: 'bd-deaths' }, deaths.map((d) => {
        const key = `${d.fight.number}/${d.index}`;
        const open = state.open.has(key);
        const names = d.fight.names;
        const blow = d.blow;
        return el('li', { class: `bd-death${open ? ' open' : ''}`, 'data-death': key },
          el('button', { type: 'button', class: 'bd-death-head', 'aria-expanded': open ? 'true' : 'false',
            onclick: () => {
              const toggle = () => { if (open) state.open.delete(key); else state.open.add(key); redraw(); };
              // The Deaths tab tells it fully (deaths.js); a raid page built before that tab keeps this recap.
              const deaths = window.ForgeViews.deaths;
              if (open || !deaths) return toggle();
              deaths.has(d.fight.number, d.index).then((yes) => {
                if (!yes) return toggle();
                close();
                deaths.reveal(d.fight.number, d.index);
              }, toggle);
            } },
          el('span', { class: 'when' }, clock(d.at)),
          el('span', { class: 'what' }, d.killer ? `Killed by ${shown(d.killer)}` : 'Died'),
          el('span', { class: 'blow' }, blow ? `Killing blow: ${names[blow[2]] ? `${names[blow[2]]}'s ` : ''}` +
            `${names[blow[4]] ?? (names[blow[2]] ? 'hit' : 'a hit')} for ${count(blow[5])}${blow[6] ? ' (critical)' : ''}`
            : 'No killing blow in the log'),
          el('span', { class: 'fight' }, label(d.fight.number))),
          open ? recap(d) : null);
      }))
    ];
  }

  function recap(d) {
    const names = d.fight.names;
    if (!d.events.length) {
      return el('p', { class: 'bd-empty' }, d.blow ? 'Only the killing blow is kept: recaps list the damage and heals of ' +
        'the raid\'s players and pets.' : 'Nothing hit or healed them in the last seconds the log saw.');
    }
    let damage = 0, healed = 0;
    for (const e of d.events) if (e[1]) healed += e[5]; else damage += e[5];
    return el('div', { class: 'bd-recap' },
      el('p', { class: 'bd-recap-sum' }, `In the last ${RECAP} seconds: ${count(damage)} damage taken and ${count(healed)} healed, as the logs saw it.`),
      el('table', { class: 'bd-table bd-events' },
        el('thead', {}, el('tr', {}, el('th', { scope: 'col', class: 'num' }, 'Before'), el('th', { scope: 'col' }, 'Source'),
          el('th', { scope: 'col' }, 'Ability'), el('th', { scope: 'col', class: 'num' }, 'Amount'))),
        el('tbody', {}, d.events.map(([before, heal, source, kind, ability, amount, crit]) =>
          el('tr', { class: heal ? 'heal' : 'hit' },
            el('td', { class: 'num muted' }, before ? `−${before}s` : '0s'),
            el('td', {}, names[source] || el('span', { class: 'muted' }, 'No name in the log')),
            el('td', {}, ability >= 0 ? names[ability] : el('span', { class: 'muted' }, 'No spell named'),
              ' ', el('span', { class: `bd-kind k${heal ? `h${kind}` : kind}` }, heal ? HEALS[kind] : KINDS[kind])),
            el('td', { class: 'num amount', title: crit ? 'A critical' : null }, `${heal ? '+' : '−'}${count(amount)}${crit ? ' ✦' : ''}`))))));
  }

  // ---------- The dialog ----------

  let dialog = null;

  function open(options) {
    if (!dialog) {
      dialog = el('dialog', { class: 'bd-dialog', 'aria-label': 'Breakdown' });
      const body = el('div', { class: 'bd-dialog-body' });
      dialog.append(el('div', { class: 'bd-dialog-top' },
        el('span', { class: 'bd-dialog-title' }, 'Breakdown'),
        el('button', { type: 'button', class: 'close', onclick: () => dialog.close() }, 'Close')), body);
      dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
      dialog.addEventListener('close', () => { bump(body); });
      document.body.append(dialog);
    }
    const body = dialog.querySelector('.bd-dialog-body');
    if (!dialog.open) dialog.showModal();
    return show(body, options);
  }

  const close = () => { if (dialog?.open) dialog.close(); };

  // Everyone's sums over the pick as the breakdown keeps them (meters.js): { actors: Map(lower-case name -> { name,
  // dealt, targets, taken: Map(source -> { abilities }), healing: Map(spell -> { amount, hits, overheal, known, ... }) }),
  // owners, deaths, seconds, kept }, or null for a raid page built before breakdowns.
  const totals = async (options) => (await gather(options))?.sums ?? null;
  // Stops a container's breakdown that is still loading.
  const forget = (container) => { bump(container); };

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, {
    breakdown: { show, open, close, sums, totals, forget, overheals }
  });
})();
