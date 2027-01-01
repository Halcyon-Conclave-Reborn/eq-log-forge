// EQ Log Forge page: the Tanking tab, for the tanks and for the damage dealers who need to know how hard to push. It reads
// each picked fight's tanking (Core/Tanking.cs through Bridge.Tanking.cs, or a shared raid's tanking-N.json) once per
// merge and shows, over the pick (a mob picked alone is its stretch of the fight, as the segment picker has it):
// - Swings at the raid: every melee swing the mobs took at each player and pet, and how it ended;
// - Aggro abilities: a lane per tank with their hate-building spells and abilities (Core/AggroAbilities.cs) and the taunts
//   the logs show, then per fight how soon after the pull they started, how often, the longest stretch without one and
//   which of their class's key ones they used;
// - Aggro pulls: a mob's hits on anyone but its main tank (the one it swung at most), against the tank's first aggro ability;
// - Early deaths: the raid's players who died in the first seconds of a fight or of their killer's pull, and what they did.
// EverQuest logs hold no hate numbers, positions or gear, so this says who the mobs swung at and hit, not who had aggro.
//
//   'forge:open' with { tab: 'tanking', actor } marks that player's rows.
(function () {
  'use strict';

  const A = window.ForgeActions;
  if (!A) return;
  const { el, count, plural, duration, clock, stamp, parse, lanes } = A;
  const lower = (s) => String(s ?? '').toLowerCase();

  const ROWS = 40;
  // Core/Tanking.cs: EarlySeconds and PullLead.
  const EARLY = 30, LEAD = 10;
  // Tanking.Hit ... Invulnerable, in the order of the Swings rows' outcomes.
  const OUTCOMES = [
    { name: 'Hit', title: 'Swings that landed' },
    { name: 'Miss', title: 'Swings that missed them' },
    { name: 'Parry', title: 'Swings they parried' },
    { name: 'Riposte', title: 'Swings they riposted' },
    { name: 'Block', title: 'Swings they blocked' },
    { name: 'Shield block', title: 'Swings they blocked with their shield or staff' },
    { name: 'Dodge', title: 'Swings they dodged' },
    { name: 'Absorbed', title: 'Swings a rune or their magical skin absorbed' },
    { name: 'Invulnerable', title: 'Swings that found them invulnerable' }
  ];
  // AggroAbilities.Classes.
  const CLASSES = ['Warrior', 'Shadow Knight', 'Paladin'];
  const SHORT = ['WAR', 'SHD', 'PAL'];
  // Tanking.Cast, Ability and Landing.
  const HOW = ['began casting it', 'activated it', 'seen landing on them (not seen started)'];
  // The spell catalog's effects that add hate (wwwroot/spells/, one effect a line).
  const HATE = /^(?:Increase (?:Current )?Hate(?: Generated)? by|Increase Spell and Bash Hate|Increase Target's Target Hate|(?:AE )?Taunt with)[^\n]*/m;
  const OLD = 'This raid was merged before the Tanking tab existed. It will appear after the next merge, for example when someone adds a log.';

  const pct = (n, of) => of ? `${(n / of * 100).toFixed(1)}%` : '—';
  const after = (s) => s < 0 ? `${duration(-s)} before` : `+${duration(s)}`;

  // ---------- The pick's data ----------

  const loaded = new WeakMap();   // key (the merge's segment data) -> Map(fight number -> Promise of its tanking)

  function fight(call, key, number) {
    if (!loaded.has(key)) loaded.set(key, new Map());
    const fights = loaded.get(key);
    if (!fights.has(number)) {
      fights.set(number, Promise.resolve(call('tanking', { number })).catch((error) => {
        fights.delete(number);
        throw error;
      }));
    }
    return fights.get(number);
  }

  // The pick (ForgeViews.segments.breakdown()) as its fights in time order, each with its data, its picked stretches as
  // [from, to) seconds after the fight's start and which of its mobs (SegmentFight.Mobs indexes) are picked; null when the
  // raid was merged before this tab.
  async function load(pick) {
    const seg = window.ForgeViews?.segments?.data?.();
    const fights = await Promise.all(pick.fights.map(async (f) => {
      const data = await fight(pick.call, pick.key, f.number);
      if (!data) return null;
      const start = parse(data.start);
      const mobs = seg?.fights?.find((s) => s.number === f.number)?.mobs ?? null;
      let ranges = [[0, data.seconds]];
      let picked = null;
      if (f.mobs && mobs) {
        picked = new Set(f.mobs);
        ranges = f.mobs.map((m) => [(parse(mobs[m].start) - start) / 1000, (parse(mobs[m].end) - start) / 1000 + 1])
          .sort((a, b) => a[0] - b[0]).reduce((list, r) => {
            const last = list[list.length - 1];
            if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
            else list.push([...r]);
            return list;
          }, []);
      }
      // The mobs the segment picker lumps together (its nameless leaf) are the rows with no mob of their own.
      const leftovers = !!picked && [...picked].some((i) => mobs[i] && mobs[i].name === null);
      return { number: f.number, label: pick.labels?.[f.number] ?? `Fight ${f.number}`, data, start, ranges, mobs,
        inside: (at) => ranges.some(([a, b]) => at >= a && at < b),
        mobIn: (i) => !picked || (i >= 0 ? picked.has(i) : leftovers) };
    }));
    if (fights.some((f) => !f)) return null;
    fights.sort((a, b) => a.start - b.start);
    const pieces = fights.flatMap((f) => f.ranges.map(([a, b]) => ({ from: f.start + a * 1000, to: f.start + b * 1000 })));
    return { fights: fights.map(prep), pieces, seconds: pieces.reduce((n, p) => n + (p.to - p.from) / 1000, 0),
      whole: pick.fights.every((f) => !f.mobs) };
  }

  // A fight's rows narrowed to the pick: the swings, mobs and pulls of the picked mobs, and the aggro uses, taunts and
  // early deaths in the picked stretches.
  function prep(f) {
    const d = f.data;
    const mobRow = new Map(d.mobs.map((m) => [m[0], m]));
    return {
      f, d, number: f.number, label: f.label,
      name: (i) => d.names[i] ?? '',
      ms: (at) => f.start + at * 1000,
      pets: new Map(d.pets.map(([pet, owner]) => [pet, owner])),
      classes: new Map(d.tanks.map(([t, c]) => [t, c])),
      mobRow,
      mobs: d.mobs.filter((m) => f.mobIn(m[6])),
      swings: d.swings.filter((s) => f.mobIn(s[0])),
      aggro: d.aggro.filter((a) => f.inside(a[0])),
      taunts: d.taunts.filter((t) => f.inside(t[0])),
      pulls: d.pulls.filter((p) => f.mobIn(mobRow.get(p[2])?.[6] ?? -1)),
      early: d.early.filter((e) => f.inside(e.at)),
      seconds: f.ranges.reduce((n, [a, b]) => n + (b - a), 0),
      // When a mob's stretch (the segment picker's) ends, in seconds after the fight's start; null when it has none.
      mobEnd: (i) => i >= 0 && f.mobs?.[i] ? (parse(f.mobs[i].end) - f.start) / 1000 + 1 : null,
      mobFrom: (i) => i >= 0 && f.mobs?.[i] ? (parse(f.mobs[i].start) - f.start) / 1000 : null
    };
  }

  // ---------- Working it out ----------

  // Every player and pet the mobs swung at, players first, each with their swings by outcome.
  function avoidance(fights) {
    const people = new Map();
    for (const p of fights) {
      for (const [, , defender, outcome, n, damage, biggest] of p.swings) {
        const name = p.name(defender);
        let row = people.get(lower(name));
        if (!row) people.set(lower(name), row = { name, owner: null, swings: 0, n: OUTCOMES.map(() => 0), damage: 0, biggest: 0 });
        if (p.pets.has(defender)) row.owner = p.name(p.pets.get(defender));
        row.swings += n;
        row.n[outcome] += n;
        row.damage += damage;
        row.biggest = Math.max(row.biggest, biggest);
      }
    }
    return [...people.values()].sort((a, b) => (a.owner ? 1 : 0) - (b.owner ? 1 : 0) || b.swings - a.swings || a.name.localeCompare(b.name));
  }

  // The tanks over the pick (a lane each) and per fight (a row each): everyone a picked mob swung at most, and the tank
  // classes' players who used an aggro ability or taunted in the picked time.
  function tanking(fights) {
    const people = new Map();
    const rows = [];
    for (const p of fights) {
      const taken = new Map();
      for (const s of p.swings) taken.set(s[2], (taken.get(s[2]) ?? 0) + s[4]);
      const last = p.f.ranges.length ? p.f.ranges[p.f.ranges.length - 1][1] : p.d.seconds;
      for (const [t, cls] of p.d.tanks) {
        const uses = p.aggro.filter((a) => a[1] === t);
        const taunts = p.taunts.filter((x) => x[1] === t);
        const tanked = p.mobs.filter((m) => m[1] === t);
        if (!uses.length && !taunts.length && !tanked.length) continue;
        const name = p.name(t);
        const pet = p.pets.has(t);
        let person = people.get(lower(name));
        if (!person) people.set(lower(name), person = { name, cls: -1, pet, owner: pet ? p.name(p.pets.get(t)) : null, uses: 0, taunts: 0, swings: 0, ticks: [], bars: [] });
        if (cls >= 0) person.cls = cls;
        person.uses += uses.length;
        person.taunts += taunts.length;
        person.swings += taken.get(t) ?? 0;
        const where = fights.length > 1 ? ` · ${p.label}` : '';
        for (const [at, , spell, key, how] of uses) {
          person.ticks.push({ at: p.ms(at), spell: p.name(spell), cls: key >= 0 ? 'key' : 'ability',
            tip: `${clock(p.ms(at))} ${p.name(spell)}${key >= 0 ? ` (key: ${p.name(key)})` : ''}\n${name} ${HOW[how]}${where}` });
        }
        for (const [at, , mob, improved] of taunts) {
          person.ticks.push({ at: p.ms(at), cls: improved ? 'tk-good' : 'bad',
            tip: `${clock(p.ms(at))} ${improved ? `improved taunt: ${p.name(mob)} is focused on ${name}` : `${name} failed to taunt ${p.name(mob)}`}${where}` });
        }
        for (const m of tanked) {
          const from = p.mobFrom(m[6]), to = p.mobEnd(m[6]);
          if (from === null) continue;
          person.bars.push({ from: p.ms(from), to: p.ms(to), cls: 'tk-tanked',
            tip: `Main tank of ${p.name(m[0])}: ${count(m[2])} of its ${count(m[3])} swings were at ${name}${where}` });
        }

        // The pull: the first swing or hit of the first mob they tanked, else of the first picked mob.
        const pull = tanked.length ? Math.min(...tanked.map((m) => m[4])) : p.mobs.length ? Math.min(...p.mobs.map((m) => m[4])) : p.f.ranges[0]?.[0] ?? 0;
        const ends = tanked.map((m) => p.mobEnd(m[6])).filter((e) => e !== null);
        const end = ends.length ? Math.max(...ends) : last;
        const first = uses.find((a) => a[0] >= pull - LEAD) ?? null;
        const keys = [...new Set(p.d.keys.filter(([c]) => c === cls).map(([, k]) => k))];
        const used = new Set(uses.map((a) => a[3]).filter((k) => k >= 0));
        rows.push({ p, t, name, cls, pet, owner: person.owner, tanked, swings: taken.get(t) ?? 0, pull, first,
          uses: uses.length, rate: p.seconds ? uses.length / (p.seconds / 60) : 0,
          gap: longest(uses.map((a) => a[0]), pull, end, p.f.ranges),
          keys: keys.map((k) => ({ name: p.name(k), used: used.has(k) })),
          failed: taunts.filter((x) => !x[3]).length, improved: taunts.filter((x) => x[3]).length });
      }
    }
    const list = [...people.values()].sort((a, b) => (a.pet ? 1 : 0) - (b.pet ? 1 : 0) || b.swings - a.swings || b.uses - a.uses ||
      a.name.localeCompare(b.name));
    return { people: list, rows };
  }

  // The longest stretch from the pull to the end of their tanking (inside the picked time) without an aggro use, as
  // { from, to, length } seconds after the fight's start; null when there's no such time.
  function longest(times, pull, end, ranges) {
    let best = null;
    for (const [a, b] of ranges) {
      const lo = Math.max(a, pull), hi = Math.min(b, end);
      if (hi <= lo) continue;
      let last = lo;
      for (const t of times) {
        if (t < lo || t >= hi) continue;
        if (!best || t - last > best.length) best = { from: last, to: t, length: t - last };
        last = t;
      }
      if (!best || hi - last > best.length) best = { from: last, to: hi, length: hi - last };
    }
    return best;
  }

  // A mob's hits on others than its main tank, in time order; tanks (the tank classes' players, by their abilities) and
  // pets only when asked for.
  function pulls(fights, all) {
    const rows = [];
    for (const p of fights) {
      for (const [at, last, mob, victim, hits, swings, damage, death, died, firstOn] of p.pulls) {
        const m = p.mobRow.get(mob);
        const tank = p.pets.has(victim) || (p.classes.get(victim) ?? -1) >= 0;
        if (tank && !all) continue;
        rows.push({ p, at, last, mob: p.name(mob), player: p.name(victim), hits, swings, damage, death, died, firstOn,
          tank: p.name(m[1]), pull: m[4], tankFirst: m[5], pet: p.pets.has(victim), owner: p.pets.has(victim) ? p.name(p.pets.get(victim)) : null });
      }
    }
    return rows.sort((a, b) => a.p.ms(a.at) - b.p.ms(b.at));
  }

  // The early deaths, in time order, each with its killer's main tank.
  function early(fights) {
    const rows = [];
    for (const p of fights) {
      for (const e of p.early) {
        const m = e.killer >= 0 ? p.mobRow.get(e.killer) : null;
        const used = new Map();
        for (const [at, spell, aggro] of e.uses) {
          const name = p.name(spell);
          const u = used.get(lower(name)) ?? used.set(lower(name), { name, n: 0, first: at, aggro: !!aggro }).get(lower(name));
          u.n++;
        }
        rows.push({ p, e, who: p.name(e.who), killer: e.killer >= 0 ? p.name(e.killer) : '', tank: m ? p.name(m[1]) : null,
          tankFirst: m ? m[5] : -1, used: [...used.values()] });
      }
    }
    return rows.sort((a, b) => a.p.ms(a.e.at) - b.p.ms(b.e.at));
  }

  // Whether the spell catalog says a spell adds hate: its effect line that does, or '' (none, or no catalog).
  const hates = new Map();
  function hateOf(name) {
    if (!hates.has(name)) hates.set(name, A.describe(name).then((text) => HATE.exec(text ?? '')?.[0] ?? '', () => ''));
    return hates.get(name);
  }

  // ---------- Drawing ----------

  function draw(root, state, got, redraw) {
    const fights = got.fights;
    const many = fights.length > 1;
    const marked = (name) => state.actor && lower(name) === state.actor;
    const people = avoidance(fights);
    const tanks = tanking(fights);
    const pulled = pulls(fights, !!state.all);
    const died = early(fights);
    const swings = people.reduce((n, r) => n + r.swings, 0);
    const hits = people.reduce((n, r) => n + r.n[0], 0);
    const uses = tanks.people.reduce((n, t) => n + t.uses, 0);
    const minutes = got.seconds / 60;

    const top = el('div', { class: 'ac-top tk-top' },
      el('div', {},
        el('h2', {}, 'Tanking'),
        el('p', { class: 'ac-scope' }, `${plural(fights.length, 'fight')} · ${duration(got.seconds)} picked` +
          (got.whole ? '' : ' · only the picked mobs\' stretches'))));
    const stats = el('div', { class: 'ac-stats' },
      stat('Swings at the raid', count(swings), swings ? `${pct(hits, swings)} landed · ${pct(swings - hits, swings)} avoided` : 'none'),
      stat('Aggro abilities', count(uses), `${minutes ? (uses / minutes).toFixed(1) : '0'} a minute · ${plural(tanks.people.length, 'tank')}`),
      stat('Aggro pulls', count(pulled.length), `on ${plural(new Set(pulled.map((r) => lower(r.player))).size, 'player')}`),
      stat('Early deaths', count(died.length), `in the first ${EARLY}s of a pull`));
    const caveat = [
      el('p', { class: 'hint tk-caveat' }, 'EverQuest logs hold no hate numbers and no positions, so this can\'t say who had ' +
        'aggro: only who the mobs swung at and hit, and when the tanks used the abilities that build it.'),
      el('p', { class: 'hint tk-gear' }, 'Gear and other effects that add hate, such as a +aggro mask, don\'t show in the logs.')
    ];

    function stat(label, value, sub) {
      return el('div', { class: 'ac-stat' }, el('div', { class: 'k' }, label), el('div', { class: 'v' }, value), el('div', { class: 's' }, sub));
    }
    function num(text, cls, title) {
      return el('td', { class: `num${cls ? ` ${cls}` : ''}`, title }, text);
    }
    function more(list, key, label) {
      if (list.length <= ROWS || state[key]) return null;
      return el('button', { type: 'button', class: 'more', onclick: () => { state[key] = true; redraw(); } }, `Show all ${count(list.length)} ${label}`);
    }
    function table(cls, heads, list, cells, key, label, attrs) {
      const shown = state[key] ? list : list.slice(0, ROWS);
      return el('div', { class: 'ac-table-box' },
        el('table', { class: `ac-table ${cls}` },
          el('thead', {}, el('tr', {}, heads.filter(Boolean).map(([h, c, title]) => el('th', { class: c, title }, h)))),
          el('tbody', {}, shown.map((row) => el('tr', attrs(row), cells(row).filter((c) => c !== null))))),
        more(list, key, label));
    }
    function link(text, onclick, cls, title) {
      return el('button', { type: 'button', class: `ac-link${cls ? ` ${cls}` : ''}`, onclick, title }, text);
    }
    const open = (detail) => document.dispatchEvent(new CustomEvent('forge:open', { detail }));
    const events = (p, at, actor, target) => open({ tab: 'events', fight: p.number, at: stamp(p.ms(at)), actor, target });
    const abilities = (actor) => open({ tab: 'abilities', actor });
    function deathLink(p, index, text) {
      if (index < 0 || !window.ForgeViews?.deaths?.reveal) return el('span', {}, text);
      return link(text, () => window.ForgeViews.deaths.reveal(p.number, index), 'ac-cross', 'Open this death in the Deaths tab');
    }
    const fightCell = (p) => many ? el('td', { class: 'muted tk-fight', title: p.label }, p.label) : null;
    const fightHead = many ? ['Fight'] : null;

    root.replaceChildren(top, stats, ...caveat, ...swingsAt(), ...aggro(), ...pullList(), ...earlyList(),
      el('p', { class: 'hint ac-foot' }, 'From the merged logs: every melee swing a mob took at the raid and how it ended, every ' +
        'spell begun and ability activated, the taunts the logs show (a failed one or an improved one; a taunt that works shows ' +
        'nothing) and the deaths. A log sees others\' swings and casts only when they\'re nearby.'));
    for (const chip of root.querySelectorAll('.tk-chip[data-check]')) {
      hateOf(chip.dataset.spell).then((line) => {
        if (!line || !chip.isConnected) return;
        chip.classList.add('hate');
        chip.title = `${chip.dataset.spell}\nThe spell data says it adds hate: ${line}`;
        chip.append(el('span', { class: 'tk-hate' }, 'adds hate'));
      });
    }

    function swingsAt() {
      const shown = OUTCOMES.map((o, i) => ({ ...o, i })).filter((o) => people.some((r) => r.n[o.i]));
      const players = people.filter((r) => !r.owner).length;
      return [
        el('h3', {}, 'Swings at the raid'),
        el('p', { class: 'hint' }, `Every melee swing the mobs took at each of the raid (${plural(players, 'player')}` +
          `${people.length > players ? ` and ${plural(people.length - players, 'pet')}, last` : ''}), the most swung at first, ` +
          'and how each ended, with its share of the swings. Rampages, flurries and ripostes count too. Average and biggest ' +
          'are of the hits.'),
        people.length ? table('tk-avoid', [['Name'], ['Swings', 'num'], ...shown.map((o) => [o.name, 'num', o.title]),
          ['Melee damage', 'num'], ['Average hit', 'num'], ['Biggest hit', 'num']], people, (r) => [
          el('td', { class: 'name' }, r.owner ? [r.name, el('span', { class: 'ac-ranks' }, `pet of ${r.owner}`)] : r.name),
          num(count(r.swings), 'strong'),
          ...shown.map((o) => num(r.n[o.i] ? [count(r.n[o.i]), el('span', { class: 'tk-pct' }, pct(r.n[o.i], r.swings))] : '—', r.n[o.i] ? '' : 'muted')),
          num(count(r.damage)), num(r.n[0] ? count(r.damage / r.n[0]) : '—'), num(r.biggest ? count(r.biggest) : '—')
        ], 'allAvoid', 'players and pets', (r) => ({ 'data-actor': r.name, 'data-swings': r.swings, 'data-hits': r.n[0],
          'data-damage': r.damage, 'data-pet': r.owner ? '' : null, class: marked(r.name) ? 'on' : null }))
          : el('p', { class: 'notice' }, 'No mob swung at the raid in the picked time, as far as the logs show.')
      ];
    }

    function aggro() {
      const list = tanks.people;
      const rows = list.map((t) => ({
        label: t.pet ? `${t.name} (pet)` : t.cls >= 0 ? `${t.name} · ${SHORT[t.cls]}` : t.name,
        title: `${t.name}: ${t.pet ? `pet of ${t.owner}` : CLASSES[t.cls] ?? 'class not known'} · ${plural(t.uses, 'aggro ability', 'aggro abilities')}` +
          ` · ${plural(t.taunts, 'taunt')} the logs show · ${plural(t.swings, 'swing')} at them`,
        on: marked(t.name), onclick: t.pet ? null : () => abilities(t.name),
        ticks: t.ticks, bars: t.bars
      }));
      return [
        el('h3', {}, 'Aggro abilities'),
        el('p', { class: 'hint' }, 'A lane per tank: each mob\'s main tank (the one it swung at most) and the warriors, shadow ' +
          'knights and paladins who used an aggro ability. Gold marks a key ability, blue another aggro ability, red a failed ' +
          'taunt, teal an improved one; grey bars are the mobs they main-tanked. Hover a mark for what and when; click a name ' +
          'for all their abilities.'),
        list.length ? lanes({ pieces: got.pieces, rows }) : el('p', { class: 'notice' }, 'Nobody tanked a mob or used an aggro ability in the picked time.'),
        tanks.rows.length ? table('tk-tanks', [fightHead, ['Tank'], ['Mobs tanked', 'num', 'The picked mobs that swung at them most'],
          ['Swings at them', 'num'], ['First aggro ability', 'num', 'After the first swing or hit of the first mob they tanked (or of the fight\'s first mob)'],
          ['Per minute', 'num', 'Aggro abilities a minute over the picked time'],
          ['Longest gap', 'num', 'The longest stretch without an aggro ability, from the pull to the end of the last mob they tanked'],
          ['Key abilities', null, 'Their class\'s key aggro abilities, and whether they used them'],
          ['Taunts', 'num', 'Failed and improved taunts the logs show']], tanks.rows, (r) => [
          fightCell(r.p),
          el('td', { class: 'name' }, r.name, r.pet ? el('span', { class: 'ac-ranks' }, `pet of ${r.owner}`)
            : el('span', { class: 'ac-ranks' }, CLASSES[r.cls] ?? 'class not known')),
          num(r.tanked.length ? count(r.tanked.length) : '—', r.tanked.length ? '' : 'muted', r.tanked.map((m) => r.p.name(m[0])).join(', ') || null),
          num(count(r.swings)),
          r.first ? num(after(r.first[0] - r.pull), '', `${clock(r.p.ms(r.first[0]))} ${r.p.name(r.first[2])}, the pull at ${clock(r.p.ms(r.pull))}`)
            : num('none', r.cls < 0 ? 'muted' : 'bad', 'No aggro ability from the pull on'),
          num(r.rate.toFixed(1)),
          r.gap ? num(duration(r.gap.length), '', `${clock(r.p.ms(r.gap.from))} – ${clock(r.p.ms(r.gap.to))}`) : num('—', 'muted'),
          el('td', { class: 'tk-keys' }, r.cls < 0 ? el('span', { class: 'muted', title: 'Their class isn\'t known: they used none of one class\'s own aggro abilities' }, '—')
            : r.keys.map((k) => el('span', { class: `tk-key ${k.used ? 'yes' : 'no'}`, 'data-spell': k.name, title: k.used ? `Used ${k.name}` : `Didn't use ${k.name}` },
              `${k.used ? '✓' : '✗'} ${k.name}`))),
          num(r.failed || r.improved ? [r.failed ? el('span', { class: 'tk-failed' }, `${count(r.failed)} failed`) : null,
            r.failed && r.improved ? ' · ' : null, r.improved ? `${count(r.improved)} improved` : null] : '—', r.failed || r.improved ? '' : 'muted')
        ], 'allTanks', 'rows', (r) => ({ 'data-fight': r.p.number, 'data-tank': r.name, 'data-uses': r.uses, 'data-first': r.first ? r.first[0] - r.pull : null,
          'data-gap': r.gap?.length ?? null, 'data-keys': r.keys.map((k) => `${k.used ? '+' : '-'}${k.name}`).join('|'), class: marked(r.name) ? 'on' : null })) : null
      ];
    }

    function pullList() {
      const most = new Map();
      for (const r of pulled) {
        const m = most.get(lower(r.player)) ?? most.set(lower(r.player), { name: r.player, n: 0, hits: 0 }).get(lower(r.player));
        m.n++;
        m.hits += r.hits;
      }
      const ranked = [...most.values()].sort((a, b) => b.n - a.n || b.hits - a.hits || a.name.localeCompare(b.name)).slice(0, 5);
      const box = el('input', { type: 'checkbox', class: 'tk-all' });
      box.checked = !!state.all;
      box.addEventListener('change', () => { state.all = box.checked; redraw(); });
      return [
        el('div', { class: 'tk-head' }, el('h3', {}, 'Aggro pulls'),
          el('label', { class: 'ac-check' }, box, 'Include tanks and pets')),
        el('p', { class: 'hint' }, 'A mob\'s melee hits on anyone but its main tank: it likely turned on them, if only for a ' +
          'moment. Rampages, wild rampages, flurries, ripostes and area hits (three or more of the raid in a second) are left ' +
          'out, and hits 6 seconds or less apart are one pull. Against it, when they first hit the mob (their damage shield, ' +
          'which fires when it hits them, doesn\'t count) and when its tank first used an aggro ability, after the mob\'s first ' +
          'swing or hit.'),
        ranked.length ? el('p', { class: 'tk-most' }, el('b', {}, 'Hit most often by a mob on someone else: '),
          ranked.map((m, i) => [i ? ', ' : '', el('span', { class: marked(m.name) ? 'on' : null }, m.name), ` ×${m.n}`])) : null,
        pulled.length ? table('tk-pulls', [fightHead, ['When', null, 'The first hit, and how long after the mob\'s first swing or hit'], ['Player'], ['What the logs show'],
          ['Their first hit', 'num', 'Their first damage to the mob, after its first swing or hit (their damage shield aside)'],
          ['Tank\'s first aggro', 'num', 'Its main tank\'s first aggro ability, after the mob\'s first swing or hit'],
          ['Died', null, 'Whether they died within 20 seconds of the last hit']], pulled, (r) => [
          fightCell(r.p),
          el('td', {}, link(clock(r.p.ms(r.at)), () => events(r.p, r.at, r.mob, r.player), '', 'Show these hits in the Events tab'),
            el('span', { class: 'ac-ranks', title: `${duration(r.at - r.pull)} into its pull` }, after(r.at - r.pull))),
          el('td', { class: 'name' }, r.player, r.owner ? el('span', { class: 'ac-ranks' }, `pet of ${r.owner}`) : null),
          el('td', { class: 'tk-what' }, `took ${plural(r.hits, 'hit')} from `,
            el('span', { class: 'tk-mob', title: `Its main tank: ${r.tank}` }, r.mob),
            el('span', { class: 'ac-ranks' }, `${plural(r.swings, 'swing')} · ${count(r.damage)} damage`)),
          num(r.firstOn >= 0 ? after(r.firstOn - r.pull) : '—', r.firstOn >= 0 ? '' : 'muted'),
          el('td', { class: 'num' }, r.tankFirst >= 0 ? after(r.tankFirst - r.pull) : el('span', { class: 'muted', title: `${r.tank} used no aggro ability on it` }, 'none'),
            r.firstOn >= 0 && r.tankFirst >= 0 && r.firstOn < r.tankFirst
              ? el('span', { class: 'tk-flag', title: `${r.player} hit it before ${r.tank}'s first aggro ability` }, 'they hit first') : null),
          el('td', {}, r.death >= 0 ? deathLink(r.p, r.death, `died ${duration(Math.max(0, r.died - r.last))} later`) : el('span', { class: 'muted' }, '—'))
        ], 'allPulls', 'pulls', (r) => ({ 'data-fight': r.p.number, 'data-at': r.at, 'data-mob': r.mob, 'data-player': r.player, 'data-hits': r.hits,
          'data-died': r.death >= 0 ? r.death : null, class: marked(r.player) ? 'on' : null }))
          : el('p', { class: 'notice' }, state.all ? 'No mob hit anyone but its main tank in the picked time, as far as the logs show.'
            : 'No mob hit anyone but its main tank, the tanks and the pets in the picked time, as far as the logs show.')
      ];
    }

    function earlyList() {
      return [
        el('h3', {}, 'Early deaths'),
        el('p', { class: 'hint' }, `The raid's players who died ${EARLY} seconds or less after a fight's start, or after their ` +
          'killer\'s first swing or hit (a mob pulled later in a long fight), with what they did from a little before it: when ' +
          'they first hit a mob, the hits they took from mobs tanked by someone else, and the spells and abilities they used. ' +
          'Gold ones are on the tanks\' aggro list; "adds hate" is by the game\'s spell data.'),
        died.length ? table('tk-early', [fightHead, ['When', null, 'The death, and how long after the killer\'s first swing or hit (or the fight\'s start)'],
          ['Player'], ['Killer'], ['First hit', 'num', 'Their first damage to a mob, after the killer\'s first swing or hit (or the fight\'s start), their damage shield aside'],
          ['Tank\'s first aggro', 'num', 'The killer\'s main tank\'s first aggro ability, after the same start'],
          ['Hits taken', 'num', 'Hits from mobs tanked by someone else (rampages, flurries and area hits aside)'],
          ['Used', null, 'Their spells and abilities from a little before the start']], died, (r) => [
          fightCell(r.p),
          el('td', {}, link(clock(r.p.ms(r.e.at)), () => events(r.p, Math.max(0, r.e.pull - LEAD), r.who), '', 'Show the lead-up in the Events tab'),
            el('span', { class: 'ac-ranks', title: r.e.pull ? `${duration(r.e.at - r.e.pull)} after ${r.killer}'s first swing or hit at ${clock(r.p.ms(r.e.pull))}`
              : `${duration(r.e.at)} into the fight` }, after(r.e.at - r.e.pull))),
          el('td', { class: 'name' }, deathLink(r.p, r.e.death, r.who)),
          el('td', { class: 'name' }, r.killer ? el('span', { class: 'tk-mob', title: r.tank ? `Its main tank: ${r.tank}` : null }, r.killer)
            : el('span', { class: 'muted' }, 'not named')),
          num(r.e.firstDamage >= 0 ? after(r.e.firstDamage - r.e.pull) : 'none', r.e.firstDamage >= 0 ? '' : 'muted',
            r.e.firstOn >= 0 ? `First hit ${r.killer} at ${after(r.e.firstOn - r.e.pull)}` : null),
          el('td', { class: 'num' }, r.tank === r.who ? el('span', { class: 'muted', title: `${r.who} was ${r.killer}'s main tank` }, 'their own')
            : r.tankFirst >= 0 ? after(r.tankFirst - r.e.pull)
              : el('span', { class: 'muted', title: r.tank ? `${r.tank} used no aggro ability on ${r.killer}` : null }, r.tank ? 'none' : '—'),
            r.tank !== r.who && r.e.firstDamage >= 0 && r.tankFirst >= 0 && r.e.firstDamage < r.tankFirst
              ? el('span', { class: 'tk-flag', title: `${r.who} hit a mob before ${r.tank}'s first aggro ability on ${r.killer}` }, 'they hit first') : null),
          num(r.e.hits ? count(r.e.hits) : '—', r.e.hits ? '' : 'muted'),
          el('td', { class: 'tk-used' }, r.used.length ? r.used.map((u) => el('span', { class: `tk-chip${u.aggro ? ' aggro' : ''}`, 'data-spell': u.name,
            'data-check': u.aggro ? null : '', title: u.aggro ? `${u.name}\nOn the tanks' aggro list` : null }, u.n > 1 ? `${u.name} ×${u.n}` : u.name))
            : el('span', { class: 'muted' }, 'nothing the logs show'))
        ], 'allEarly', 'deaths', (r) => ({ 'data-fight': r.p.number, 'data-death': r.e.death, 'data-who': r.who, class: marked(r.who) ? 'on' : null }))
          : el('p', { class: 'notice' }, 'Nobody in the raid died early in the picked time.')
      ];
    }
  }

  // ---------- The view ----------

  // As ForgeActions.view, on this tab's data: draws whenever the pick changes while the view is in sight.
  let root = null, call = null, visible = false, token = 0, dirty = true, watch = null;
  const state = {};
  const title = 'Tanking';
  const loading = (text) => root.replaceChildren(el('h2', {}, title), el('p', { class: 'ac-loading' }, text));

  async function render() {
    if (!root || !visible) return;
    dirty = false;
    const mine = ++token;
    const segments = window.ForgeViews?.segments;
    const pick = segments?.breakdown?.();
    if (!pick && segments?.ready && !segments.ready()) {
      // The picker is still loading; its first pick ('forge:segments-pick') draws this.
      dirty = true;
      loading('Waiting for the fight picker…');
      return;
    }
    if (!pick || !pick.fights.length) {
      // A raid page built before this tab: say so rather than wait for a pick.
      const stored = call ? await Promise.resolve(call('tanking', { number: 1 })).then((d) => d !== null, () => true) : true;
      if (mine !== token) return;
      root.replaceChildren(el('h2', {}, title), el('p', { class: 'notice' }, stored
        ? 'Pick one or more fights in the fight picker above to see them here.' : OLD));
      return;
    }
    loading('Reading the fights…');
    let got;
    try {
      got = await load(pick);
    } catch (error) {
      if (mine !== token) return;
      root.replaceChildren(el('h2', {}, title), el('p', { class: 'notice error' }, `${title} couldn't be loaded: ${error.message || error}`));
      return;
    }
    if (mine !== token) return;
    if (!got) {
      root.replaceChildren(el('h2', {}, title), el('p', { class: 'notice' }, OLD));
      return;
    }
    try {
      draw(root, state, got, redraw);
    } catch (error) {
      console.error(error);
      root.replaceChildren(el('h2', {}, title), el('p', { class: 'notice error' }, `${title} couldn't be drawn: ${error.message || error}`));
    }
  }
  function redraw() {
    dirty = true;
    render();
  }
  const onPick = () => { dirty = true; if (visible) render(); };
  document.addEventListener('forge:segments-pick', onPick);
  document.addEventListener('forge:segments-ready', (event) => { if (!event.detail?.ok) onPick(); });
  document.addEventListener('forge:open', (event) => {
    const d = event.detail;
    if (d?.tab !== 'tanking') return;
    state.actor = d.actor ? lower(d.actor) : null;
    visible = !!root && !!call;
    redraw();
    requestAnimationFrame(() => {
      const box = root?.getBoundingClientRect();
      if (box && !root.hidden && (box.bottom < 0 || box.top > window.innerHeight)) root.scrollIntoView({ block: 'start' });
    });
  });

  function show(engineCall) {
    call = engineCall;
    root = document.querySelector('[data-view="tanking"]');
    if (!root) return;
    root.hidden = false;
    dirty = true;
    watch?.disconnect();
    watch = new IntersectionObserver((entries) => {
      visible = entries.some((e) => e.isIntersecting);
      if (visible && dirty) render();
    });
    watch.observe(root);
    loading('Waiting for the fight picker…');
  }
  function clear() {
    token++;
    watch?.disconnect();
    watch = null;
    visible = false;
    call = null;
    for (const key of Object.keys(state)) delete state[key];
    if (root) {
      root.hidden = true;
      root.replaceChildren();
    }
    A.untip();
  }

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { tanking: { show, clear } });
})();
