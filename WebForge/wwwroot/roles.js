// EQ Log Forge page: what a player could do better, on the Abilities tab (abilities.js), under a player's abilities and
// when comparing players. From each picked fight's actions (actions.js), breakdown (breakdown.js) and roles data (cast
// times, the raid's side and who each healer healed: Core/RaidRoles.cs through Bridge.Roles.cs, or a shared raid's
// roles-N.json).
// - Spell value: each spell or ability a player used in the picked time, with the damage it did to mobs (its damage over time
//   and the procs named after it too; ranks count as one, as SpellBook.Family has them), per use and per cast second (the
//   game's cast time; instant ones have none), its share of their damage (their pets' included; what landed on raiders,
//   themselves too, is a row of its own), beside the median of the other players of their class (as classes.js has it)
//   who used it. One that lands for less than half their average per cast second is marked, without judging: it may be a
//   debuff, aggro or utility, which its description (spells.js) tells; one that does almost no damage (a swarm pet spell's
//   token hit) isn't. EQ logs don't record mana, so nothing here is per mana.
// - What most other players of their class used and they didn't, with what it did for those who used it.
// - Healing, for healers (a Cleric, Druid or Shaman, or anyone who healed others for more than the damage they did and for
//   at least 1% of the raid's healing of others), over the whole of the picked fights: who they healed (the main tanks, the
//   raiders mobs hit most in melee, against everyone else), healing by spell (casts, heal per cast, overheal %), the cure
//   spells they cast, and how busy they were: casts a minute and the longest stretch without one.
// Compare adds each player's damage per use of every spell, and the healers' figures side by side.
//
//   ForgeViews.roles.player(actor, ctx) / compare(players, ctx): an element filled in once the figures are worked out
//   (data-state working, done, old or error); ctx: { got (actions.js load), sum (abilities.js sum), pick, state, redraw }.
//   ForgeViews.roles.model(ctx): { promise, result } of the pick's figures.
(function () {
  'use strict';

  const { el, count, plural, duration, clock } = window.ForgeActions;
  const lower = (s) => s.toLowerCase();
  const entry = (map, key, make) => {
    let a = map.get(key);
    if (!a) map.set(key, a = make());
    return a;
  };
  // "Shield Topple Rk. III" -> "Shield Topple" (SpellBook.Family); "Abundant Healing VII" -> "Abundant Healing" (SpellTable.Base).
  const familyOf = (name) => /^(.+) Rk\.\s*([IVX]+)\s*$/.exec(name)?.[1] ?? name;
  const baseOf = (name) => name.replace(/( [IVXLC]+)+$/, '') || name;
  const HEALERS = new Set(['CLR', 'DRU', 'SHM']);
  const HEALED = 0.01;     // the share of the raid's healing of others another class heals others for, to count as a healer
  const TANKS = 3;         // main tanks at most
  const TANK_HITS = 20;    // the melee hits a main tank took at least, and at least a third of the most any raider took
  const LOW = 0.5;         // a spell is marked when it lands for less than this share of the player's average per cast second,
  const TOKEN = 0.01;      // but not when it's below this share: a token hit, as a swarm pet's spell does
  const TARGETS = 10;      // heal targets before "Show all"
  const MISSING = 12;      // spells most others used before "Show all"
  const CURES = /^(Decrease (Poison|Disease|Curse|Corruption) Counter|Dispel Detrimental)/;
  const HEALS = /^Increase Current HP/;
  const OLD = 'This raid was merged before spell value and healing were worked out. They will appear after the next merge, ' +
    'for example when someone adds a log.';

  const compact = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M`
    : n >= 1e4 ? `${(n / 1e3).toFixed(1)}K` : count(n);
  const percent = (part, whole) => whole > 0 ? `${(part / whole * 100).toFixed(1)}%` : '—';
  const castTime = (ms) => ms === 0 ? 'instant' : ms > 0 ? `${+(ms / 1000).toFixed(2)}s` : '—';
  const rate = (n) => n === null ? '—' : n.toFixed(1);
  const median = (list) => {
    if (!list.length) return null;
    const s = [...list].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const many = (c) => `${c.name}s`;
  const overhealOf = (x) => x.known ? x.overheal / Math.max(1, x.amount + x.overheal) : null;
  const rankOf = (f) => f.ranks.has(f.name) ? f.name : [...f.ranks][0];

  // The row a damage or healing line goes with among a player's own spells (by lower-case family): its family, else the
  // longest of theirs it's named after ("Peace of the Disciple Strike" after Peace of the Disciple), else the longest whose
  // name without its numerals it starts with ("Infusion of Thunder Shock II" after Infusion of Thunder II); null when it's
  // none of theirs (a proc, an item, an alternate ability).
  function match(name, rows) {
    const f = lower(familyOf(name));
    if (rows.has(f)) return rows.get(f);
    let best = null, length = 0;
    for (const [key, row] of rows) {
      if (key.length > length && f.startsWith(`${key} `)) { best = row; length = key.length; }
    }
    if (best) return best;
    const b = lower(baseOf(familyOf(name)));
    for (const row of rows.values()) {
      const stem = lower(baseOf(row.name));
      if (stem.length > length && (b === stem || b.startsWith(`${stem} `))) { best = row; length = stem.length; }
    }
    return best;
  }

  // ---------- The pick's figures ----------

  const rolesLoaded = new WeakMap();   // the merge's segment data -> Map(fight number -> Promise of its roles data)
  function roles(call, key, number) {
    if (!rolesLoaded.has(key)) rolesLoaded.set(key, new Map());
    const fights = rolesLoaded.get(key);
    if (!fights.has(number)) {
      fights.set(number, Promise.resolve(call('roles', { number })).catch((error) => {
        fights.delete(number);
        throw error;
      }));
    }
    return fights.get(number);
  }

  let models = new WeakMap();   // the merge's segment data -> Map(the pick -> { promise, result })
  // A raid dump's classes came or went (classes.js): work the figures out again, with them.
  document.addEventListener('forge:classes', () => { models = new WeakMap(); });
  function model(ctx) {
    const pick = ctx?.pick;
    if (!pick?.key || !pick.fights?.length || !ctx.got || !ctx.sum) return null;
    if (!models.has(pick.key)) models.set(pick.key, new Map());
    const all = models.get(pick.key);
    const id = pick.fights.map((f) => `${f.number}:${f.mobs ? f.mobs.join('.') : '*'}`).join(',');
    let m = all.get(id);
    if (!m) {
      m = { result: undefined };
      m.promise = build(ctx).then((result) => (m.result = result), (error) => {
        all.delete(id);
        throw error;
      });
      all.set(id, m);
    }
    return m;
  }

  async function build({ pick, got, sum }) {
    const breakdown = window.ForgeViews?.breakdown;
    const [data, dealt, healed] = await Promise.all([
      Promise.all(pick.fights.map((f) => roles(pick.call, pick.key, f.number))),
      breakdown ? breakdown.totals({ call: pick.call, key: pick.key, fights: pick.fights }) : null,
      // Healing (and the hits that tell the tanks) over the whole fights, even when only some mobs are picked.
      breakdown && !got.whole ? breakdown.totals({ call: pick.call, key: pick.key, fights: pick.fights.map((f) => ({ number: f.number, mobs: null })) }) : null
    ]);
    if (!dealt || data.some((d) => !d)) return { old: true };
    const whole = healed ?? dealt;
    const told = window.ForgeClasses?.of?.(pick);
    if (told) await told.promise;
    const guesses = told ? told.result ?? new Map() : null;

    const raid = new Set();
    const casts = new Map();   // lower family -> cast time in ms (0 instant, -1 unknown)
    const heals = new Map();   // lower healer -> Map(lower target -> { name, amount, heals, overheal, known })
    let raidHealing = 0;       // everyone's healing of others
    for (const d of data) {
      for (const i of d.raid) raid.add(lower(d.names[i]));
      for (const [f, ms] of d.casts) if (!casts.has(lower(d.names[f]))) casts.set(lower(d.names[f]), ms);
      for (const [h, t, amount, n, overheal, known] of d.heals) {
        const to = entry(entry(heals, lower(d.names[h]), () => new Map()), lower(d.names[t]),
          () => ({ name: d.names[t], amount: 0, heals: 0, overheal: 0, known: 0 }));
        to.amount += amount;
        to.heals += n;
        to.overheal += overheal;
        to.known += known;
        if (h !== t) raidHealing += amount;
      }
    }
    const owners = new Map([...whole.owners, ...dealt.owners]);

    // Main tanks: the raiders (not pets) the mobs hit most in melee over the whole fights.
    const hit = [];
    for (const [key, a] of whole.actors) {
      if (!raid.has(key) || owners.has(key)) continue;
      let hits = 0;
      for (const [source, s] of a.taken) {
        if (raid.has(source)) continue;
        for (const x of s.abilities.values()) if (x.kind === 0) hits += x.hits;
      }
      if (hits) hit.push({ key, name: a.name, hits });
    }
    hit.sort((a, b) => b.hits - a.hits || a.name.localeCompare(b.name));
    const least = Math.max(TANK_HITS, (hit[0]?.hits ?? 0) / 3);
    const tanks = hit.slice(0, TANKS).filter((t) => t.hits >= least);
    const tankKeys = new Set(tanks.map((t) => t.key));

    // Every raider's uses over the whole fights (the Abilities table has the picked stretches'), and their deaths.
    const uses = new Map();
    const deaths = new Map();
    for (const f of got.fights) {
      const d = f.data;
      const ours = new Set(d.raid);
      const family = new Map(d.spells.map((s) => [s[0], s[1]]));
      for (const [at, a, s] of d.uses) {
        if (!ours.has(a) || !d.names[a]) continue;
        const who = entry(uses, lower(d.names[a]), () => ({ name: d.names[a], count: 0, families: new Map(), fights: new Map() }));
        who.count++;
        entry(who.fights, f.number, () => []).push(at);
        if (s < 0) continue;
        const name = d.names[family.get(s) ?? s];
        const mine = entry(who.families, lower(name), () => ({ name, ranks: new Set(), count: 0 }));
        mine.count++;
        mine.ranks.add(d.names[s]);
      }
      for (const [at, who] of d.deaths) entry(entry(deaths, lower(d.names[who]), () => new Map()), f.number, () => []).push(at);
    }

    const classOf = (key) => guesses ? guesses.get(key) ?? null : null;
    const memo = new Map();
    const once = (id, make) => {
      if (!memo.has(id)) memo.set(id, make());
      return memo.get(id);
    };
    // The other raiders of a player's class in the picked time: null when their class isn't told.
    const mates = (key) => {
      const c = classOf(key);
      if (!c) return null;
      return [...sum.actors.values()].filter((o) => o.ours && lower(o.name) !== key && !owners.has(lower(o.name)) && classOf(lower(o.name))?.code === c.code)
        .map((o) => lower(o.name));
    };

    // A player's damage over the pick by spell, with the rest (melee, damage shields, procs, pets, and what they did to
    // themselves or other raiders: Cannibalization, a recourse) apart.
    function value(key) {
      return once(`value|${key}`, () => {
        const rows = new Map();
        for (const [k, f] of sum.actors.get(key)?.spells ?? []) {
          if (f.count) rows.set(k, { key: k, name: f.name, spell: rankOf(f), uses: f.count, ms: casts.get(k) ?? -1, damage: 0, hits: 0, parts: new Set() });
        }
        const friendly = new Map();   // 'kind|lower ability' -> what of it landed on raiders
        for (const r of raid) {
          for (const [k, x] of dealt.actors.get(r)?.taken.get(key)?.abilities ?? []) {
            const f = entry(friendly, k, () => ({ amount: 0, hits: 0 }));
            f.amount += x.amount;
            f.hits += x.hits;
          }
        }
        const rest = new Map();
        const add = (kind, x, amount, hits) => {
          const id = x.kind === 0 ? 'melee' : x.kind === 3 ? 'shield' : `|${lower(x.name)}`;
          const s = entry(rest, kind === 'melee' || kind === 'shield' ? kind : `${kind}${id}`, () => ({
            name: x.kind === 0 ? 'Melee' : x.kind === 3 ? 'Damage shield' : x.name || 'Spell (no name)',
            kind, spell: (x.kind === 1 || x.kind === 2) && !!x.name, damage: 0, hits: 0, parts: new Set()
          }));
          s.damage += amount;
          s.hits += hits;
          s.parts.add(x.name);
        };
        let total = 0;
        for (const [k, x] of dealt.actors.get(key)?.dealt ?? []) {
          total += x.amount;
          const own = friendly.get(k) ?? { amount: 0, hits: 0 };
          if (own.amount || own.hits) add('raid', x, own.amount, own.hits);
          const amount = x.amount - own.amount, hits = x.hits - own.hits;
          if (!amount && !hits) continue;
          const row = x.kind === 1 || x.kind === 2 ? match(x.name, rows) : null;
          if (row) {
            row.damage += amount;
            row.hits += hits;
            if (lower(familyOf(x.name)) !== row.key) row.parts.add(x.name);
            continue;
          }
          add(x.kind === 0 ? 'melee' : x.kind === 3 ? 'shield' : 'other', x, amount, hits);
        }
        for (const [pet, owner] of dealt.owners) {
          if (lower(owner) !== key || !dealt.actors.has(pet)) continue;
          const p = dealt.actors.get(pet);
          let damage = 0, hits = 0;
          for (const x of p.dealt.values()) {
            damage += x.amount;
            hits += x.hits;
          }
          if (!damage) continue;
          total += damage;
          rest.set(`pet|${pet}`, { name: p.name, kind: 'pet', damage, hits, parts: new Set() });
        }
        const list = [...rows.values()];
        const damaging = list.filter((r) => r.damage > 0).sort((a, b) => b.damage - a.damage || a.name.localeCompare(b.name));
        let seconds = 0, timed = 0;
        for (const r of damaging) {
          if (r.ms <= 0) continue;
          seconds += r.uses * r.ms / 1000;
          timed += r.damage;
        }
        const average = seconds > 0 ? timed / seconds : null;
        for (const r of damaging) {
          r.perUse = r.damage / r.uses;
          r.perSecond = r.ms > 0 ? r.damage / (r.uses * r.ms / 1000) : null;
          // Under half their average, but not a token hit (a swarm pet's spell does 1 damage): that's not what it's for.
          r.low = average !== null && r.ms > 0 && r.uses >= 2 && r.perSecond < average * LOW && r.perSecond >= average * TOKEN;
        }
        return {
          rows, damaging, total, average,
          quiet: list.filter((r) => !r.damage).sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name)),
          rest: [...rest.values()].sort((a, b) => b.damage - a.damage || a.name.localeCompare(b.name))
        };
      });
    }

    // A player's healing over the whole fights: by target and by spell, and how busy they were.
    function healing(key) {
      return once(`healing|${key}`, () => {
        const u = uses.get(key);
        const rows = new Map();
        for (const [k, f] of u?.families ?? []) {
          rows.set(k, { key: k, name: f.name, spell: rankOf(f), casts: f.count, ms: casts.get(k) ?? -1, amount: 0, hits: 0, overheal: 0, known: 0 });
        }
        const rest = new Map();
        const all = { amount: 0, hits: 0, overheal: 0, known: 0 };
        const add = (to, x) => {
          to.amount += x.amount;
          to.hits += x.hits;
          to.overheal += x.overheal;
          to.known += x.known;
        };
        for (const x of whole.actors.get(key)?.healing.values() ?? []) {
          add(all, x);
          const row = x.name ? match(x.name, rows) : null;
          add(row ?? entry(rest, x.name ? lower(x.name) : '', () => ({ name: x.name ?? '(no spell named)', named: !!x.name, amount: 0, hits: 0, overheal: 0, known: 0 })), x);
        }
        const targets = [...(heals.get(key) ?? new Map())].map(([k, t]) => ({ ...t, key: k, tank: tankKeys.has(k) }))
          .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
        const toTanks = targets.filter((t) => t.tank).reduce((n, t) => n + t.amount, 0);
        const others = targets.filter((t) => t.key !== key).reduce((n, t) => n + t.amount, 0);
        let damage = 0;
        for (const x of whole.actors.get(key)?.dealt.values() ?? []) damage += x.amount;

        // Busy: the fights they cast in, and in those the longest stretch without a cast, from the fight's start to its end;
        // dead isn't idle, so a death ends a stretch and the next starts at their next cast.
        let active = 0, cast = 0, gap = null;
        for (const f of got.fights) {
          const times = u?.fights.get(f.number);
          if (!times?.length) continue;
          active += f.data.seconds;
          cast += times.length;
          const died = deaths.get(key)?.get(f.number) ?? [];
          const events = [...times.map((at) => [at, 0]), ...died.map((at) => [at, 1])].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
          let from = 0;
          const stretch = (to, end) => {
            if (from !== null && (!gap || to - from > gap.seconds)) gap = { seconds: to - from, number: f.number, label: f.label, start: f.start, from, to, end };
          };
          for (const [at, dead] of events) {
            stretch(at, dead ? 'died' : null);
            from = dead ? null : at;
          }
          stretch(f.data.seconds, 'end');
        }
        return {
          all, targets, toTanks, others, damage,
          // A healer by class, or by healing others for more than the damage they did and for a real share of the raid's.
          healer: HEALERS.has(classOf(key)?.code) || others > damage && others >= HEALED * raidHealing,
          spells: [...rows.values()].filter((r) => r.amount > 0 || r.hits > 0).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name)),
          rest: [...rest.values()].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name)),
          casts: cast, active, perMinute: active > 0 ? cast / (active / 60) : null, gap
        };
      });
    }

    // The cure spells a player cast over the whole fights, from the spell catalog; null when there's none to ask.
    function cures(key) {
      return once(`cures|${key}`, () => {
        const ask = window.ForgeSpells?.describe;
        if (!ask) return Promise.resolve(null);
        const list = [...(uses.get(key)?.families.values() ?? [])];
        return Promise.all(list.map((f) => Promise.resolve().then(() => ask(rankOf(f))).catch(() => null))).then((told) => list.flatMap((f, i) => {
          const effects = told[i]?.beneficial ? told[i].effects ?? [] : [];
          const cured = effects.filter((e) => CURES.test(e));
          if (!cured.length) return [];
          const what = [...new Set(cured.map((e) => /^Dispel/.test(e) ? 'dispels' : lower(/^Decrease (\w+)/.exec(e)[1])))];
          return [{ name: f.name, spell: rankOf(f), casts: f.count, what, heals: effects.some((e) => HEALS.test(e)) }];
        }).sort((a, b) => b.casts - a.casts || a.name.localeCompare(b.name)));
      });
    }

    // Everything a player's view shows, the cure spells looked up: { promise, result }.
    function player(key) {
      return once(`player|${key}`, () => {
        const p = { result: undefined };
        const h = healing(key);
        p.promise = (h.healer ? cures(key) : Promise.resolve(null)).then((cured) => (p.result = { value: value(key), healing: h, cures: cured }));
        return p;
      });
    }

    return { old: false, tanks, tankKeys, raid, casts, owners, classOf, mates, value, healing, cures, player, whole: got.whole,
      fights: got.fights.length };
  }

  // ---------- Drawing ----------

  const num = (text, cls, attrs) => el('td', { class: `num${cls ? ` ${cls}` : ''}`, ...attrs }, text);
  // The role views use their own class names and attributes (rl-more, rl-stat, rl-cmp-all, data-who), not the Abilities
  // tab's (more, ac-stat, ac-cmp-all, data-player), which its checks read across the whole tab.
  const more = (list, limit, state, key, label, redraw) => list.length <= limit || state[key] ? null
    : el('button', { type: 'button', class: 'rl-more', onclick: () => { state[key] = true; redraw(); } }, `Show all ${count(list.length)} ${label}`);
  const table = (cls, heads, rows, attrs = {}) => el('div', { class: 'ac-table-box' },
    el('table', { class: `ac-table ${cls}`, ...attrs },
      el('thead', {}, el('tr', {}, heads.map((h, i) => h instanceof Node ? h : el('th', { class: i ? 'num' : null }, h)))),
      el('tbody', {}, rows)));
  const spellName = (name, spell) => el('span', { 'data-spell': spell ?? name }, name);
  const loading = (text) => el('p', { class: 'ac-loading' }, text);

  function paint(box, state, children) {
    box.dataset.state = state;
    box.replaceChildren(...[children].flat(Infinity).filter(Boolean));
    return box;
  }

  // Shows what's worked out in box: now if it's ready, else once it is.
  function fill(box, ctx, draw) {
    const m = model(ctx);
    if (!m) return paint(box, 'none', []);
    const fail = (error) => {
      console.error(error);
      paint(box, 'error', el('p', { class: 'notice error' }, `Spell value and healing couldn't be worked out: ${error?.message || error}`));
    };
    const show = (built) => {
      if (built.old) return paint(box, 'old', el('p', { class: 'notice rl-old' }, OLD));
      try {
        draw(built);
      } catch (error) {
        fail(error);
      }
    };
    if (m.result !== undefined) show(m.result);
    else {
      paint(box, 'working', loading('Working out spell value and healing…'));
      m.promise.then(show, fail);
    }
    return box;
  }

  // Under a player's abilities.
  function player(a, ctx) {
    if (!a?.ours) return null;
    const key = lower(a.name);
    const box = el('div', { class: 'rl-box', 'data-player': a.name, 'data-state': 'working' });
    return fill(box, ctx, (built) => {
      if (built.owners.has(key)) return paint(box, 'none', []);
      const p = built.player(key);
      const draw = () => paint(box, 'done', drawPlayer(a, p.result, built, ctx));
      if (p.result !== undefined) return draw();
      paint(box, 'working', loading('Looking up their spells…'));
      p.promise.then(draw, (error) => paint(box, 'error', el('p', { class: 'notice error' }, `Spell value couldn't be worked out: ${error?.message || error}`)));
    });
  }

  function drawPlayer(a, { value, healing, cures }, built, ctx) {
    const key = lower(a.name);
    const c = built.classOf(key);
    const others = built.mates(key);
    const parts = [valueSection(a, value, c, others, built, ctx), missingSection(a, c, others, built, ctx)];
    if (healing.healer) parts.unshift(healSection(a, healing, cures, c, others, built, ctx));
    return parts;
  }

  // ---------- Spell value ----------

  function valueSection(a, v, c, others, built, ctx) {
    const mates = c && others?.length ? others : null;
    const theirs = mates ? mates.map((k) => ({ key: k, spells: ctx.sum.actors.get(k)?.spells, value: built.value(k) })) : [];
    const rows = v.damaging.map((r) => {
      const users = theirs.filter((o) => o.spells?.get(r.key)?.count > 0);
      const perUse = users.map((o) => o.value.rows.get(r.key)).filter((x) => x && x.damage > 0).map((x) => x.damage / x.uses);
      return { r, users: users.length, uses: median(users.map((o) => o.spells.get(r.key).count)), perUse: median(perUse), perUsers: perUse.length };
    });
    const heads = ['Spell or ability', 'Uses', 'Cast time', 'Damage', 'Share', 'Per use', 'Per cast second'];
    if (mates) {
      heads.push(el('th', { class: 'num', title: `The median of the other ${many(c)} in the picked time who used it; hover a figure for how many did` }, `${many(c)}: uses`),
        el('th', { class: 'num', title: `The median damage per use of the other ${many(c)} who used it` }, `${many(c)}: per use`));
    }
    const lowText = (r) => `Lands for ${count(r.perSecond)} per cast second, less than half ${a.name}'s average of ${count(v.average)} ` +
      'per cast second over their damage spells with a cast time. It may be there for something else (a debuff, aggro, utility): ' +
      'hover its name for what it does.';
    const spellRows = rows.map(({ r, users, uses, perUse, perUsers }) => ({ damage: r.damage, node: el('tr', {
      'data-family': r.name, 'data-uses': r.uses, 'data-cast': r.ms, 'data-damage': r.damage, 'data-low': r.low ? 1 : 0,
      'data-others': users, 'data-median-uses': uses ?? '', 'data-median-per-use': perUse === null ? '' : Math.round(perUse), class: r.low ? 'rl-low' : null
    },
    el('td', { class: 'name' }, spellName(r.name, r.spell),
      r.parts.size ? el('span', { class: 'rl-note', title: [...r.parts].join('\n') }, `+ ${[...r.parts].length === 1 ? [...r.parts][0] : `${r.parts.size} more`}`) : null,
      r.low ? el('span', { class: 'rl-flag', title: lowText(r) }, 'under half their average') : null),
    num(count(r.uses)), num(castTime(r.ms), r.ms < 0 ? 'muted' : ''), num(count(r.damage), 'strong'), num(percent(r.damage, v.total)),
    num(count(r.perUse)), num(r.perSecond === null ? '—' : count(r.perSecond), r.low ? 'rl-low-cell' : ''),
    mates ? [
      num(uses === null ? '—' : count(uses), users ? '' : 'muted', { title: users ? `${users} of the ${plural(mates.length, `other ${c.name}`)} used it` : `No other ${c.name} used it` }),
      num(perUse === null ? '—' : count(perUse), perUse === null ? 'muted' : '', { title: perUse === null ? null : `Over ${plural(perUsers, c.name)} it did damage for` })
    ] : null) }));
    const NOTE = { melee: 'melee', shield: 'damage shield', pet: 'their pet', other: 'proc or effect, not cast', raid: 'on raiders, not mobs' };
    const restRows = v.rest.map((s) => ({ damage: s.damage, node: el('tr', { 'data-source': s.name, 'data-kind': s.kind, 'data-damage': s.damage, class: 'rl-other' },
      el('td', { class: 'name' }, s.spell ? spellName(s.name) : el('span', {}, s.name),
        el('span', { class: 'rl-note', title: s.kind === 'melee' ? [...s.parts].join(', ') : null }, NOTE[s.kind])),
      num('—', 'muted'), num('—', 'muted'), num(count(s.damage)), num(percent(s.damage, v.total)), num('—', 'muted'), num('—', 'muted'),
      mates ? [num('', 'muted'), num('', 'muted')] : null) }));
    const all = [...spellRows, ...restRows].sort((x, y) => y.damage - x.damage).map((x) => x.node);
    const marked = v.damaging.some((r) => r.low);
    return el('section', { class: 'rl-value-box' },
      el('h3', {}, 'Spell value'),
      el('p', { class: 'hint' }, `What each spell or ability ${a.name} used in the picked time did: its hits, its damage over time and ` +
        'the procs named after it (ranks count as one). Per cast second is its damage over the time spent casting it, from the ' +
        'game\'s spell files; instant ones have none. The logs don\'t show mana, so nothing here is per mana.' +
        (mates ? ` The ${c.name} columns are the medians of the other ${many(c)} who used it.` : '')),
      v.total ? [
        el('p', { class: 'rl-sum' }, `${compact(v.total)} damage${v.rest.some((s) => s.kind === 'pet') ? ', their pets\' included' : ''}` +
          (v.average !== null ? ` · ${count(v.average)} per cast second on average over their damage spells with a cast time` : '')),
        table('rl-value', heads, all, { 'data-player': a.name, 'data-damage': v.total, 'data-average': v.average === null ? '' : Math.round(v.average) }),
        marked ? el('p', { class: 'hint rl-low-hint' }, el('span', { class: 'rl-flag' }, 'under half their average'),
          ` lands for less than half ${a.name}'s average per cast second. It may be worth it for something else: a debuff, aggro ` +
          'or utility. Hover a name for what it does. One that does almost no damage (a pet spell\'s token hit) isn\'t marked.') : null
      ] : el('p', { class: 'notice rl-none' }, `${a.name} did no damage in the picked time, as far as the logs show.`),
      v.quiet.length ? el('p', { class: 'rl-also' }, el('span', { class: 'rl-k' }, v.total ? 'Also used, with no damage to mobs seen: ' : 'Used: '),
        v.quiet.map((r, i) => [i ? ', ' : null, el('span', { class: 'rl-also-item', 'data-family': r.name, 'data-uses': r.uses },
          spellName(r.name, r.spell), ` ×${count(r.uses)}`)])) : null);
  }

  // ---------- What most others of their class used ----------

  function missingSection(a, c, others, built, ctx) {
    const title = c ? `Used by most other ${many(c)}, not by ${a.name}` : 'Used by others of their class';
    const say = (text) => el('section', { class: 'rl-missing-box' }, el('h3', {}, title), el('p', { class: 'hint rl-none' }, text));
    if (!window.ForgeSpells?.describe) return say('There\'s no spell catalog here to tell classes by.');
    if (!c) return say(`${a.name}'s class couldn't be told from the spells they cast, so there's no one to compare with.`);
    if (!others.length) return say(`No other ${c.name} used anything in the picked time.`);
    const mine = ctx.sum.actors.get(lower(a.name))?.spells ?? new Map();
    const need = Math.floor(others.length / 2) + 1;
    const tally = new Map();
    for (const k of others) {
      for (const [fk, f] of ctx.sum.actors.get(k)?.spells ?? []) {
        if (!f.count || mine.get(fk)?.count) continue;
        entry(tally, fk, () => ({ key: fk, name: f.name, spell: rankOf(f), users: [] })).users.push({ key: k, uses: f.count });
      }
    }
    const list = [...tally.values()].filter((t) => t.users.length >= need).map((t) => {
      const damage = t.users.map((u) => built.value(u.key).rows.get(t.key)).filter((r) => r && r.damage > 0).map((r) => r.damage / r.uses);
      const heal = t.users.map((u) => built.healing(u.key)).map((h) => h.spells.find((r) => r.key === t.key))
        .filter((r) => r && r.amount > 0 && r.casts > 0).map((r) => r.amount / r.casts);
      return { ...t, uses: median(t.users.map((u) => u.uses)), damage: median(damage), heal: median(heal) };
    }).sort((x, y) => y.users.length - x.users.length || y.uses - x.uses || x.name.localeCompare(y.name));
    if (!list.length) return say(`There's nothing most of the ${plural(others.length, `other ${c.name}`)} used in the picked time that ${a.name} didn't.`);
    const shown = ctx.state.rlMissing ? list : list.slice(0, MISSING);
    return el('section', { class: 'rl-missing-box' },
      el('h3', {}, title),
      el('p', { class: 'hint' }, `What more than half of the ${plural(others.length, `other ${c.name}`)} in the picked time used and ${a.name} ` +
        'didn\'t, with what it did for them: the medians of those who used it. It may not suit every fight or every character; hover a ' +
        'name for what it does.'),
      table('rl-missing', ['Spell or ability', 'Used by', 'Their uses', 'Damage per use', 'Healing per cast'], shown.map((t) => el('tr', {
        'data-family': t.name, 'data-users': t.users.length, 'data-median-uses': t.uses,
        'data-median-damage': t.damage === null ? '' : Math.round(t.damage), 'data-median-heal': t.heal === null ? '' : Math.round(t.heal)
      },
      el('td', { class: 'name' }, spellName(t.name, t.spell)),
      num(`${t.users.length} of ${others.length}`, '', { title: t.users.map((u) => ctx.sum.actors.get(u.key)?.name ?? u.key).join(', ') }),
      num(count(t.uses)),
      t.damage === null && t.heal === null ? el('td', { class: 'muted rl-nothing', colspan: 2 }, 'no damage or healing seen') : [
        num(t.damage === null ? '—' : count(t.damage), t.damage === null ? 'muted' : ''), num(t.heal === null ? '—' : count(t.heal), t.heal === null ? 'muted' : '')
      ])), { 'data-class': c.name, 'data-others': others.length }),
      more(list, MISSING, ctx.state, 'rlMissing', 'spells and abilities', ctx.redraw));
  }

  // ---------- Healing ----------

  function where(gap) {
    const at = (s) => clock(gap.start + s * 1000);
    return `${gap.label}, ${at(gap.from)} – ${at(gap.to)}${gap.end === 'died' ? ', when they died' : gap.end === 'end' ? ', to the fight\'s end' : ''}`;
  }

  function healSection(a, h, cures, c, others, built, ctx) {
    const key = lower(a.name);
    const mates = c && others?.length ? others.map((k) => built.healing(k)).filter((x) => x.all.amount > 0) : [];
    const mid = (pick, show) => {
      const m = median(mates.map(pick).filter((x) => x !== null));
      return m === null ? null : `${many(c)}' median ${show(m)}`;
    };
    const stat = (label, value, sub, attrs) => el('div', { class: 'rl-stat', ...attrs },
      el('div', { class: 'k' }, label), el('div', { class: 'v' }, value), el('div', { class: 's', title: sub }, sub ?? ''));
    const overheal = overhealOf(h.all);
    const tanks = built.tanks;
    const share = (x) => x.all.amount > 0 ? x.toTanks / x.all.amount : null;
    const fights = el('span', {}, built.fights === 1 ? 'the picked fight' : `the ${built.fights} picked fights`);
    const stats = el('div', {
      class: 'rl-stats rl-heal', 'data-player': a.name, 'data-healing': h.all.amount, 'data-hits': h.all.hits, 'data-overheal': h.all.overheal,
      'data-known': h.all.known, 'data-tanks': tanks.map((t) => t.name).join(','), 'data-to-tanks': h.toTanks, 'data-casts': h.casts,
      'data-active': h.active, 'data-gap': h.gap ? h.gap.seconds : '', 'data-gap-fight': h.gap ? h.gap.number : '', 'data-gap-from': h.gap ? h.gap.from : ''
    },
    stat('Healing', compact(h.all.amount), mid((x) => x.all.amount, compact) ?? plural(h.all.hits, 'heal'), { title: `${count(h.all.amount)} healing in ${plural(h.all.hits, 'heal')}` }),
    stat('To main tanks', h.all.amount ? percent(h.toTanks, h.all.amount) : '—', mid(share, (m) => `${(m * 100).toFixed(1)}%`) ??
      (tanks.length ? tanks.map((t) => t.name).join(', ') : 'no main tank told')),
    stat('Overheal', overheal === null ? '—' : `${(overheal * 100).toFixed(1)}%`, mid((x) => overhealOf(x.all), (m) => `${(m * 100).toFixed(1)}%`) ??
      (h.all.known < h.all.hits ? `over ${count(h.all.known)} of ${plural(h.all.hits, 'heal')}` : 'of what the heals could have healed')),
    stat('Casts a minute', rate(h.perMinute), mid((x) => x.perMinute, rate) ?? `${plural(h.casts, 'cast')} in ${duration(h.active)}`),
    stat('Longest without a cast', h.gap ? duration(h.gap.seconds) : '—', h.gap ? where(h.gap) : 'no casts seen'));

    const targets = ctx.state.rlTargets ? h.targets : h.targets.slice(0, TARGETS);
    const rest = h.all.amount - h.toTanks;
    const spellRows = h.spells.map((r) => ({ amount: r.amount, node: el('tr', {
      'data-family': r.name, 'data-casts': r.casts, 'data-cast': r.ms, 'data-healing': r.amount, 'data-hits': r.hits, 'data-overheal': r.overheal, 'data-known': r.known
    },
    el('td', { class: 'name' }, spellName(r.name, r.spell)), num(count(r.casts)), num(castTime(r.ms), r.ms < 0 ? 'muted' : ''),
    num(count(r.amount), 'strong'), num(percent(r.amount, h.all.amount)), num(count(r.hits)), num(count(r.amount / r.casts)),
    num(r.known ? percent(r.overheal, r.amount + r.overheal) : '—', r.known ? '' : 'muted'),
    num(r.ms > 0 ? count(r.amount / (r.casts * r.ms / 1000)) : '—', r.ms > 0 ? '' : 'muted')) }));
    const restRows = h.rest.map((s) => ({ amount: s.amount, node: el('tr', {
      'data-source': s.name, 'data-healing': s.amount, 'data-hits': s.hits, 'data-overheal': s.overheal, 'data-known': s.known, class: 'rl-other'
    },
    el('td', { class: 'name' }, s.named ? spellName(s.name) : el('span', {}, s.name), el('span', { class: 'rl-note' }, 'proc or effect, not cast')),
    num('—', 'muted'), num('—', 'muted'), num(count(s.amount)), num(percent(s.amount, h.all.amount)), num(count(s.hits)), num('—', 'muted'),
    num(s.known ? percent(s.overheal, s.amount + s.overheal) : '—', s.known ? '' : 'muted'), num('—', 'muted')) }));

    return el('section', { class: 'rl-heal-box' },
      el('h3', {}, 'Healing'),
      el('p', { class: 'hint' }, `${a.name}'s healing over the whole of `, fights, built.whole ? '' : ' (healing isn\'t split by mob, so it counts ' +
        'the whole fights)', '. The main tanks are the raiders the mobs hit most in melee: ', tanks.length
        ? tanks.map((t, i) => [i ? ', ' : '', el('b', { 'data-tank': t.name, title: `${count(t.hits)} melee hits taken` }, t.name)]) : 'none stood out', '. ' +
        'Casts count every spell begun and ability activated, over the fights they cast in; a death ends a stretch without a cast. ' +
        'A log sees other players\' casts only when they\'re nearby.'),
      stats,
      el('h4', {}, 'Who they healed'),
      el('p', { class: 'rl-split', 'data-tanks-amount': h.toTanks, 'data-rest-amount': rest },
        el('span', {}, el('b', {}, 'Main tanks '), `${compact(h.toTanks)} (${percent(h.toTanks, h.all.amount)})`),
        el('span', {}, el('b', {}, 'Everyone else '), `${compact(rest)} (${percent(rest, h.all.amount)})`)),
      table('rl-targets', ['Target', 'Healing', 'Share', 'Heals', 'Overheal %'], targets.map((t) => el('tr', {
        'data-target': t.name, 'data-healing': t.amount, 'data-heals': t.heals, 'data-overheal': t.overheal, 'data-known': t.known, 'data-tank': t.tank ? 1 : 0
      },
      el('td', { class: 'name' }, t.name, t.key === key ? el('span', { class: 'rl-note' }, 'themselves') : null,
        t.tank ? el('span', { class: 'rl-tank', title: 'One of the raiders the mobs hit most in melee' }, 'main tank') : null),
      num(count(t.amount), 'strong'), num(percent(t.amount, h.all.amount)), num(count(t.heals)),
      num(t.known ? percent(t.overheal, t.amount + t.overheal) : '—', t.known ? '' : 'muted')))),
      more(h.targets, TARGETS, ctx.state, 'rlTargets', 'targets', ctx.redraw),
      el('h4', {}, 'Healing by spell'),
      el('p', { class: 'hint' }, 'Per cast is the healing over the times it was cast; overheal % is what the heals could have healed beyond ' +
        'what they did, over the heals whose log line said. Procs, items and abilities with no cast seen are apart.'),
      table('rl-heals', ['Spell or ability', 'Casts', 'Cast time', 'Healing', 'Share', 'Heals', 'Per cast', 'Overheal %', 'Per cast second'],
        [...spellRows, ...restRows].sort((x, y) => y.amount - x.amount).map((x) => x.node), { 'data-player': a.name }),
      el('h4', {}, 'Cures'),
      cures === null ? el('p', { class: 'hint rl-none' }, 'There\'s no spell catalog here to tell cure spells by.')
        : !cures.length ? el('p', { class: 'hint rl-none rl-no-cures' }, 'No cure spells cast, as far as the logs show.')
          : table('rl-cures', ['Cure spell', 'Casts', 'Removes'], cures.map((x) => el('tr', { 'data-family': x.name, 'data-casts': x.casts },
            el('td', { class: 'name' }, spellName(x.name, x.spell), x.heals ? el('span', { class: 'rl-note' }, 'heals too') : null),
            num(count(x.casts)), el('td', { class: 'muted' }, x.what.map((w) => w === 'dispels' ? 'detrimental effects (a chance)' : `${w} counters`).join(', '))))));
  }

  // ---------- Compare ----------

  function compare(players, ctx) {
    const list = players.filter((p) => p?.ours);
    if (list.length < 2) return null;
    const box = el('div', { class: 'rl-box rl-cmp', 'data-state': 'working' });
    return fill(box, ctx, (built) => {
      const shown = list.filter((p) => !built.owners.has(lower(p.name)));
      if (shown.length < 2) return paint(box, 'none', []);
      paint(box, 'done', drawCompare(shown, built));
    });
  }

  function drawCompare(players, built) {
    const values = players.map((p) => built.value(lower(p.name)));
    const rows = new Map();
    values.forEach((v, i) => {
      for (const r of v.damaging) {
        const row = entry(rows, r.key, () => ({ name: r.name, spell: r.spell, by: new Map(), total: 0 }));
        row.by.set(i, r);
        row.total += r.damage;
      }
    });
    const order = [...rows.values()].sort((a, b) => b.by.size - a.by.size || b.total - a.total || a.name.localeCompare(b.name));
    // A heading row of its own for each table (a node can't be in two).
    const heads = (first) => [first, ...players.map((p) => el('th', { class: 'num', 'data-who': p.name }, p.name))];
    const damage = order.length ? [
      el('h3', {}, 'Damage by spell'),
      el('p', { class: 'hint' }, 'Each one\'s damage per use of every spell or ability that did damage (its damage over time and procs named ' +
        'after it too), over the picked time; hover for the uses and per cast second. The most per use in a row is in bold.'),
      table('rl-cmp-value', heads('Spell or ability'), [
        el('tr', { class: 'rl-cmp-all' }, el('td', { class: 'name strong' }, 'All damage'),
          values.map((v, i) => num(compact(v.total), 'strong', { 'data-who': players[i].name, 'data-damage': v.total, title: `${players[i].name}: ${count(v.total)} damage` }))),
        ...order.map((row) => {
          const best = row.by.size > 1 ? Math.max(...[...row.by.values()].map((r) => r.perUse)) : null;
          return el('tr', { 'data-family': row.name, 'data-users': row.by.size },
            el('td', { class: 'name' }, spellName(row.name, row.spell)),
            players.map((p, i) => {
              const r = row.by.get(i);
              return r ? num(count(r.perUse), r.perUse === best ? 'strong' : '', {
                'data-who': p.name, 'data-damage': r.damage, 'data-uses': r.uses,
                title: `${p.name}: ${plural(r.uses, 'use')}, ${count(r.damage)} damage` + (r.perSecond === null ? '' : `, ${count(r.perSecond)} per cast second`)
              }) : num('—', 'muted', { 'data-who': p.name, 'data-damage': 0, 'data-uses': 0, title: `${p.name} did no damage with it` });
            }));
        })
      ])
    ] : [];
    const heals = players.map((p) => built.healing(lower(p.name)));
    const healing = heals.some((h) => h.healer) ? [
      el('h3', {}, 'Healing'),
      el('p', { class: 'hint' }, 'Over the whole of the picked fights. Main tanks are the raiders the mobs hit most in melee' +
        (built.tanks.length ? ` (${built.tanks.map((t) => t.name).join(', ')})` : '') + '; casts a minute and the longest stretch without a ' +
        'cast are over the fights each one cast in.'),
      table('rl-cmp-heal', heads(''), [
        ['Healing', 'healing', (h) => h.all.amount, (h) => compact(h.all.amount)],
        ['To main tanks', 'tanks', (h) => h.toTanks, (h) => h.all.amount ? percent(h.toTanks, h.all.amount) : '—'],
        ['Overheal', 'overheal', (h) => h.all.overheal, (h) => overhealOf(h.all) === null ? '—' : percent(h.all.overheal, h.all.amount + h.all.overheal)],
        ['Casts a minute', 'casts', (h) => h.casts, (h) => rate(h.perMinute)],
        ['Longest without a cast', 'gap', (h) => h.gap ? h.gap.seconds : '', (h) => h.gap ? duration(h.gap.seconds) : '—']
      ].map(([label, id, raw, text]) => el('tr', { 'data-row': id },
        el('td', { class: 'name' }, label),
        heals.map((h, i) => num(text(h), h.all.amount || id === 'casts' || id === 'gap' ? '' : 'muted', {
          'data-who': players[i].name, 'data-value': raw(h), title: id === 'gap' && h.gap ? where(h.gap) : null
        })))))
    ] : [];
    return [...damage, ...healing];
  }

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { roles: { player, compare, model } });
})();
