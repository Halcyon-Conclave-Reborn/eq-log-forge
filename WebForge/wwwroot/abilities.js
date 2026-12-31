// EQ Log Forge page: the Abilities tab. For the fights and mobs picked in the segment picker, every spell begun and
// ability activated, by whoever used it: how many, how often, first and last, how many were interrupted, and a lane per
// player with a mark for each use, like Warcraft Logs' casts timeline. Click a player for their abilities (a lane each);
// switch to By ability and click one to see who used it and when. Ranks ("Shield Topple Rk. II" and "Rk. III") count as
// one ability (SpellBook.Family). The data is each fight's actions (actions.js).
//
//   ForgeViews.abilities.show(call, result) / clear()
//   'forge:open' with { tab: 'abilities', actor, ability } selects that player, that ability, or that player's ability.
(function () {
  'use strict';

  const { el, count, plural, duration, clock, lanes } = window.ForgeActions;
  const lower = (s) => s.toLowerCase();
  const LANES = 40;
  const ROWS = 60;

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

  function draw(root, state, got, redraw) {
    const s = sum(got);
    const minutes = got.seconds / 60;
    const rate = (n) => minutes > 0 ? (n / minutes).toFixed(n / minutes >= 10 ? 0 : 1) : '—';
    state.mode ??= 'players';
    const shownActor = (a) => state.mobs || a.ours;
    let actor = state.actor ? s.actors.get(state.actor) : null;
    let family = state.ability ? s.families.get(state.ability) : null;
    if (actor && !actor.ours) state.mobs = true;

    const top = el('div', { class: 'ac-top' },
      el('div', {},
        el('h2', {}, 'Abilities'),
        el('p', { class: 'ac-scope' }, `${plural(got.fights.length, 'fight')} · ${duration(got.seconds)} picked` +
          (got.whole ? '' : ' · only the picked mobs\' stretches'))),
      el('div', { class: 'ac-tools' },
        el('div', { class: 'ac-modes', role: 'group', 'aria-label': 'Show' },
          ...[['players', 'By player'], ['abilities', 'By ability']].map(([key, label]) => el('button', {
            type: 'button', class: `ac-mode${state.mode === key ? ' on' : ''}`, 'data-mode': key, 'aria-pressed': String(state.mode === key),
            onclick: () => { state.mode = key; redraw(); }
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
          'an ability, red an interrupted spell. Hover a mark for what and when; click a name for their abilities.'),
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
            { detail: { tab: 'buffs', target: a.name } })), 'ac-cross')),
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

    function num(text, cls) {
      return el('td', { class: `num${cls ? ` ${cls}` : ''}` }, text);
    }

    function table(heads, list, cells, key, label, attrs) {
      const shown = state[key] ? list : list.slice(0, ROWS);
      return el('div', { class: 'ac-table-box' },
        el('table', { class: 'ac-table' },
          el('thead', {}, el('tr', {}, heads.map((h, i) => el('th', { class: i && h !== 'Kind' ? 'num' : null }, h)))),
          el('tbody', {}, shown.map((row) => el('tr', attrs(row), cells(row))))),
        more(list, ROWS, key, label));
    }
  }

  const view = window.ForgeActions.view({
    name: 'abilities',
    title: 'Abilities',
    draw,
    open(state, d) {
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

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { abilities: { show: view.show, clear: view.clear } });
})();
