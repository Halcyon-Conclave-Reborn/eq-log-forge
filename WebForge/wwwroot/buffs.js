// EQ Log Forge page: the Buffs & Debuffs tab. For the fights and mobs picked in the segment picker, the spell effects that
// landed on each target: on raiders their buffs and debuffs, on mobs the debuffs on them. Each effect has how often it
// landed, first and last, and, when the game's spell files say how long it lasts (SpellBook), an estimated uptime and the
// gaps when it was down (a buff missing 40 seconds on the main tank, say): a landing lasts until the earliest of its
// duration, the next landing, a wear-off message or the target's death (Core/RaidActions.cs). Otherwise only the landings
// are known. EverQuest shows a landing only to players nearby, so uptime is an estimate. Ranks count as one effect.
//
//   ForgeViews.buffs.show(call, result) / clear()
//   'forge:open' with { tab: 'buffs', target, effect } selects that target (and highlights the effect).
(function () {
  'use strict';

  const { el, count, plural, duration, clock, lanes } = window.ForgeActions;
  const lower = (s) => s.toLowerCase();
  const GAP = 10;          // seconds down that make a gap worth listing
  const ROWS = 60;


  const entry = (map, key, make) => {
    let a = map.get(key);
    if (!a) map.set(key, a = make());
    return a;
  };

  // Everything that landed in the pick, by target and effect (family); intervals in ms, cut to the picked stretches.
  function sum(got) {
    const targets = new Map();
    let landed = 0;
    for (const f of got.fights) {
      const d = f.data;
      const names = d.names;
      const ours = new Set(d.raid);
      const info = new Map(d.spells.map(([s, family, seconds, beneficial]) => [s, { family, seconds, beneficial }]));
      const ms = (at) => f.start + at * 1000;
      const target = (t) => entry(targets, lower(names[t]), () => ({
        name: names[t], ours: ours.has(t), effects: new Map(), deaths: [], landed: 0, buffs: 0, debuffs: 0
      }));
      const effect = (who, s) => {
        const spell = info.get(s);
        const name = names[spell?.family ?? s];
        return entry(who.effects, lower(name), () => ({ name, ranks: new Set(), beneficial: spell?.beneficial ?? -1, seconds: spell?.seconds ?? -1,
          landed: 0, first: Infinity, last: -Infinity, casters: new Set(), intervals: [], ticks: [], fades: 0 }));
      };
      for (const [at, t, s, caster, until] of d.effects) {
        const inside = f.inside(at);
        if (!inside && (until < 0 || !f.ranges.some(([a, b]) => at < b && until > a))) continue;
        const who = target(t);
        const e = effect(who, s);
        e.ranks.add(names[s]);
        if (until >= 0) {
          for (const [a, b] of f.ranges) {
            const from = Math.max(a, at), to = Math.min(b, until);
            if (to > from) e.intervals.push([ms(from), ms(to)]);
          }
        }
        if (!inside) continue;
        landed++;
        who.landed++;
        if (e.beneficial === 1) who.buffs++; else who.debuffs++;
        e.landed++;
        e.first = Math.min(e.first, ms(at));
        e.last = Math.max(e.last, ms(at));
        if (caster >= 0) e.casters.add(names[caster]);
        e.ticks.push({ at: ms(at), cls: 'land', spell: names[s], tip: `${names[s]} landed on ${who.name}${caster >= 0 ? ` (from ${names[caster]})` : ''}\n` +
          `${clock(ms(at))}${until >= 0 ? ` · up to ${duration(until - at)} from here` : ''}` });
      }
      for (const [at, t, s] of d.fades) {
        if (!f.inside(at)) continue;
        const who = target(t);
        const e = effect(who, s);
        e.ranks.add(names[s]);
        e.fades++;
        e.ticks.push({ at: ms(at), cls: 'bad', spell: names[s], tip: `${names[s]} wore off ${who.name}\n${clock(ms(at))}` });
      }
      for (const [at, t] of d.deaths) {
        if (f.inside(at) && targets.has(lower(names[t]))) targets.get(lower(names[t])).deaths.push(ms(at));
      }
    }
    for (const who of targets.values()) for (const e of who.effects.values()) measure(e, who, got);
    return { targets, landed };
  }

  // Uptime (the union of the landings' estimates) and the gaps of GAP seconds or more after it was first up, each cut short
  // by the target's death.
  function measure(e, who, got) {
    e.known = e.intervals.length > 0;
    if (!e.known) return;
    const spans = e.intervals.sort((a, b) => a[0] - b[0]).reduce((list, [a, b]) => {
      const last = list[list.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], b);
      else list.push([a, b]);
      return list;
    }, []);
    e.up = spans.reduce((n, [a, b]) => n + (b - a) / 1000, 0);
    e.spans = spans;
    e.gaps = [];
    const firstUp = spans[0][0];
    for (const p of got.pieces) {
      let cursor = Math.max(p.from, firstUp);
      if (cursor >= p.to) continue;
      const holes = [];
      for (const [a, b] of spans) {
        if (b <= cursor || a >= p.to) continue;
        if (a > cursor) holes.push([cursor, a]);
        cursor = Math.max(cursor, b);
      }
      if (cursor < p.to) holes.push([cursor, p.to]);
      for (let [a, b] of holes) {
        const died = who.deaths.find((d) => d >= a && d < b);
        if (died !== undefined) b = died;
        if (b - a >= GAP * 1000) e.gaps.push({ from: a, to: b, died: died !== undefined });
      }
    }
    e.longest = e.gaps.reduce((m, g) => Math.max(m, (g.to - g.from) / 1000), 0);
  }

  const byLanded = (a, b) => b.landed - a.landed || a.name.localeCompare(b.name);
  const when = (ms) => Number.isFinite(ms) ? clock(ms) : '—';
  // The name to ask the spell catalog about: the family's own name if it landed, else its first rank.
  const rankOf = (e) => e.ranks.has(e.name) ? e.name : [...e.ranks][0];

  function draw(root, state, got, redraw) {
    const s = sum(got);
    let target = state.target ? s.targets.get(state.target) : null;
    const top = el('div', { class: 'ac-top' },
      el('div', {},
        el('h2', {}, 'Buffs & Debuffs'),
        el('p', { class: 'ac-scope' }, `${plural(got.fights.length, 'fight')} · ${duration(got.seconds)} picked` +
          (got.whole ? '' : ' · only the picked mobs\' stretches'))));
    const caveat = el('p', { class: 'caveat ac-caveat' }, el('b', {}, 'Uptime is an estimate. '),
      'EverQuest shows a spell landing only to players near enough to see it, and no log says when an effect is still ' +
      'running. Forge counts a landing as up until the spell\'s full duration, the next landing, a "wore off" message or ' +
      'the target\'s death, whichever comes first. When a spell\'s duration isn\'t known, only its landings are shown.');
    if (!s.targets.size) {
      root.replaceChildren(top,
        el('p', { class: 'notice' }, 'No buff or debuff landings were seen in the picked time. Messages such as ' +
          '"Deadlifts is fortified by Brell\'s Stone Balm." show here when the logs have them.'),
        el('p', { class: 'hint' }, 'Spells begun and abilities used are in the ',
          el('button', { type: 'button', class: 'ac-link', onclick: () => document.dispatchEvent(new CustomEvent('forge:open',
            { detail: { tab: 'abilities' } })) }, 'Abilities tab'), '.'),
        caveat);
      return;
    }
    const body = target ? detail(target) : list();
    root.replaceChildren(top, caveat, ...body.filter(Boolean));
    if (state.effect) root.querySelector('.ac-lane.on')?.scrollIntoView?.({ block: 'nearest' });

    function pick(name) {
      state.target = lower(name);
      state.effect = null;
      redraw();
    }
    function link(text, onclick, cls) {
      return el('button', { type: 'button', class: `ac-link${cls ? ` ${cls}` : ''}`, onclick }, text);
    }
    function num(text, cls) {
      return el('td', { class: `num${cls ? ` ${cls}` : ''}` }, text);
    }
    function more(rows, limit, key, label) {
      if (rows.length <= limit || state[key]) return null;
      return el('button', { type: 'button', class: 'more', onclick: () => { state[key] = true; redraw(); } }, `Show all ${count(rows.length)} ${label}`);
    }

    function list() {
      const all = [...s.targets.values()].filter((t) => t.landed || t.effects.size).sort(byLanded);
      const group = (title, rows, mobs) => rows.length ? [
        el('h3', {}, title),
        el('div', { class: 'ac-table-box' }, el('table', { class: 'ac-table' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Target'), mobs ? null : el('th', { class: 'num' }, 'Buffs landed'),
            el('th', { class: 'num' }, 'Debuffs landed'), el('th', { class: 'num' }, 'Effects'),
            el('th', { class: 'num' }, 'Gaps'))),
          el('tbody', {}, rows.slice(0, state[`all${title}`] ? rows.length : ROWS).map((t) => el('tr', { 'data-target': t.name, 'data-landed': t.landed },
            el('td', { class: 'name' }, link(t.name, () => pick(t.name), mobs ? 'mob' : '')),
            mobs ? null : num(count(t.buffs)), num(count(t.debuffs)), num(count(t.effects.size)),
            num(count([...t.effects.values()].reduce((n, e) => n + (e.gaps?.length ?? 0), 0)))))))),
        more(rows, ROWS, `all${title}`, title.toLowerCase())
      ] : [];
      return [
        el('p', { class: 'hint' }, `${plural(s.landed, 'landing')} seen. Click a target for their effects, uptime and gaps.`),
        ...group('Raiders', all.filter((t) => t.ours), false),
        ...group('Mobs', all.filter((t) => !t.ours), true)
      ];
    }

    function detail(t) {
      const effects = [...t.effects.values()].sort(byLanded);
      const sections = t.ours
        ? [['Buffs', effects.filter((e) => e.beneficial === 1)], ['Debuffs', effects.filter((e) => e.beneficial === 0)],
          ['Other effects', effects.filter((e) => e.beneficial === -1)]]
        : [['Debuffs', effects.filter((e) => e.beneficial !== 1)], ['Buffs', effects.filter((e) => e.beneficial === 1)]];
      const gaps = effects.flatMap((e) => (e.gaps ?? []).map((g) => ({ ...g, effect: e.name }))).sort((a, b) => (b.to - b.from) - (a.to - a.from));
      const deaths = t.deaths.map((d) => ({ at: d, tip: `${t.name} died\n${clock(d)}`, cls: 'death' }));
      return [
        el('div', { class: 'ac-who' },
          el('button', { type: 'button', class: 'ac-back', onclick: () => { state.target = null; redraw(); } }, '← All targets'),
          el('h3', {}, t.name), t.ours ? null : el('span', { class: 'ac-tag' }, 'Mob'),
          el('span', { class: 'ac-sum' }, `${plural(t.landed, 'landing')} · ${plural(effects.length, 'effect')}` +
            (t.deaths.length ? ` · died ${t.deaths.map(clock).join(', ')}` : '')),
          link('Their abilities →', () => document.dispatchEvent(new CustomEvent('forge:open', { detail: { tab: 'abilities', actor: t.name } })), 'ac-cross')),
        el('h3', {}, 'Over the picked time'),
        el('p', { class: 'hint' }, 'A bar while the effect was probably up, a mark where it landed, red where it wore off' +
          (t.deaths.length ? ', and a grey line where they died' : '') + '. Hover for details.'),
        lanes({ pieces: got.pieces, rows: effects.map((e) => ({ label: e.name, title: [...e.ranks].join(', '), spell: rankOf(e), on: state.effect === lower(e.name),
          bars: (e.spans ?? []).map(([a, b]) => ({ from: a, to: b, cls: e.beneficial === 0 ? 'debuff' : e.beneficial === 1 ? 'buff' : '',
            tip: `${e.name} probably up\n${clock(a)} – ${clock(b)} (${duration((b - a) / 1000)})` })),
          ticks: [...deaths, ...e.ticks] })) }),
        ...sections.filter(([, rows]) => rows.length).flatMap(([title, rows]) => [
          el('h3', {}, title),
          el('div', { class: 'ac-table-box' }, el('table', { class: 'ac-table' },
            el('thead', {}, el('tr', {}, ['Effect', 'Landed', 'First', 'Last', 'Lasts', 'Uptime', 'Longest gap'].map((h, i) =>
              el('th', { class: i ? 'num' : null }, h)))),
            el('tbody', {}, rows.map((e) => el('tr', { 'data-effect': e.name, 'data-landed': e.landed, class: state.effect === lower(e.name) ? 'on' : null },
              el('td', { class: 'name', title: [...e.ranks].join(', '), 'data-spell': rankOf(e) }, e.name,
                e.casters.size ? el('span', { class: 'ac-ranks' }, `from ${[...e.casters].slice(0, 2).join(', ')}${e.casters.size > 2 ? '…' : ''}`) : null),
              num(e.landed ? count(e.landed) : '0', 'strong'), num(when(e.first)), num(when(e.last)),
              num(e.seconds > 0 ? duration(e.seconds) : '—', e.seconds > 0 ? '' : 'muted'),
              uptime(e),
              num(e.known ? (e.longest ? duration(e.longest) : 'none') : '—', e.longest ? 'bad' : 'muted'))))))
        ]),
        gaps.length ? el('h3', {}, `Gaps of ${GAP} seconds or more`) : null,
        gaps.length ? el('ul', { class: 'ac-gaps' }, gaps.slice(0, 30).map((g) => el('li', {},
          el('b', {}, g.effect), ` was down ${duration((g.to - g.from) / 1000)}, ${clock(g.from)} – ${clock(g.to)}`,
          g.died ? el('span', { class: 'muted' }, ` (until ${t.name} died)`) : null))) : null
      ];
    }

    function uptime(e) {
      if (!e.known) return el('td', { class: 'num muted', title: 'How long this lasts isn\'t known, so only its landings are counted.' }, '—');
      const share = Math.min(1, e.up / got.seconds);
      const bar = el('span', { class: 'ac-up', 'aria-hidden': 'true' }, el('i'));
      bar.style.setProperty('--w', `${share * 100}%`);
      return el('td', { class: 'num up', 'data-uptime': share.toFixed(3) }, bar, el('span', {}, `${(share * 100).toFixed(0)}%`));
    }
  }

  const view = window.ForgeActions.view({
    name: 'buffs',
    title: 'Buffs & Debuffs',
    draw,
    open(state, d) {
      if (d.target) state.target = lower(d.target);
      state.effect = d.effect ? lower(d.effect.replace(/ Rk\. ?[IVX]+$/, '')) : null;
    }
  });

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { buffs: { show: view.show, clear: view.clear } });
})();
