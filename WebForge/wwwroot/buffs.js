// EQ Log Forge page: the Buffs & Debuffs tab. For the fights and mobs picked in the segment picker, the spell effects that
// landed on each target: on raiders their buffs and debuffs, on mobs the debuffs on them. Each effect has how often it
// landed, first and last, and, when the game's spell files say how long it lasts (SpellBook), an estimated uptime and the
// gaps when it was down (a buff missing 40 seconds on the main tank, say): a landing lasts until the earliest of its
// duration, the next landing, a wear-off message or the target's death (Core/RaidActions.cs). Uptime and gaps are measured
// only over the picked fights the target took part in, and not after its death until it acts or something lands on it
// again. Without a known duration only the landings are known. EverQuest shows a landing only to players nearby, and a
// wear-off only in its target's own log (Raid.OwnEffects), so only for raiders who sent one: uptime is an estimate.
// Spells the spell catalog doesn't mark as a buff or a debuff count as "other". Ranks count as one effect; "A / B" (a
// message several spells share) is an effect of its own.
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
    const present = new Map();
    let landed = 0;
    for (const f of got.fights) {
      const d = f.data;
      const names = d.names;
      const ours = new Set(d.raid);
      const info = new Map(d.spells.map(([s, family, seconds, beneficial]) => [s, { family, seconds, beneficial }]));
      const ms = (at) => f.start + at * 1000;
      const target = (t) => entry(targets, lower(names[t]), () => ({
        name: names[t], ours: ours.has(t), effects: new Map(), deaths: [], landed: 0, buffs: 0, debuffs: 0, other: 0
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
        if (e.beneficial === 1) who.buffs++;
        else if (e.beneficial === 0) who.debuffs++;
        else who.other++;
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
      for (const [name, spans] of there(f)) entry(present, name, () => []).push(...spans.map((s) => ({ ...s, from: ms(s.from), to: ms(s.to) })));
    }
    for (const who of targets.values()) {
      who.windows = present.get(lower(who.name)) ?? [];
      who.seconds = who.windows.reduce((n, w) => n + (w.to - w.from) / 1000, 0);
      for (const e of who.effects.values()) measure(e, who);
    }
    return { targets, landed };
  }

  // When each name was there in a fight's picked stretches (seconds after its start), by lower-case name: only in a fight it
  // took part in (fought, used, was interrupted, had something land or wear off, or died), and not from a death until the
  // next time it acts or something lands on it (or the fight's end).
  function there(f) {
    const d = f.data;
    const life = new Map();
    const died = new Map();
    const seen = (t) => entry(life, t, () => []);
    for (const t of d.fought ?? []) seen(t);
    for (const [at, a] of d.uses) seen(a).push(at);
    for (const [at, a] of d.interrupts) seen(a).push(at);
    for (const [at, t] of d.effects) seen(t).push(Math.max(at, 0));
    for (const [, t] of d.fades) seen(t);
    for (const [at, t] of d.deaths) {
      seen(t);
      entry(died, t, () => []).push(at);
    }
    const out = new Map();
    for (const [t, times] of life) {
      let spans = f.ranges.map(([from, to]) => ({ from, to, died: false }));
      for (const at of died.get(t) ?? []) {
        const back = times.filter((x) => x > at).reduce((m, x) => Math.min(m, x), Infinity);
        spans = spans.flatMap((s) => s.to <= at || s.from >= back ? [s] : [
          ...(s.from < at ? [{ from: s.from, to: at, died: true }] : []),
          ...(s.to > back ? [{ from: back, to: s.to, died: s.died }] : [])]);
      }
      entry(out, lower(d.names[t]), () => []).push(...spans);
    }
    return out;
  }

  // Uptime (the union of the landings' estimates, over the time the target was there) and the gaps of GAP seconds or more
  // after it was first up, inside that time: so a gap ends at the target's death and never spans a fight it wasn't in.
  function measure(e, who) {
    const windows = who.windows;
    const spans = e.intervals.sort((a, b) => a[0] - b[0]).reduce((list, [a, b]) => {
      const last = list[list.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], b);
      else list.push([a, b]);
      return list;
    }, []).flatMap(([a, b]) => windows.map((w) => [Math.max(a, w.from), Math.min(b, w.to)]).filter(([x, y]) => y > x));
    e.known = spans.length > 0 && who.seconds > 0;
    if (!e.known) return;
    e.up = spans.reduce((n, [a, b]) => n + (b - a) / 1000, 0);
    e.spans = spans;
    e.gaps = [];
    const firstUp = spans[0][0];
    for (const w of windows) {
      let cursor = Math.max(w.from, firstUp);
      if (cursor >= w.to) continue;
      for (const [a, b] of spans) {
        if (b <= cursor || a >= w.to) continue;
        if (a - cursor >= GAP * 1000) e.gaps.push({ from: cursor, to: a, died: false });
        cursor = Math.max(cursor, b);
      }
      if (w.to - cursor >= GAP * 1000) e.gaps.push({ from: cursor, to: w.to, died: w.died });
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
      'EverQuest shows a spell landing only to players near enough to see it, and a "wore off" message only to the one it ' +
      'wore off, so wear-offs are seen only for raiders who sent a log. No log says when an effect is still running. ' +
      'Forge counts a landing as up until the spell\'s full duration, the next landing, a "wore off" message or ' +
      'the target\'s death, whichever comes first. Uptime and gaps count only the picked fights the target took part in, ' +
      'and not the time after it died until it acts or something lands on it again. When a spell\'s duration isn\'t known, ' +
      'only its landings are shown.');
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
          el('thead', {}, el('tr', {}, el('th', {}, 'Target'), el('th', { class: 'num' }, 'Buffs landed'),
            el('th', { class: 'num' }, 'Debuffs landed'),
            el('th', { class: 'num', title: 'Landings of spells the spell catalog doesn\'t mark as a buff or a debuff' }, 'Other landed'),
            el('th', { class: 'num' }, 'Effects'), el('th', { class: 'num' }, 'Gaps'))),
          el('tbody', {}, rows.slice(0, state[`all${title}`] ? rows.length : ROWS).map((t) => el('tr', { 'data-target': t.name, 'data-landed': t.landed,
            'data-kinds': `${t.buffs}/${t.debuffs}/${t.other}` },
            el('td', { class: 'name' }, link(t.name, () => pick(t.name), mobs ? 'mob' : '')),
            num(count(t.buffs)), num(count(t.debuffs)), num(count(t.other), t.other ? '' : 'muted'), num(count(t.effects.size)),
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
      const kinds = [['Buffs', 1], ['Debuffs', 0], ['Other effects', -1]];
      if (!t.ours) kinds.unshift(kinds.splice(1, 1)[0]);
      const sections = kinds.map(([title, kind]) => [title, effects.filter((e) => e.beneficial === kind)]);
      const gaps = effects.flatMap((e) => (e.gaps ?? []).map((g) => ({ ...g, effect: e.name }))).sort((a, b) => (b.to - b.from) - (a.to - a.from));
      const deaths = t.deaths.map((d) => ({ at: d, tip: `${t.name} died\n${clock(d)}`, cls: 'death' }));
      return [
        el('div', { class: 'ac-who' },
          el('button', { type: 'button', class: 'ac-back', onclick: () => { state.target = null; redraw(); } }, '← All targets'),
          el('h3', {}, t.name), t.ours ? null : el('span', { class: 'ac-tag' }, 'Mob'),
          el('span', { class: 'ac-sum' }, `${plural(t.landed, 'landing')} · ${plural(effects.length, 'effect')}` +
            (t.deaths.length ? ` · died ${t.deaths.map(clock).join(', ')}` : '') +
            ` · there for ${duration(t.seconds)} of the ${duration(got.seconds)} picked`),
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
              uptime(e, t),
              num(e.known ? (e.longest ? duration(e.longest) : 'none') : '—', e.longest ? 'bad' : 'muted'))))))
        ]),
        gaps.length ? el('h3', {}, `Gaps of ${GAP} seconds or more`) : null,
        gaps.length ? el('ul', { class: 'ac-gaps' }, gaps.slice(0, 30).map((g) => el('li', {},
          el('b', {}, g.effect), ` was down ${duration((g.to - g.from) / 1000)}, ${clock(g.from)} – ${clock(g.to)}`,
          g.died ? el('span', { class: 'muted' }, ` (until ${t.name} died)`) : null))) : null
      ];
    }

    function uptime(e, t) {
      if (!e.known) return el('td', { class: 'num muted', title: 'How long this lasts isn\'t known, so only its landings are counted.' }, '—');
      const share = Math.min(1, e.up / t.seconds);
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
