// EQ Log Forge page: the Abilities tab. For the fights and mobs picked in the segment picker, every spell begun and
// ability activated, by whoever used it: how many, how often, first and last, how many were interrupted, and a lane per
// player with a mark for each use, like Warcraft Logs' casts timeline. Click a player for their abilities (a lane each);
// switch to By ability and click one to see who used it and when. Ranks ("Shield Topple Rk. II" and "Rk. III") count as
// one ability (SpellBook.Family). The data is each fight's actions (actions.js).
// Compare puts two or more players side by side: their lanes over the same time, a group each with the same ability in
// the same order in every group (the abilities more of them used first), and a table of each one's uses per minute of every
// ability, marking those only some of them used. "Same class" picks everyone of a class, as inferred from the spells
// they cast over the whole raid (the spell catalog, spells.js, says which classes can use each); a player whose spells
// don't agree on one class isn't guessed.
//
//   ForgeViews.abilities.show(call, result) / clear()
//   'forge:open' with { tab: 'abilities', actor, ability } selects that player, that ability, or that player's ability;
//   with { compare: 'Name,Name,…' } compares those players (the address keeps it, through tabs.js; '-' is nobody yet).
//   Compare is left by { compare: null } (By player, By ability, ← Everyone) or an open naming a player or an ability;
//   a bare open (the tab clicked) keeps it, in the address too.
(function () {
  'use strict';

  const { el, count, plural, duration, clock, lanes, load } = window.ForgeActions;
  const lower = (s) => s.toLowerCase();
  const LANES = 40;
  const ROWS = 60;
  const EACH = 15;   // lanes per player when comparing, before "Show all"
  const NOBODY = '-';   // compare= with nobody picked yet: tabs.js leaves an empty value out of the address

  const blank = (name, extra) => ({ name, count: 0, casts: 0, abilities: 0, interrupted: 0, first: Infinity, last: -Infinity,
    ticks: [], ...extra });
  const entry = (map, key, make) => {
    let a = map.get(key);
    if (!a) map.set(key, a = make());
    return a;
  };
  const mark = (a, ms, kind) => {
    a.count++;
    if (kind === 0) a.casts++; else a.abilities++;
    if (ms < a.first) a.first = ms;
    if (ms > a.last) a.last = ms;
  };

  // Everyone's uses over the pick: by actor (each with their abilities), and by ability (each with who used it).
  function sum(got) {
    const actors = new Map();
    const families = new Map();
    let casts = 0, abilities = 0, interrupted = 0;
    for (const f of got.fights) {
      const d = f.data;
      const names = d.names;
      const ours = new Set(d.raid);
      const family = new Map(d.spells.map((s) => [s[0], s[1]]));
      const spell = (s) => s < 0 ? { name: '(unnamed)', rank: '(unnamed)' } : { name: names[family.get(s) ?? s], rank: names[s] };
      const actor = (a) => entry(actors, lower(names[a] || '(no name)'), () => blank(names[a] || '(no name)', { ours: ours.has(a), spells: new Map() }));
      for (const [at, a, s, kind] of d.uses) {
        if (!f.inside(at)) continue;
        const ms = f.start + at * 1000;
        const { name, rank } = spell(s);
        const who = actor(a);
        if (kind === 0) casts++; else abilities++;
        const tip = `${who.name}\n${rank} (${kind === 0 ? 'spell' : 'ability'})\n${clock(ms)}`;
        const hover = s < 0 ? undefined : rank;
        mark(who, ms, kind);
        who.ticks.push({ at: ms, tip, spell: hover, cls: kind === 0 ? 'cast' : 'ability' });
        const mine = entry(who.spells, lower(name), () => blank(name, { ranks: new Set(), kinds: new Set() }));
        mark(mine, ms, kind);
        mine.ranks.add(rank);
        mine.kinds.add(kind);
        mine.ticks.push({ at: ms, tip, spell: hover, cls: kind === 0 ? 'cast' : 'ability' });
        const all = entry(families, lower(name), () => blank(name, { ranks: new Set(), kinds: new Set(), users: new Map() }));
        mark(all, ms, kind);
        all.ranks.add(rank);
        all.kinds.add(kind);
        const user = entry(all.users, lower(who.name), () => blank(who.name, { ours: who.ours }));
        mark(user, ms, kind);
        user.ticks.push({ at: ms, tip, spell: hover, cls: kind === 0 ? 'cast' : 'ability' });
      }
      for (const [at, a, s] of d.interrupts) {
        if (!f.inside(at)) continue;
        const ms = f.start + at * 1000;
        const { name, rank } = spell(s);
        const who = actor(a);
        interrupted++;
        who.interrupted++;
        const tip = `${who.name}\n${rank} was interrupted\n${clock(ms)}`;
        const hover = s < 0 ? undefined : rank;
        who.ticks.push({ at: ms, tip, spell: hover, cls: 'bad' });
        if (s < 0) continue;
        const mine = entry(who.spells, lower(name), () => blank(name, { ranks: new Set([rank]), kinds: new Set([0]) }));
        mine.interrupted++;
        mine.ticks.push({ at: ms, tip, spell: hover, cls: 'bad' });
        const all = entry(families, lower(name), () => blank(name, { ranks: new Set([rank]), kinds: new Set([0]), users: new Map() }));
        all.interrupted++;
        const user = entry(all.users, lower(who.name), () => blank(who.name, { ours: who.ours }));
        user.interrupted++;
        user.ticks.push({ at: ms, tip, spell: hover, cls: 'bad' });
      }
    }
    return { actors, families, casts, abilities, interrupted };
  }

  const byUse = (a, b) => b.count - a.count || b.interrupted - a.interrupted || a.name.localeCompare(b.name);
  const kindName = (kinds) => kinds.size > 1 ? 'Spell & ability' : kinds.has(1) ? 'Ability' : 'Spell';
  const ranks = (a) => {
    const list = [...a.ranks].filter((r) => r !== a.name);
    return list.length ? el('span', { class: 'ac-ranks', title: [...a.ranks].join(', ') },
      list.length === 1 ? list[0].slice(a.name.length).trim() : `${list.length} ranks`) : null;
  };
  const when = (ms) => Number.isFinite(ms) ? clock(ms) : '—';
  // The name to ask the spell catalog about: the family's own name if it was used, else its first rank.
  const rankOf = (f) => f.ranks.has(f.name) ? f.name : [...f.ranks][0];

  // ---------- Classes, inferred from the spells cast ----------

  const CLASSES = { WAR: 'Warrior', CLR: 'Cleric', PAL: 'Paladin', RNG: 'Ranger', SHD: 'Shadow Knight', DRU: 'Druid', MNK: 'Monk',
    BRD: 'Bard', ROG: 'Rogue', SHM: 'Shaman', NEC: 'Necromancer', WIZ: 'Wizard', MAG: 'Magician', ENC: 'Enchanter', BST: 'Beastlord',
    BER: 'Berserker' };

  // The classes a catalog entry names as able to use it ("CLR/112 DRU/110": class/level), as evidence of a player's class:
  // none for what every class has ("ALL/…") or no class lists, and level 254 doesn't count (alternate abilities, whose
  // lists don't hold: Divine Aura says Paladin though clerics use it).
  function evidence(entry) {
    const c = entry?.classes;
    if (!c) return null;
    const list = (Array.isArray(c) ? c : String(c).split(/\s+/)).map((x) => String(x).split('/'))
      .filter(([code, level]) => code && level !== '254').map(([code]) => code);
    return list.length && !list.includes('ALL') ? new Set(list) : null;
  }

  // A player's class from the class lists of the abilities they used (one per ability): the class most of them name, if it's
  // the only one on top, at least 3 name it, they're at least 80% of them, and at least one names it alone. Utility
  // spells several classes have (Gate, Shrink, illusions) don't decide it either way. Otherwise null: no guess.
  function guess(sets) {
    const tally = new Map();
    for (const s of sets) for (const c of s) tally.set(c, (tally.get(c) ?? 0) + 1);
    const [best, next] = [...tally].sort((a, b) => b[1] - a[1]);
    if (!best || best[1] < 3 || next?.[1] === best[1] || best[1] < 0.8 * sets.length) return null;
    if (!sets.some((s) => s.size === 1 && s.has(best[0]))) return null;
    return { code: best[0], name: CLASSES[best[0]] ?? best[0], votes: best[1], of: sets.length };
  }
  const inferredText = (c) => `${c.name}, inferred: ${c.votes} of the ${plural(c.of, 'class spell')} they used in this raid ` +
    `${c.of === 1 ? 'is' : 'are'} ${c.name} spells`;

  // Every raider's class over the whole raid (all its fights: a character's class can change between raids, with Personas,
  // not within one), once per merge and catalog: { promise, result: Map(lower name -> guess or null) once worked out }.
  // Null when the page has no spell catalog.
  const inferred = new WeakMap();   // the merge's segment data -> that
  function classes(pick) {
    const catalog = window.ForgeSpells;
    if (!catalog?.describe || !pick?.key) return null;
    let known = inferred.get(pick.key);
    if (!known || known.catalog !== catalog) {
      known = { catalog, result: undefined };
      known.promise = infer(pick, catalog).then((result) => { known.result = result; }, (error) => {
        console.error(error);
        known.result = new Map();
      });
      inferred.set(pick.key, known);
    }
    return known;
  }
  async function infer(pick, catalog) {
    const all = window.ForgeViews?.segments?.data?.()?.fights ?? pick.fights;
    const got = await load({ call: pick.call, key: pick.key, fights: all.map((f) => ({ number: f.number, mobs: null })) });
    if (!got) return new Map();
    const used = new Map();   // lower name -> Map(lower family -> the name to ask the catalog)
    for (const f of got.fights) {
      const d = f.data;
      const ours = new Set(d.raid);
      const family = new Map(d.spells.map((s) => [s[0], s[1]]));
      for (const [, a, s] of d.uses) {
        if (s < 0 || !ours.has(a) || !d.names[a]) continue;
        const mine = entry(used, lower(d.names[a]), () => new Map());
        const key = lower(d.names[family.get(s) ?? s]);
        if (!mine.has(key)) mine.set(key, d.names[s]);
      }
    }
    const names = [...new Set([...used.values()].flatMap((m) => [...m.values()]))];
    const told = await Promise.all(names.map((n) => Promise.resolve().then(() => catalog.describe(n)).then(evidence, () => null)));
    const lists = new Map(names.map((n, i) => [n, told[i]]));
    return new Map([...used].map(([who, mine]) => [who, guess([...mine.values()].map((n) => lists.get(n)).filter(Boolean))]));
  }

  function draw(root, state, got, redraw) {
    const s = sum(got);
    const minutes = got.seconds / 60;
    const rate = (n) => minutes > 0 ? (n / minutes).toFixed(n / minutes >= 10 ? 0 : 1) : '—';
    state.mode ??= 'players';
    state.compare ??= [];
    const shownActor = (a) => state.mobs || a.ours;
    let actor = state.actor ? s.actors.get(state.actor) : null;
    let family = state.ability ? s.families.get(state.ability) : null;
    if (actor && !actor.ours) state.mobs = true;
    if (state.mode === 'compare' && state.compare.some((n) => s.actors.get(lower(n))?.ours === false)) state.mobs = true;
    const open = (detail) => document.dispatchEvent(new CustomEvent('forge:open', { detail: { tab: 'abilities', ...detail } }));

    const top = el('div', { class: 'ac-top' },
      el('div', {},
        el('h2', {}, 'Abilities'),
        el('p', { class: 'ac-scope' }, `${plural(got.fights.length, 'fight')} · ${duration(got.seconds)} picked` +
          (got.whole ? '' : ' · only the picked mobs\' stretches'))),
      el('div', { class: 'ac-tools' },
        el('div', { class: 'ac-modes', role: 'group', 'aria-label': 'Show' },
          ...[['players', 'By player'], ['abilities', 'By ability'], ['compare', 'Compare']].map(([key, label]) => el('button', {
            type: 'button', class: `ac-mode${state.mode === key ? ' on' : ''}`, 'data-mode': key, 'aria-pressed': String(state.mode === key),
            onclick: () => {
              if (key === state.mode) return;
              // In and out of Compare through 'forge:open', so the address says whether it's on.
              if (key === 'compare') return open({ compare: NOBODY });
              if (state.mode === 'compare') open({ compare: null });
              state.mode = key;
              redraw();
            }
          }, label))),
        el('label', { class: 'ac-check' }, (() => {
          const box = el('input', { type: 'checkbox', class: 'ac-mobs' });
          box.checked = !!state.mobs;
          box.addEventListener('change', () => { state.mobs = box.checked; redraw(); });
          return box;
        })(), 'Include mobs')));

    const stats = el('div', { class: 'ac-stats' },
      stat('Spells begun', count(s.casts), `${rate(s.casts)} a minute`),
      stat('Abilities activated', count(s.abilities), `${rate(s.abilities)} a minute`),
      stat('Interrupted', count(s.interrupted), 'spells cut short'),
      stat('Users', count([...s.actors.values()].filter(shownActor).length), state.mobs ? 'raiders and mobs' : 'raiders'));

    const body = [];
    if (!s.actors.size) {
      body.push(el('p', { class: 'notice' }, 'Nobody began a spell or activated an ability in the picked time, as far as the logs show.'));
    } else if (state.mode === 'compare') {
      body.push(...compare());
    } else if (state.mode === 'players' && actor) {
      body.push(...player(actor));
    } else if (state.mode === 'players') {
      body.push(...everyone());
    } else if (family) {
      body.push(...ability(family));
    } else {
      body.push(...abilityList());
    }
    root.replaceChildren(top, stats, ...body.flat().filter(Boolean),
      el('p', { class: 'hint ac-foot' }, 'From the merged logs: every "begins casting" or "begins singing" line, and every ability ' +
        'activated and spell interrupted that the logs show. A log sees other players\' casts only when they\'re nearby.'));
    if (state.focus) root.querySelector('.ac-lane.on')?.scrollIntoView?.({ block: 'nearest' });

    function stat(label, value, sub) {
      return el('div', { class: 'ac-stat' }, el('div', { class: 'k' }, label), el('div', { class: 'v' }, value), el('div', { class: 's' }, sub));
    }

    function more(list, limit, key, label) {
      if (list.length <= limit || state[key]) return null;
      return el('button', { type: 'button', class: 'more', onclick: () => { state[key] = true; redraw(); } }, `Show all ${count(list.length)} ${label}`);
    }

    function pickActor(name) {
      state.actor = lower(name);
      state.mode = 'players';
      state.focus = null;
      redraw();
    }
    function pickAbility(name) {
      state.ability = lower(name);
      state.mode = 'abilities';
      state.focus = null;
      redraw();
    }
    function back(label, onclick) {
      return el('button', { type: 'button', class: 'ac-back', onclick }, `← ${label}`);
    }
    function link(text, onclick, cls) {
      return el('button', { type: 'button', class: `ac-link${cls ? ` ${cls}` : ''}`, onclick }, text);
    }

    function everyone() {
      const list = [...s.actors.values()].filter(shownActor).sort(byUse);
      const shown = state.allLanes ? list : list.slice(0, LANES);
      return [
        el('h3', {}, 'Casts timeline'),
        el('p', { class: 'hint' }, 'One lane per ' + (state.mobs ? 'raider or mob' : 'raider') + ', a mark for each use: gold a spell, blue ' +
          'an ability, red an interrupted spell. Hover a mark for what and when; click a name for their abilities, or Compare ' +
          'to put two or more side by side.'),
        lanes({ pieces: got.pieces, rows: shown.map((a) => ({ label: a.name, title: `${a.name}: ${plural(a.count, 'use')}`, cls: a.ours ? '' : 'mob',
          ticks: a.ticks, onclick: () => pickActor(a.name) })) }),
        more(list, LANES, 'allLanes', 'lanes'),
        el('h3', {}, 'Who used what'),
        table(['Name', 'Spells', 'Abilities', 'Total', 'Per minute', 'Interrupted', 'First', 'Last'], list, (a) => [
          el('td', { class: 'name' }, link(a.name, () => pickActor(a.name), a.ours ? '' : 'mob')),
          num(count(a.casts)), num(count(a.abilities)), num(count(a.count), 'strong'), num(rate(a.count)),
          num(a.interrupted ? count(a.interrupted) : '—', a.interrupted ? 'bad' : ''), num(when(a.first)), num(when(a.last))
        ], 'allActors', 'players', (a) => ({ 'data-actor': a.name, 'data-count': a.count }))
      ];
    }

    function player(a) {
      const list = [...a.spells.values()].sort(byUse);
      const shown = state.allLanes ? list : list.slice(0, LANES);
      return [
        el('div', { class: 'ac-who' },
          back('Everyone', () => { state.actor = null; redraw(); }),
          el('h3', {}, a.name),
          a.ours ? null : el('span', { class: 'ac-tag' }, 'Mob'),
          el('span', { class: 'ac-sum' }, `${plural(a.count, 'use')} · ${rate(a.count)} a minute` +
            (a.interrupted ? ` · ${count(a.interrupted)} interrupted` : '') +
            (Number.isFinite(a.first) ? ` · ${clock(a.first)} – ${clock(a.last)}` : '')),
          link('Buffs & debuffs on them →', () => document.dispatchEvent(new CustomEvent('forge:open',
            { detail: { tab: 'buffs', target: a.name } })), 'ac-cross'),
          link('Compare with others →', () => open({ compare: a.name }), 'ac-cross ac-to-compare')),
        el('h3', {}, 'Casts timeline'),
        lanes({ pieces: got.pieces, rows: shown.map((f) => ({ label: f.name, title: [...f.ranks].join(', '), spell: rankOf(f), ticks: f.ticks,
          on: state.ability === lower(f.name), onclick: () => pickAbility(f.name) })) }),
        more(list, LANES, 'allLanes', 'lanes'),
        el('h3', {}, 'Abilities'),
        table(['Ability', 'Kind', 'Uses', 'Per minute', 'Interrupted', 'First', 'Last'], list, (f) => [
          el('td', { class: 'name', 'data-spell': rankOf(f) }, link(f.name, () => pickAbility(f.name)), ranks(f)),
          el('td', { class: 'muted' }, kindName(f.kinds)), num(count(f.count), 'strong'), num(rate(f.count)),
          num(f.interrupted ? count(f.interrupted) : '—', f.interrupted ? 'bad' : ''), num(when(f.first)), num(when(f.last))
        ], 'allSpells', 'abilities', (f) => ({ 'data-ability': f.name, 'data-count': f.count, class: state.ability === lower(f.name) ? 'on' : null }))
      ];
    }

    function abilityList() {
      const list = [...s.families.values()].map((f) => {
        const users = [...f.users.values()].filter(shownActor);
        return { ...f, shownUsers: users, count: users.reduce((n, u) => n + u.count, 0),
          interrupted: users.reduce((n, u) => n + u.interrupted, 0) };
      }).filter((f) => f.shownUsers.length).sort(byUse);
      return [
        el('h3', {}, 'Abilities used'),
        el('p', { class: 'hint' }, 'Click an ability to see who used it and when.'),
        table(['Ability', 'Kind', 'Uses', 'Users', 'Per minute', 'Interrupted', 'First', 'Last'], list, (f) => [
          el('td', { class: 'name', 'data-spell': rankOf(f) }, link(f.name, () => pickAbility(f.name)), ranks(f)),
          el('td', { class: 'muted' }, kindName(f.kinds)), num(count(f.count), 'strong'), num(count(f.shownUsers.length)),
          num(rate(f.count)), num(f.interrupted ? count(f.interrupted) : '—', f.interrupted ? 'bad' : ''),
          num(when(Math.min(...f.shownUsers.map((u) => u.first)))), num(when(Math.max(...f.shownUsers.map((u) => u.last))))
        ], 'allSpells', 'abilities', (f) => ({ 'data-ability': f.name, 'data-count': f.count }))
      ];
    }

    function ability(f) {
      const list = [...f.users.values()].filter(shownActor).sort(byUse);
      const total = list.reduce((n, u) => n + u.count, 0);
      return [
        el('div', { class: 'ac-who' },
          back('All abilities', () => { state.ability = null; redraw(); }),
          el('h3', { 'data-spell': rankOf(f) }, f.name), ranks(f),
          el('span', { class: 'ac-sum' }, `${kindName(f.kinds)} · ${plural(total, 'use')} by ${plural(list.length, 'user')}`)),
        el('h3', {}, 'Who used it, and when'),
        lanes({ pieces: got.pieces, empty: 'Only mobs used this. Tick Include mobs to see them.',
          rows: list.map((u) => ({ label: u.name, cls: u.ours ? '' : 'mob', ticks: u.ticks, onclick: () => pickActor(u.name) })) }),
        table(['Name', 'Uses', 'Per minute', 'Interrupted', 'First', 'Last'], list, (u) => [
          el('td', { class: 'name' }, link(u.name, () => pickActor(u.name), u.ours ? '' : 'mob')),
          num(count(u.count), 'strong'), num(rate(u.count)), num(u.interrupted ? count(u.interrupted) : '—', u.interrupted ? 'bad' : ''),
          num(when(u.first)), num(when(u.last))
        ], 'allUsers', 'users', (u) => ({ 'data-actor': u.name, 'data-count': u.count }))
      ];
    }

    // Two or more players side by side: state.compare, the names as asked for (one not in the pick stays listed).
    function compare() {
      const pick = window.ForgeViews?.segments?.breakdown?.();
      const known = classes(pick);
      const guesses = known ? known.result : null;   // undefined while being worked out
      if (known && guesses === undefined && !known.asked) {
        known.asked = true;
        known.promise.then(() => { if (state.mode === 'compare') redraw(); });
      }
      const classOf = (a) => a.ours ? guesses?.get(lower(a.name)) ?? null : null;
      const tag = (c) => c ? el('span', { class: 'ac-class', title: inferredText(c) }, c.name) : null;
      const go = (list) => open({ compare: list.join(',') || NOBODY });
      const wanted = state.compare.map((n) => ({ n, a: s.actors.get(lower(n)) ?? null }));
      const players = wanted.flatMap((w) => w.a ? [w.a] : []);
      const raiders = [...s.actors.values()].filter(shownActor).sort(byUse);
      const each = (n) => {
        if (!(minutes > 0)) return '—';
        const v = n / minutes;
        return v.toFixed(v >= 10 ? 0 : v >= 1 ? 1 : 2);
      };

      // Who: the players compared, a list to add one, and the classes two or more players were guessed to be.
      const add = el('select', { class: 'ac-cmp-add', 'aria-label': 'Add a player to compare' },
        el('option', { value: '' }, players.length ? 'Add a player…' : 'Pick a player…'),
        raiders.filter((a) => !players.includes(a)).map((a) => {
          const c = classOf(a);
          return el('option', { value: a.name, 'data-class': c && c.name }, c ? `${a.name} · ${c.name}` : a.name);
        }));
      add.addEventListener('change', () => { if (add.value) go([...state.compare, add.value]); });
      const picked = el('div', { class: 'ac-cmp-picked' },
        el('span', { class: 'ac-cmp-k' }, 'Players'),
        wanted.map(({ n, a }) => el('span', { class: `ac-chip${a ? '' : ' gone'}`, 'data-player': a ? a.name : n, 'data-class': a && classOf(a)?.name,
          title: a ? null : `${n} began no spell and activated no ability in the picked time` },
          a ? link(a.name, () => open({ actor: a.name }), a.ours ? '' : 'mob') : el('span', {}, n),
          a && tag(classOf(a)),
          el('button', { type: 'button', class: 'ac-chip-x', title: `Leave ${a ? a.name : n} out`, 'aria-label': `Leave ${a ? a.name : n} out`,
            onclick: () => go(state.compare.filter((x) => x !== n)) }, '×'))),
        add);

      const byClass = new Map();
      for (const a of raiders) {
        const c = classOf(a);
        if (c) entry(byClass, c.name, () => []).push(a);
      }
      const groups = [...byClass].filter(([, list]) => list.length > 1).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
      const first = players[0] && classOf(players[0]);
      const theirs = first && players.every((p) => classOf(p)?.name === first.name) ? first : null;
      const rest = theirs ? (byClass.get(theirs.name) ?? []).filter((a) => !players.includes(a)) : [];
      const status = !known ? 'none' : guesses === undefined ? 'working' : 'done';
      const same = el('div', { class: 'ac-cmp-same', 'data-state': status },
        el('span', { class: 'ac-cmp-k' }, 'Same class'),
        status === 'none' ? el('span', { class: 'muted' }, 'There\'s no spell catalog here to tell classes by.')
          : status === 'working' ? el('span', { class: 'muted' }, 'Working out classes from the spells cast…')
            : [
              rest.length ? el('button', { type: 'button', class: 'ac-same add', 'data-class': theirs.name, 'data-players': rest.length,
                title: `${rest.map((a) => a.name).join(', ')}\n(classes inferred from the spells they cast)`,
                onclick: () => go([...state.compare, ...rest.map((a) => a.name)]) },
              rest.length === 1 ? `+ the other ${theirs.name}, ${rest[0].name}` : `+ the ${rest.length} other ${theirs.name}s`) : null,
              groups.map(([name, list]) => el('button', {
                type: 'button', class: `ac-same${list.length === players.length && list.every((a) => players.includes(a)) ? ' on' : ''}`,
                'data-class': name, 'data-players': list.length, title: `${list.map((a) => a.name).join(', ')}\n(classes inferred from the spells they cast)`,
                onclick: () => go(list.map((a) => a.name))
              }, `${name} · ${list.length}`)),
              groups.length ? el('span', { class: 'ac-cmp-inferred' }, 'inferred')
                : el('span', { class: 'muted' }, 'No class could be told for two or more players from the spells they cast.')
            ]);

      const parts = [
        el('div', { class: 'ac-who' },
          back('Everyone', () => { state.actor = null; open({ compare: null }); }),
          el('h3', {}, 'Compare players'),
          players.length > 1 ? el('span', { class: 'ac-sum' }, `${plural(players.length, 'player')} · ${duration(got.seconds)} picked`) : null),
        el('div', { class: 'ac-cmp-bar' }, picked, same),
        el('p', { class: 'hint' }, 'Classes are inferred, not read from the game: a player\'s class is the one that the class-specific ' +
          'spells and abilities they used in this raid agree on (the game\'s spell catalog lists who can use each). Where they don\'t ' +
          'agree, as when a character switched class, there\'s no guess.')
      ];
      if (players.length < 2) {
        parts.push(el('p', { class: 'notice ac-cmp-few' }, players.length ? `Add another player to compare with ${players[0].name}.`
          : 'Pick two or more players to compare, or a class.'));
        return parts;
      }

      // Every ability any of them used: those more of them used first, then the most used.
      const rows = new Map();
      for (const p of players) {
        for (const [key, f] of p.spells) {
          if (!f.count) continue;
          const row = entry(rows, key, () => ({ name: f.name, spell: rankOf(f), by: new Map(), total: 0 }));
          row.by.set(p, f);
          row.total += f.count;
        }
      }
      const order = [...rows.values()].sort((a, b) => b.by.size - a.by.size || b.total - a.total || a.name.localeCompare(b.name));
      const common = order.filter((f) => f.by.size === players.length).length;

      // A group of lanes each: everything they used, then a lane per ability in the same order in every group (those more
      // of them used first, so they line up), with an empty lane where at least half of them used one and this one didn't.
      const laneRows = [];
      let cut = false;
      const most = (f) => f.by.size > 1 && f.by.size >= players.length / 2;
      for (const p of players) {
        const c = classOf(p);
        laneRows.push({ label: c ? `${p.name} · ${c.name}` : p.name, lane: 'group', cls: p.ours ? '' : 'mob', ticks: p.ticks,
          title: `${p.name}: ${plural(p.count, 'use')}, ${each(p.count)} a minute${c ? `\n${inferredText(c)}` : ''}`,
          onclick: () => open({ actor: p.name }) });
        const mine = order.filter((f) => f.by.has(p) || most(f));
        if (!state.allCompared && mine.length > EACH) cut = true;
        for (const f of state.allCompared ? mine : mine.slice(0, EACH)) {
          const u = f.by.get(p);
          laneRows.push({ label: f.name, spell: f.spell, indent: true, lane: u ? null : 'none', ticks: u ? u.ticks : [],
            title: u ? `${p.name}: ${f.name}, ${plural(u.count, 'use')}` : `${p.name} didn't use ${f.name}` });
        }
      }

      const everything = { all: true };
      const heads = ['Ability', ...players.map((p) => {
        const c = classOf(p);
        return el('th', { class: 'num', 'data-player': p.name, 'data-class': c && c.name, title: c ? inferredText(c) : null }, p.name, tag(c));
      }), el('th', {}, 'Used by')];
      const cells = (f) => f.all ? [
        el('td', { class: 'name strong' }, 'Everything'),
        players.map((p) => el('td', { class: 'num strong', 'data-player': p.name, 'data-count': p.count, title: `${p.name}: ${plural(p.count, 'use')}` },
          each(p.count))),
        el('td', { class: 'muted' }, plural(order.length, 'ability', 'abilities'))
      ] : [
        el('td', { class: 'name', 'data-spell': f.spell }, link(f.name, () => open({ ability: f.name }))),
        players.map((p) => {
          const u = f.by.get(p);
          const best = u && f.by.size > 1 && u.count === Math.max(...[...f.by.values()].map((x) => x.count));
          return el('td', { class: `num${u ? best ? ' strong' : '' : ' muted'}`, 'data-player': p.name, 'data-count': u ? u.count : 0,
            title: u ? `${p.name}: ${plural(u.count, 'use')}` : `${p.name} didn't use it` }, u ? each(u.count) : '—');
        }),
        el('td', { class: f.by.size === players.length ? 'muted' : 'some' }, f.by.size === players.length ? 'All'
          : f.by.size === 1 ? `Only ${[...f.by.keys()][0].name}` : [...f.by.keys()].map((p) => p.name).join(', '))
      ];
      parts.push(
        el('h3', {}, 'Casts timeline'),
        el('p', { class: 'hint' }, 'A group per player: first everything they used, then a lane per ability, in the same order in ' +
          'every group: the abilities more of them used first, then each one\'s own. An empty lane is an ability at least half of ' +
          'them used that this one didn\'t. Click a name for their abilities.'),
        lanes({ pieces: got.pieces, rows: laneRows }),
        cut ? el('button', { type: 'button', class: 'more', onclick: () => { state.allCompared = true; redraw(); } }, 'Show all their abilities') : null,
        el('h3', {}, 'Uses per minute'),
        el('p', { class: 'hint ac-cmp-sum', 'data-common': common, 'data-some': order.length - common },
          `${plural(common, 'ability', 'abilities')} used by ${players.length === 2 ? 'both' : `all ${players.length}`}, ` +
          `${count(order.length - common)} by only ${players.length === 2 ? 'one' : 'some'} (Used by says who). Each over the ` +
          `${duration(got.seconds)} picked, the same for everyone; hover for the count. The most in a row is in bold.`),
        table(heads, [everything, ...order], cells, 'allSpells', 'abilities', (f) => f.all ? { class: 'ac-cmp-all' }
          : { 'data-ability': f.name, 'data-users': f.by.size, class: f.by.size < players.length ? 'some' : null }));
      return parts;
    }

    function num(text, cls) {
      return el('td', { class: `num${cls ? ` ${cls}` : ''}` }, text);
    }

    function table(heads, list, cells, key, label, attrs) {
      const shown = state[key] ? list : list.slice(0, ROWS);
      return el('div', { class: 'ac-table-box' },
        el('table', { class: 'ac-table' },
          el('thead', {}, el('tr', {}, heads.map((h, i) => h instanceof Node ? h : el('th', { class: i && h !== 'Kind' ? 'num' : null }, h)))),
          el('tbody', {}, shown.map((row) => el('tr', attrs(row), cells(row))))),
        more(list, ROWS, key, label));
    }
  }

  let live = null;   // the view's state, once it has one
  const view = window.ForgeActions.view({
    name: 'abilities',
    title: 'Abilities',
    draw(root, state, got, redraw) {
      live = state;
      draw(root, state, got, redraw);
    },
    open(state, d) {
      live = state;
      // Compare, or not: the address (tabs.js) keeps every param of the last open, so it says which.
      if ('compare' in d && d.compare !== null && d.compare !== undefined) {
        const seen = new Set();
        state.compare = String(d.compare).split(',').map((n) => n.trim())
          .filter((n) => n && n !== NOBODY && !seen.has(lower(n)) && seen.add(lower(n)));
        state.mode = 'compare';
        state.focus = false;
        return;
      }
      // Left when asked, or on Back or Forward to an address without compare= (a bare open while comparing is sent
      // again with it, below, so only those get here).
      if (state.mode === 'compare') {
        state.compare = [];
        state.mode = 'players';
      }
      if (d.actor) {
        state.actor = lower(d.actor);
        state.mode = 'players';
      }
      if (d.ability) {
        state.ability = lower(d.ability.replace(/ Rk\. ?[IVX]+$/, ''));
        if (!d.actor) state.mode = 'abilities';
      }
      state.focus = !!(d.actor && d.ability);
    }
  });

  // A bare open of the tab (its tab clicked, or a link from another view) while comparing keeps Compare: it's sent again
  // naming who is compared, before tabs.js (listening on the document) writes the address, so the address keeps them
  // too. Back or Forward to an address of this tab without compare= (written while not comparing) goes through and
  // leaves Compare.
  window.addEventListener('forge:open', (event) => {
    const d = event.detail;
    if (d?.tab !== 'abilities' || live?.mode !== 'compare' || Object.keys(d).some((key) => key !== 'tab' && key !== 'source')) return;
    const here = new URLSearchParams(location.search);
    if (here.get('tab') === 'abilities' && !here.has('compare')) return;
    event.stopImmediatePropagation();
    document.dispatchEvent(new CustomEvent('forge:open', { detail: { tab: 'abilities', compare: live.compare.join(',') || NOBODY } }));
  }, true);

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { abilities: { show: view.show, clear: view.clear } });
})();
