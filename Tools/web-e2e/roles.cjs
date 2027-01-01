// The Abilities tab's spell value, "used by most others of their class" and healing views (WebForge/wwwroot/roles.js),
// and the Class column of the Damage Done, Healing and Damage Taken tables (classes.js, meters.js): the end-to-end checks,
// run by forge.cjs (the merge page) and raidpages.cjs (a shared raid page, from the stored roles-N.json):
// - checkData: every fight's roles data (Core/RaidRoles.cs) must be well formed: its raid among the actions' raid, one
//   cast time per spell family (the same in every fight), the families those the raid used, and each healer's heals by
//   target adding up, in amount, heals, overheal and heals with a known overheal, to their healing in the breakdown;
// - checkViews: with the whole raid picked, each player's spell value (uses, cast times, damage, the marks, their class's
//   medians), what most others of their class used and they didn't, and a healer's figures (by target, by spell, cures,
//   casts a minute, the longest stretch without a cast) must be, exactly, what the fights' actions, breakdowns and roles
//   data give, worked out again here on their own (install); so must Compare's, for the class with the most damage and
//   for the top healers. Each value table must add up to the player's damage, its spells and the "also used" ones be
//   the abilities table's, and healing by target and by spell each add up to the healing;
// - checkClasses: each table by player must have a Class column giving each row the class Compare has (a pet its owner's,
//   a mob none), marked inferred, and a row of classes counting their players; each class picked must narrow the table,
//   its total and the graph's lines to that class's rows (the players Compare lists for it) and be in the address;
//   sorting by class must sort by class, then amount; a raid dump's class (ForgeClasses.known) must win over the guess,
//   marked "from raid dump", and forgetting it bring the guess back;
// - checkOld: a raid page stored before the roles data was kept must say so under a player's abilities;
// - checkSample: a constructed raid with a stub spell catalog, every figure worked out by hand (below).
// Screenshots: roles-value.png, roles-missing.png, roles-healer.png, roles-compare.png, meter-class.png and
// meter-class-sort.png, at 1280 and 1920 wide (roles-value-1920.png and so on), and roles-sample-value.png,
// roles-sample-healer.png and roles-sample-compare.png.
const path = require('path');
const { showView, showPicker } = require('./views.cjs');

const VIEW = '[data-view="abilities"]';
const S = (rows) => rows.map((r) => r.map(String));

// The first difference between what the page shows (got) and what it should (want), or null.
function diff(where, got, want) {
  if (Array.isArray(want)) {
    if (!Array.isArray(got)) return `${where}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`;
    for (let i = 0; i < Math.max(got.length, want.length); i++) {
      const at = `${where}[${i}${Array.isArray(want[i] ?? got[i]) ? ` ${(want[i] ?? got[i])[0]}` : ''}]`;
      if (i >= got.length) return `${at}: missing, ${JSON.stringify(want[i])} wanted`;
      if (i >= want.length) return `${at}: ${JSON.stringify(got[i])} too many`;
      const d = diff(at, got[i], want[i]);
      if (d) return d;
    }
    return null;
  }
  if (want && typeof want === 'object') {
    if (!got || typeof got !== 'object') return `${where}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`;
    for (const key of new Set([...Object.keys(want), ...Object.keys(got)])) {
      const d = diff(`${where}.${key}`, got[key], want[key]);
      if (d) return d;
    }
    return null;
  }
  return got === want ? null : `${where}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`;
}

async function shoot(locator, name, folder) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await locator.screenshot({ path: path.join(folder, `${name}.png`) });
}

// Clicks every "Show all" on the Abilities tab (the lanes and the abilities; what most others used and the heal targets,
// whose buttons are rl-more), each drawing the view again, so the tables are whole.
async function showAll(page) {
  for (let i = 0; i < 10; i++) {
    const more = page.locator(`${VIEW} button.more, ${VIEW} button.rl-more`);
    if (!await more.count()) return;
    const button = await more.first().elementHandle();
    await button.click();
    await page.waitForFunction((b) => !b.isConnected, button, { timeout: 10000 }).catch(() => {});
    await page.waitForFunction(() => !document.querySelector('[data-view="abilities"] .ac-loading'), null, { timeout: 30000 }).catch(() => {});
  }
}

// The whole raid picked, every mob.
async function wholePick(page) {
  await showPicker(page);
  await page.locator('.seg [data-chip="all"]').first().click();
  await page.evaluate(() => window.ForgeViews.segments.expand(false));
  await page.waitForFunction(() => {
    const s = window.ForgeViews.segments;
    const pick = s.breakdown?.(), data = s.data?.();
    return !!pick && !!data && pick.fights.length === data.fights.length && pick.fights.every((f) => !f.mobs);
  }, null, { timeout: 30000 });
}

// Every fight's roles data, for its shape and against the fight's actions and breakdown.
async function checkData(page) {
  return page.evaluate(async () => {
    const out = [];
    const lower = (s) => (s ?? '').toLowerCase();
    const seg = window.ForgeViews.segments.data();
    const { call } = window.ForgeViews.segments.breakdown();
    const times = new Map();   // lower family -> its cast time, the same in every fight
    let bytes = 0, largest = 0, fights = 0, heals = 0;
    for (const f of seg.fights) {
      const bad = (what) => out.push(`fight ${f.number}: ${what}`);
      const [d, a, b] = await Promise.all(['roles', 'actions', 'breakdown'].map((command) => call(command, { number: f.number })));
      if (!d) { bad('no roles data'); continue; }
      fights++;
      const size = JSON.stringify(d).length;
      bytes += size;
      largest = Math.max(largest, size);
      if (d.number !== f.number) bad(`numbered ${d.number}`);
      if (!a || !b) { bad('no actions or breakdown to check it against'); continue; }
      if (d.start !== a.start || d.seconds !== a.seconds) bad(`from ${d.start} for ${d.seconds}s, the actions from ${a.start} for ${a.seconds}s`);
      const name = (i) => Number.isInteger(i) && i >= 0 && i < d.names.length && typeof d.names[i] === 'string';
      if (!d.raid.every((i, n) => name(i) && (!n || d.raid[n - 1] < i))) bad(`the raid isn't names in order: ${JSON.stringify(d.raid.slice(0, 20))}`);
      const theirs = new Set(a.raid.map((i) => lower(a.names[i])));
      const outside = d.raid.map((i) => d.names[i]).filter((n) => !theirs.has(lower(n)));
      if (outside.length) bad(`${outside.slice(0, 5).join(', ')} in the raid, not in the actions' raid`);

      const families = new Set();
      for (const row of d.casts) {
        if (row.length !== 2 || !name(row[0]) || !Number.isInteger(row[1]) || row[1] < -1) { bad(`cast row ${JSON.stringify(row)}`); break; }
        const k = lower(d.names[row[0]]);
        if (families.has(k)) bad(`${d.names[row[0]]} has two cast times`);
        families.add(k);
        if (times.has(k) && times.get(k) !== row[1]) bad(`${d.names[row[0]]} takes ${row[1]} ms to cast, ${times.get(k)} ms in another fight`);
        times.set(k, row[1]);
      }
      const ours = new Set(a.raid);
      const family = new Map(a.spells.map((s) => [s[0], s[1]]));
      const used = new Set(a.uses.filter(([, who, s]) => s >= 0 && ours.has(who)).map(([, , s]) => lower(a.names[family.get(s) ?? s])));
      const unused = [...families].filter((k) => !used.has(k)), untimed = [...used].filter((k) => !families.has(k));
      if (unused.length || untimed.length) bad(`cast times for ${unused.slice(0, 5).join(', ') || 'nothing'} not used, none for ${untimed.slice(0, 5).join(', ') || 'nothing'} used`);

      const raid = new Set(d.raid);
      const mine = new Map();   // lower healer -> [amount, heals, overheal, known] over their targets
      d.heals.forEach((row, i) => {
        const [h, t, amount, n, overheal, known] = row;
        if (row.length !== 6 || !row.every(Number.isInteger) || !name(h) || !name(t) || !raid.has(h) || amount < 0 || n < 1 || overheal < 0 ||
          known < 0 || known > n) bad(`heal row ${JSON.stringify(row)}`);
        else if (i && d.heals[i - 1][2] < amount) bad(`heal rows aren't by amount: ${JSON.stringify(row)}`);
        const sum = mine.get(lower(d.names[h])) ?? [0, 0, 0, 0];
        [amount, n, overheal, known].forEach((x, j) => { sum[j] += x; });
        mine.set(lower(d.names[h]), sum);
        heals++;
      });
      const raiders = new Set(d.raid.map((i) => lower(d.names[i])));
      const theirHealing = new Map();
      for (const [healer, , , amount, hits, , , overheal = 0, known = 0] of b.healing) {
        const k = lower(b.names[healer]);
        if (!raiders.has(k)) continue;
        const sum = theirHealing.get(k) ?? [0, 0, 0, 0];
        [amount, hits, overheal, known].forEach((x, j) => { sum[j] += x; });
        theirHealing.set(k, sum);
      }
      for (const k of new Set([...mine.keys(), ...theirHealing.keys()])) {
        const x = (mine.get(k) ?? [0, 0, 0, 0]).join('/'), y = (theirHealing.get(k) ?? [0, 0, 0, 0]).join('/');
        if (x !== y) bad(`${k}'s heals add up to ${x} (amount/heals/overheal/known), their breakdown healing to ${y}`);
      }
      if (out.length > 20) break;
    }
    return { problems: out.slice(0, 20), fights, heals, bytes, largest };
  });
}

// What the views should show with the whole raid picked, worked out here on its own from the fights' actions, breakdowns
// and roles data (with the page's classes and spell catalog, which actions.cjs checks): window.__rolesCheck. Run again
// when the classes, the catalog or the merge change.
async function install() {
  const lower = (s) => (s ?? '').toLowerCase();
  const entry = (map, key, make) => {
    let a = map.get(key);
    if (!a) map.set(key, a = make());
    return a;
  };
  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const plural = (n, one) => `${count(n)} ${n === 1 ? one : `${one}s`}`;
  const duration = (s) => {
    s = Math.round(s);
    return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${pad(s % 60)}s` : `${Math.floor(s / 3600)}h ${pad(Math.floor(s / 60) % 60)}m`;
  };
  const clock = (ms) => new Date(ms).toISOString().slice(11, 19);
  const compact = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}K` : count(n);
  const percent = (part, whole) => whole > 0 ? `${(part / whole * 100).toFixed(1)}%` : '—';
  const tenths = (n) => n === null ? '—' : n.toFixed(1);
  const median = (list) => {
    if (!list.length) return null;
    const s = [...list].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  const strings = (rows) => rows.map((r) => r.map(String));
  const family = (name) => /^(.+) Rk\.\s*([IVX]+)\s*$/.exec(name)?.[1] ?? name;
  const numeralless = (name) => name.replace(/( [IVXLC]+)+$/, '') || name;
  const asked = (f) => f.ranks.has(f.name) ? f.name : [...f.ranks][0];

  const segments = window.ForgeViews.segments;
  const pick = segments.breakdown();
  const numbers = pick.fights.map((f) => f.number);
  const get = (command) => Promise.all(numbers.map((number) => pick.call(command, { number })));
  const [acts, downs, data] = await Promise.all([get('actions'), get('breakdown'), get('roles')]);
  if (acts.some((d) => !d) || downs.some((d) => !d) || data.some((d) => !d)) {
    window.__rolesCheck = { old: true };
    return { old: true };
  }
  const told = window.ForgeClasses?.of?.(pick);
  if (told) await told.promise;
  const guesses = told ? told.result ?? new Map() : null;
  const classOf = (key) => guesses?.get(key) ?? null;
  const catalog = !!window.ForgeSpells?.describe;

  // The fights in time order, as the Abilities tab has them.
  const fights = numbers.map((number, i) => {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(acts[i].start);
    return { number, label: pick.labels?.[number] ?? `Fight ${number}`, data: acts[i], start: Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) };
  }).sort((a, b) => a.start - b.start);

  // Every actor's uses by spell family (the Abilities tab's): lower name -> { name, ours, spells: lower family -> { name, count, ranks } }.
  const actors = new Map();
  for (const f of fights) {
    const d = f.data;
    const ours = new Set(d.raid);
    const families = new Map(d.spells.map((s) => [s[0], s[1]]));
    const actor = (a) => entry(actors, lower(d.names[a] || '(no name)'), () => ({ name: d.names[a] || '(no name)', ours: ours.has(a), spells: new Map() }));
    const spell = (s) => s < 0 ? ['(unnamed)', '(unnamed)'] : [d.names[families.get(s) ?? s], d.names[s]];
    for (const [, a, s] of d.uses) {
      const [name, rank] = spell(s);
      const mine = entry(actor(a).spells, lower(name), () => ({ name, count: 0, ranks: new Set() }));
      mine.count++;
      mine.ranks.add(rank);
    }
    for (const [, a, s] of d.interrupts) {
      const who = actor(a);
      if (s < 0) continue;
      const [name, rank] = spell(s);
      entry(who.spells, lower(name), () => ({ name, count: 0, ranks: new Set([rank]) }));
    }
  }

  // The breakdowns' sums: lower name -> { name, dealt: 'kind|lower ability' -> { kind, name, amount, hits },
  // taken: lower source -> { name, abilities: the same }, healing: 'kind|lower spell' -> { name, amount, hits, overheal, known } }.
  const sums = new Map();
  const owners = new Map();   // lower pet -> its owner
  const person = (name) => entry(sums, lower(name), () => ({ name, dealt: new Map(), taken: new Map(), healing: new Map() }));
  const more = (x, amount, hits) => {
    x.amount += amount;
    x.hits += hits;
  };
  for (const b of downs) {
    const n = b.names;
    for (const [pet, owner] of b.pets) owners.set(lower(n[pet]), n[owner]);
    for (const [, by, to, kind, ability, amount, hits] of b.damage) {
      const key = `${kind}|${lower(n[ability])}`;
      more(entry(person(n[by]).dealt, key, () => ({ kind, name: n[ability], amount: 0, hits: 0 })), amount, hits);
      const from = entry(person(n[to]).taken, lower(n[by]), () => ({ name: n[by], abilities: new Map() }));
      more(entry(from.abilities, key, () => ({ kind, name: n[ability], amount: 0, hits: 0 })), amount, hits);
    }
    for (const [healer, kind, spell, amount, hits, , , overheal = 0, known = 0] of b.healing) {
      const name = spell < 0 ? null : n[spell];
      const x = entry(person(n[healer]).healing, `${kind}|${name === null ? '' : lower(name)}`, () => ({ name, amount: 0, hits: 0, overheal: 0, known: 0 }));
      more(x, amount, hits);
      x.overheal += overheal;
      x.known += known;
    }
  }

  // The roles data: the raid, cast times and who healed whom.
  const raid = new Set();
  const casts = new Map();
  const heals = new Map();   // lower healer -> lower target -> { name, amount, heals, overheal, known }
  let raidHealing = 0;
  for (const d of data) {
    for (const i of d.raid) raid.add(lower(d.names[i]));
    for (const [f, ms] of d.casts) if (!casts.has(lower(d.names[f]))) casts.set(lower(d.names[f]), ms);
    for (const [h, t, amount, n, overheal, known] of d.heals) {
      const to = entry(entry(heals, lower(d.names[h]), () => new Map()), lower(d.names[t]), () => ({ name: d.names[t], amount: 0, heals: 0, overheal: 0, known: 0 }));
      to.amount += amount;
      to.heals += n;
      to.overheal += overheal;
      to.known += known;
      if (h !== t) raidHealing += amount;
    }
  }

  // The main tanks: the (at most three) raiders, not pets, the mobs hit most in melee, with at least 20 hits and a third of the top's.
  const hit = [];
  for (const [key, a] of sums) {
    if (!raid.has(key) || owners.has(key)) continue;
    let hits = 0;
    for (const [source, s] of a.taken) if (!raid.has(source)) for (const x of s.abilities.values()) if (x.kind === 0) hits += x.hits;
    if (hits) hit.push({ key, name: a.name, hits });
  }
  hit.sort((a, b) => b.hits - a.hits || a.name.localeCompare(b.name));
  const tanks = hit.slice(0, 3).filter((t) => t.hits >= Math.max(20, hit[0].hits / 3));
  const tankKeys = new Set(tanks.map((t) => t.key));

  // The raiders' uses (every one, for casts a minute; by family, for cures) and deaths, fight by fight.
  const uses = new Map();
  const deaths = new Map();
  for (const f of fights) {
    const d = f.data;
    const ours = new Set(d.raid);
    const families = new Map(d.spells.map((s) => [s[0], s[1]]));
    for (const [at, a, s] of d.uses) {
      if (!ours.has(a) || !d.names[a]) continue;
      const who = entry(uses, lower(d.names[a]), () => ({ families: new Map(), fights: new Map() }));
      entry(who.fights, f.number, () => []).push(at);
      if (s < 0) continue;
      const name = d.names[families.get(s) ?? s];
      const mine = entry(who.families, lower(name), () => ({ name, count: 0, ranks: new Set() }));
      mine.count++;
      mine.ranks.add(d.names[s]);
    }
    for (const [at, who] of d.deaths) entry(entry(deaths, lower(d.names[who]), () => new Map()), f.number, () => []).push(at);
  }

  const players = [...actors.values()].filter((a) => a.ours && !owners.has(lower(a.name)));
  const mates = (key) => classOf(key) ? players.filter((o) => lower(o.name) !== key && classOf(lower(o.name))?.code === classOf(key).code)
    .map((o) => lower(o.name)) : null;

  // The row a damage or heal line goes with among a player's own (by lower family): its family, else the longest of theirs
  // it's named after, else the longest whose name without numerals its own starts with.
  const match = (name, rows) => {
    const f = lower(family(name));
    if (rows.has(f)) return rows.get(f);
    let best = null, length = 0;
    for (const [key, row] of rows) if (key.length > length && f.startsWith(`${key} `)) [best, length] = [row, key.length];
    if (best) return best;
    const b = lower(numeralless(family(name)));
    for (const row of rows.values()) {
      const stem = lower(numeralless(row.name));
      if (stem.length > length && (b === stem || b.startsWith(`${stem} `))) [best, length] = [row, stem.length];
    }
    return best;
  };
  const memo = new Map();
  const once = (id, make) => {
    if (!memo.has(id)) memo.set(id, make());
    return memo.get(id);
  };

  // A player's damage to mobs by their spells, the rest (melee, damage shields, procs, pets, what landed on raiders) apart.
  const value = (key) => once(`value|${key}`, () => {
    const rows = new Map();
    for (const [k, f] of actors.get(key)?.spells ?? []) if (f.count) rows.set(k, { key: k, name: f.name, uses: f.count, ms: casts.get(k) ?? -1, damage: 0, parts: new Set() });
    const onRaiders = new Map();
    for (const r of raid) {
      for (const [k, x] of sums.get(r)?.taken.get(key)?.abilities ?? []) more(entry(onRaiders, k, () => ({ amount: 0, hits: 0 })), x.amount, x.hits);
    }
    const rest = new Map();
    const apart = (kind, x, amount) => {
      const id = `${kind}#${x.kind === 0 ? 'M' : x.kind === 3 ? 'S' : `|${lower(x.name)}`}`;
      entry(rest, id, () => ({ name: x.kind === 0 ? 'Melee' : x.kind === 3 ? 'Damage shield' : x.name || 'Spell (no name)', kind, damage: 0 })).damage += amount;
    };
    let total = 0;
    for (const [k, x] of sums.get(key)?.dealt ?? []) {
      total += x.amount;
      const own = onRaiders.get(k) ?? { amount: 0, hits: 0 };
      if (own.amount || own.hits) apart('raid', x, own.amount);
      if (x.amount === own.amount && x.hits === own.hits) continue;
      const row = x.kind === 1 || x.kind === 2 ? match(x.name, rows) : null;
      if (row) {
        row.damage += x.amount - own.amount;
        if (lower(family(x.name)) !== row.key) row.parts.add(x.name);
      } else apart(x.kind === 0 ? 'melee' : x.kind === 3 ? 'shield' : 'other', x, x.amount - own.amount);
    }
    for (const [pet, owner] of owners) {
      if (lower(owner) !== key || !sums.has(pet)) continue;
      const damage = [...sums.get(pet).dealt.values()].reduce((n, x) => n + x.amount, 0);
      if (!damage) continue;
      total += damage;
      rest.set(`pet#${pet}`, { name: sums.get(pet).name, kind: 'pet', damage });
    }
    const list = [...rows.values()];
    const damaging = list.filter((r) => r.damage > 0).sort((a, b) => b.damage - a.damage || a.name.localeCompare(b.name));
    const timed = damaging.filter((r) => r.ms > 0);
    const seconds = timed.reduce((n, r) => n + r.uses * r.ms / 1000, 0);
    const average = seconds > 0 ? timed.reduce((n, r) => n + r.damage, 0) / seconds : null;
    for (const r of damaging) {
      r.perSecond = r.ms > 0 ? r.damage / (r.uses * r.ms / 1000) : null;
      r.low = average !== null && r.perSecond !== null && r.uses >= 2 && r.perSecond < average * 0.5 && r.perSecond >= average * 0.01;
    }
    return { rows, damaging, total, average, quiet: list.filter((r) => !r.damage).sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name)),
      rest: [...rest.values()].sort((a, b) => b.damage - a.damage || a.name.localeCompare(b.name)) };
  });

  // A player's healing over the whole fights, by target and by spell, and how busy they were.
  const healing = (key) => once(`healing|${key}`, () => {
    const u = uses.get(key);
    const rows = new Map();
    for (const [k, f] of u?.families ?? []) rows.set(k, { key: k, name: f.name, casts: f.count, ms: casts.get(k) ?? -1, amount: 0, hits: 0, overheal: 0, known: 0 });
    const rest = new Map();
    const all = { amount: 0, hits: 0, overheal: 0, known: 0 };
    const add = (to, x) => {
      more(to, x.amount, x.hits);
      to.overheal += x.overheal;
      to.known += x.known;
    };
    for (const x of sums.get(key)?.healing.values() ?? []) {
      add(all, x);
      add((x.name ? match(x.name, rows) : null) ??
        entry(rest, x.name ? lower(x.name) : '', () => ({ name: x.name ?? '(no spell named)', amount: 0, hits: 0, overheal: 0, known: 0 })), x);
    }
    const targets = [...heals.get(key) ?? []].map(([k, t]) => ({ ...t, key: k, tank: tankKeys.has(k) }))
      .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
    const toTanks = targets.filter((t) => t.tank).reduce((n, t) => n + t.amount, 0);
    const others = targets.filter((t) => t.key !== key).reduce((n, t) => n + t.amount, 0);
    const damage = [...sums.get(key)?.dealt.values() ?? []].reduce((n, x) => n + x.amount, 0);
    // The longest stretch without a cast in the fights they cast in, from the fight's start to its end; a death ends one.
    let active = 0, cast = 0, gap = null;
    for (const f of fights) {
      const times = u?.fights.get(f.number) ?? [];
      if (!times.length) continue;
      active += f.data.seconds;
      cast += times.length;
      const events = [...times.map((at) => ({ at, died: false })), ...(deaths.get(key)?.get(f.number) ?? []).map((at) => ({ at, died: true }))]
        .sort((a, b) => a.at - b.at || a.died - b.died);
      let from = 0;
      for (const e of [...events, { at: f.data.seconds, end: true }]) {
        if (from !== null && (!gap || e.at - from > gap.seconds)) {
          gap = { seconds: e.at - from, number: f.number, label: f.label, start: f.start, from, to: e.at, end: e.end ? 'end' : e.died ? 'died' : null };
        }
        from = e.died ? null : e.at;
      }
    }
    return { all, targets, toTanks, others, damage, casts: cast, active, perMinute: active > 0 ? cast / (active / 60) : null, gap,
      healer: ['CLR', 'DRU', 'SHM'].includes(classOf(key)?.code) || others > damage && others >= 0.01 * raidHealing,
      spells: [...rows.values()].filter((r) => r.amount > 0 || r.hits > 0).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name)),
      rest: [...rest.values()].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name)) };
  });

  // The cure spells a player cast, from the catalog: [family, casts, heals too (1/0), what they remove].
  const cures = async (key) => {
    if (!catalog) return null;
    const list = [];
    for (const f of uses.get(key)?.families.values() ?? []) {
      const told = await Promise.resolve().then(() => window.ForgeSpells.describe(asked(f))).catch(() => null);
      const effects = told?.beneficial ? told.effects ?? [] : [];
      const cured = effects.filter((e) => /^(Decrease (Poison|Disease|Curse|Corruption) Counter|Dispel Detrimental)/.test(e));
      if (!cured.length) continue;
      const what = [...new Set(cured.map((e) => /^Dispel/.test(e) ? 'detrimental effects (a chance)' : `${lower(/^Decrease (\w+)/.exec(e)[1])} counters`))];
      list.push([f.name, f.count, effects.some((e) => /^Increase Current HP/.test(e)) ? 1 : 0, what.join(', ')]);
    }
    return strings(list.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
  };

  // What more than half the others of a player's class used and they didn't.
  const missing = (key, name) => {
    const c = classOf(key), others = mates(key);
    if (!catalog) return { text: 'There\'s no spell catalog here to tell classes by.' };
    if (!c) return { text: `${name}'s class couldn't be told from the spells they cast, so there's no one to compare with.` };
    if (!others.length) return { text: `No other ${c.name} used anything in the picked time.` };
    const mine = actors.get(key).spells;
    const tally = new Map();
    for (const k of others) {
      for (const [fk, f] of actors.get(k).spells) {
        if (f.count && !mine.get(fk)?.count) entry(tally, fk, () => ({ key: fk, name: f.name, users: [] })).users.push({ key: k, uses: f.count });
      }
    }
    const rows = [...tally.values()].filter((t) => t.users.length > others.length / 2).map((t) => ({
      name: t.name, users: t.users.length, uses: median(t.users.map((u) => u.uses)),
      damage: median(t.users.map((u) => value(u.key).rows.get(t.key)).filter((r) => r?.damage > 0).map((r) => r.damage / r.uses)),
      heal: median(t.users.map((u) => healing(u.key).spells.find((r) => r.key === t.key)).filter((r) => r?.amount > 0 && r.casts > 0).map((r) => r.amount / r.casts))
    })).sort((x, y) => y.users - x.users || y.uses - x.uses || x.name.localeCompare(y.name));
    if (!rows.length) return { text: `There's nothing most of the ${plural(others.length, `other ${c.name}`)} used in the picked time that ${name} didn't.` };
    return { cls: c.name, others: String(others.length),
      rows: strings(rows.map((t) => [t.name, t.users, t.uses, t.damage === null ? '' : Math.round(t.damage), t.heal === null ? '' : Math.round(t.heal)])) };
  };

  // Everything a player's view should show: its state, spell value, the "also used", what most others used, and healing.
  const expected = async (name) => {
    const key = lower(name);
    const a = actors.get(key);
    const out = { state: 'done', value: null, quiet: null, missing: null, heal: null };
    if (!a?.ours) return { ...out, state: 'absent' };
    if (owners.has(key)) return { ...out, state: 'none' };
    const c = classOf(key), others = mates(key);
    const v = value(key), h = healing(key);
    const theirs = c && others.length ? others.map((k) => ({ spells: actors.get(k).spells, value: value(k) })) : null;
    if (v.total) {
      const rows = [...v.damaging.map((r) => {
        const users = (theirs ?? []).filter((o) => o.spells.get(r.key)?.count > 0);
        const perUse = median(users.map((o) => o.value.rows.get(r.key)).filter((x) => x?.damage > 0).map((x) => x.damage / x.uses));
        const note = !r.parts.size ? '' : `+ ${r.parts.size === 1 ? [...r.parts][0] : `${r.parts.size} more`}`;
        return { damage: r.damage, row: [r.name, r.uses, r.ms, r.damage, r.low ? 1 : 0, users.length, median(users.map((o) => o.spells.get(r.key).count)) ?? '',
          perUse === null ? '' : Math.round(perUse), note] };
      }), ...v.rest.map((s) => ({ damage: s.damage, row: [s.name, s.kind, s.damage] }))].sort((x, y) => y.damage - x.damage);
      out.value = { damage: String(v.total), average: v.average === null ? '' : String(Math.round(v.average)), heads: theirs ? '9' : '7',
        sum: `${compact(v.total)} damage${v.rest.some((s) => s.kind === 'pet') ? ', their pets\' included' : ''}` +
          (v.average === null ? '' : ` · ${count(v.average)} per cast second on average over their damage spells with a cast time`),
        rows: strings(rows.map((x) => x.row)) };
    }
    if (v.quiet.length) out.quiet = { label: v.total ? 'Also used, with no damage to mobs seen: ' : 'Used: ', items: strings(v.quiet.map((r) => [r.name, r.uses])) };
    out.missing = missing(key, a.name);
    if (h.healer) {
      const healers = theirs ? others.map((k) => healing(k)).filter((x) => x.all.amount > 0) : [];
      const mid = (of, show) => {
        const m = median(healers.map(of).filter((x) => x !== null));
        return m === null ? null : `${c.name}s' median ${show(m)}`;
      };
      const share = (x) => x.all.amount > 0 ? x.toTanks / x.all.amount : null;
      const overheal = (x) => x.known ? x.overheal / Math.max(1, x.amount + x.overheal) : null;
      const tenth = (m) => `${(m * 100).toFixed(1)}%`;
      const at = (g, s) => clock(g.start + s * 1000);
      const where = (g) => `${g.label}, ${at(g, g.from)} – ${at(g, g.to)}${g.end === 'died' ? ', when they died' : g.end === 'end' ? ', to the fight\'s end' : ''}`;
      out.heal = {
        attrs: [h.all.amount, h.all.hits, h.all.overheal, h.all.known, tanks.map((t) => t.name).join(','), h.toTanks, h.casts, h.active,
          h.gap?.seconds ?? '', h.gap?.number ?? '', h.gap?.from ?? ''].map(String),
        stats: [
          [compact(h.all.amount), mid((x) => x.all.amount, compact) ?? plural(h.all.hits, 'heal')],
          [h.all.amount ? percent(h.toTanks, h.all.amount) : '—', mid(share, tenth) ?? (tanks.length ? tanks.map((t) => t.name).join(', ') : 'no main tank told')],
          [overheal(h.all) === null ? '—' : tenth(overheal(h.all)), mid((x) => overheal(x.all), tenth) ??
            (h.all.known < h.all.hits ? `over ${count(h.all.known)} of ${plural(h.all.hits, 'heal')}` : 'of what the heals could have healed')],
          [tenths(h.perMinute), mid((x) => x.perMinute, tenths) ?? `${plural(h.casts, 'cast')} in ${duration(h.active)}`],
          [h.gap ? duration(h.gap.seconds) : '—', h.gap ? where(h.gap) : 'no casts seen']
        ],
        split: [String(h.toTanks), String(h.all.amount - h.toTanks)],
        targets: strings(h.targets.map((t) => [t.name, t.amount, t.heals, t.overheal, t.known, t.tank ? 1 : 0])),
        heals: strings([...h.spells.map((r) => ({ amount: r.amount, row: [r.name, r.casts, r.ms, r.amount, r.hits, r.overheal, r.known] })),
          ...h.rest.map((s) => ({ amount: s.amount, row: ['(other)', s.name, s.amount, s.hits, s.overheal, s.known] }))]
          .sort((x, y) => y.amount - x.amount).map((x) => x.row)),
        cures: await cures(key).then((list) => list === null ? 'none' : list.length ? list : 'no cures')
      };
    }
    return out;
  };

  // What Compare should show for these players (as the address names them).
  const compare = (names) => {
    const list = names.map((n) => actors.get(lower(n))).filter((a) => a?.ours);
    if (list.length < 2) return { state: 'absent', value: null, heal: null, healPlayers: null };
    const shown = list.filter((p) => !owners.has(lower(p.name)));
    if (shown.length < 2) return { state: 'none', value: null, heal: null, healPlayers: null };
    const values = shown.map((p) => value(lower(p.name)));
    const rows = new Map();
    values.forEach((v, i) => {
      for (const r of v.damaging) {
        const row = entry(rows, r.key, () => ({ name: r.name, by: new Map(), total: 0 }));
        row.by.set(i, r);
        row.total += r.damage;
      }
    });
    const order = [...rows.values()].sort((a, b) => b.by.size - a.by.size || b.total - a.total || a.name.localeCompare(b.name));
    const hs = shown.map((p) => healing(lower(p.name)));
    const healer = hs.some((h) => h.healer);
    return {
      state: 'done',
      value: order.length ? { players: shown.map((p) => p.name), all: values.map((v) => String(v.total)),
        rows: order.map((row) => [row.name, String(row.by.size), ...shown.map((p, i) => `${row.by.get(i)?.damage ?? 0}/${row.by.get(i)?.uses ?? 0}`)]) } : null,
      heal: healer ? strings([['healing', ...hs.map((h) => h.all.amount)], ['tanks', ...hs.map((h) => h.toTanks)],
        ['overheal', ...hs.map((h) => h.all.overheal)], ['casts', ...hs.map((h) => h.casts)], ['gap', ...hs.map((h) => h.gap?.seconds ?? '')]]) : null,
      healPlayers: healer ? shown.map((p) => p.name) : null
    };
  };

  // The players to check, the biggest damage dealers and healers first, taking turns.
  const ranked = players.filter((p) => p.name !== '(no name)').map((p) => ({ name: p.name, key: lower(p.name) }));
  const byDamage = [...ranked].sort((a, b) => value(b.key).total - value(a.key).total || a.name.localeCompare(b.name));
  const byHealing = [...ranked].sort((a, b) => healing(b.key).all.amount - healing(a.key).all.amount || a.name.localeCompare(b.name));
  const order = [...new Set(byDamage.flatMap((p, i) => [p.name, byHealing[i].name]))];
  // Compare's groups: the top three of the class whose top three did the most damage, and the top three healers.
  const groups = () => {
    const classes = new Map();
    for (const p of byDamage) if (classOf(p.key)) entry(classes, classOf(p.key).code, () => []).push(p);
    let dps = null, most = -1;
    for (const list of classes.values()) {
      const damage = list.slice(0, 3).reduce((n, p) => n + value(p.key).total, 0);
      if (list.length >= 2 && damage > most) [dps, most] = [list.slice(0, 3).map((p) => p.name), damage];
    }
    const healers = byHealing.filter((p) => healing(p.key).healer && healing(p.key).all.amount > 0).slice(0, 3).map((p) => p.name);
    return { dps, healers: healers.length >= 2 ? healers : null, top: byDamage[0]?.name ?? null, healer: healers[0] ?? null };
  };

  // A meter row's class cell: a mob's none, a pet's its owner's (up the chain), a player's their own.
  const mobs = segments.mobs?.() ?? new Set();
  const up = (n) => window.ForgeViews.pets?.ownerOf?.(n) ?? owners.get(lower(n)) ?? null;
  const meterCell = (label) => {
    const name = label === '(no name)' ? '' : label;
    if (!name || mobs.has(lower(name))) return { mob: true, owner: '', cls: '', dump: false };
    let top = up(name);
    for (let hops = 0; top && hops < 4; hops++) {
      const next = up(top);
      if (!next || lower(next) === lower(top) || lower(next) === lower(name)) break;
      top = next;
    }
    const c = classOf(lower(top ?? name));
    return { mob: false, owner: top ?? '', cls: c?.name ?? '', dump: !!c?.dump };
  };
  // The class row's chips for a table's rows: each class with its players (not pets or mobs), most first.
  const chips = (labels) => {
    const by = new Map();
    for (const w of labels.map(meterCell)) if (!w.mob && !w.owner && w.cls) by.set(w.cls, (by.get(w.cls) ?? 0) + 1);
    return [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c, n]) => `${c} · ${n}`);
  };

  window.__rolesCheck = { old: false, players: () => order, expected, compare, groups, meterCell, chips, tanks: tanks.map((t) => t.name),
    classes: guesses ? [...guesses.values()].filter(Boolean).length : null };
  return { old: false, players: order.length, tanks: tanks.map((t) => t.name) };
}

// What the Abilities tab shows for the player open, in install's shapes, with what doesn't add up (bad).
function readPlayer() {
  const view = document.querySelector('[data-view="abilities"]');
  const box = view.querySelector('.rl-box:not(.rl-cmp)');
  const bad = [];
  const out = { state: box?.dataset.state ?? 'absent', value: null, quiet: null, missing: null, heal: null, bad };
  if (!box) return out;
  const rows = (table, map) => table ? [...table.tBodies[0].rows].map((tr) => map(tr.dataset, tr)) : null;
  const sum = (list, at) => list.reduce((n, r) => n + Number(at(r)), 0);
  const vt = box.querySelector('table.rl-value');
  if (vt) {
    out.value = { damage: vt.dataset.damage, average: vt.dataset.average, heads: String(vt.tHead.rows[0].cells.length),
      sum: box.querySelector('.rl-sum')?.textContent ?? null,
      rows: rows(vt, (d, tr) => d.family !== undefined
        ? [d.family, d.uses, d.cast, d.damage, d.low, d.others, d.medianUses, d.medianPerUse, tr.querySelector('.rl-note')?.textContent ?? '']
        : [d.source, d.kind, d.damage]) };
    const total = sum(out.value.rows, (r) => r.length > 3 ? r[3] : r[2]);
    if (String(total) !== vt.dataset.damage) bad.push(`its value rows add up to ${total}, not ${vt.dataset.damage}`);
    for (const tr of vt.tBodies[0].rows) {
      if (tr.dataset.family !== undefined && (tr.dataset.low === '1') !== !!tr.querySelector('.rl-flag')) bad.push(`${tr.dataset.family}'s mark isn't its data-low`);
    }
    if (!!box.querySelector('.rl-low-hint') !== out.value.rows.some((r) => r[4] === '1')) bad.push('the marks\' hint isn\'t there when there are marks, or is when there are none');
  } else if (out.state === 'done' && !box.querySelector('.rl-value-box > p.rl-none')) bad.push('no value table and no "did no damage"');
  const also = box.querySelector('.rl-also');
  if (also) out.quiet = { label: also.querySelector('.rl-k').textContent, items: [...also.querySelectorAll('.rl-also-item')].map((n) => [n.dataset.family, n.dataset.uses]) };
  if (out.state === 'done') {
    const listed = [...view.querySelectorAll('tr[data-ability]')].filter((tr) => Number(tr.dataset.count) > 0).map((tr) => tr.dataset.ability).sort();
    const mine = [...(out.value?.rows ?? []).filter((r) => r.length > 3).map((r) => r[0]), ...(out.quiet?.items ?? []).map((x) => x[0])].sort();
    if (listed.join('\n') !== mine.join('\n')) bad.push(`its value rows and "also used" are ${mine.length} spells, the abilities table ${listed.length}`);
  }
  const mb = box.querySelector('.rl-missing-box');
  if (mb) {
    const mt = mb.querySelector('table.rl-missing');
    out.missing = mt ? { cls: mt.dataset.class, others: mt.dataset.others, rows: rows(mt, (d) => [d.family, d.users, d.medianUses, d.medianDamage, d.medianHeal]) }
      : { text: mb.querySelector('.rl-none')?.textContent ?? null };
  }
  const hb = box.querySelector('.rl-heal-box');
  if (hb) {
    const stats = hb.querySelector('.rl-stats.rl-heal');
    const a = stats.dataset;
    const split = hb.querySelector('.rl-split');
    const cures = hb.querySelector('table.rl-cures');
    out.heal = {
      attrs: [a.healing, a.hits, a.overheal, a.known, a.tanks, a.toTanks, a.casts, a.active, a.gap, a.gapFight, a.gapFrom],
      stats: [...stats.querySelectorAll('.rl-stat')].map((s) => [s.querySelector('.v').textContent, s.querySelector('.s').textContent]),
      split: [split.dataset.tanksAmount, split.dataset.restAmount],
      targets: rows(hb.querySelector('table.rl-targets'), (d) => [d.target, d.healing, d.heals, d.overheal, d.known, d.tank]),
      heals: rows(hb.querySelector('table.rl-heals'), (d, tr) => tr.classList.contains('rl-other') ? ['(other)', d.source, d.healing, d.hits, d.overheal, d.known]
        : [d.family, d.casts, d.cast, d.healing, d.hits, d.overheal, d.known]),
      cures: cures ? rows(cures, (d, tr) => [d.family, d.casts, tr.querySelector('.rl-note') ? '1' : '0', tr.cells[2].textContent])
        : hb.querySelector('.rl-no-cures') ? 'no cures' : hb.querySelector(':scope > p.rl-none') ? 'none' : null
    };
    const targets = sum(out.heal.targets, (r) => r[1]), spells = sum(out.heal.heals, (r) => r[0] === '(other)' ? r[2] : r[3]);
    if (String(targets) !== a.healing) bad.push(`its heal targets add up to ${targets}, not ${a.healing}`);
    if (String(spells) !== a.healing) bad.push(`its healing by spell adds up to ${spells}, not ${a.healing}`);
    const tanks = sum(out.heal.targets.filter((r) => r[5] === '1'), (r) => r[1]);
    if (String(tanks) !== a.toTanks || String(tanks) !== split.dataset.tanksAmount) bad.push(`its main tanks' rows add up to ${tanks}, not ${a.toTanks}`);
  }
  return out;
}

// What Compare shows of spell value and healing, in install's shapes.
function readCompare() {
  const box = document.querySelector('[data-view="abilities"] .rl-box.rl-cmp');
  if (!box) return { state: 'absent', value: null, heal: null, healPlayers: null };
  const vt = box.querySelector('table.rl-cmp-value'), ht = box.querySelector('table.rl-cmp-heal');
  const cells = (tr, show) => [...tr.querySelectorAll('td[data-who]')].map(show);
  const players = (table) => [...table.tHead.querySelectorAll('th[data-who]')].map((th) => th.dataset.who);
  return {
    state: box.dataset.state,
    value: vt ? {
      players: players(vt),
      all: cells(vt.querySelector('tr.rl-cmp-all'), (td) => td.dataset.damage),
      rows: [...vt.tBodies[0].rows].filter((tr) => tr.dataset.family !== undefined)
        .map((tr) => [tr.dataset.family, tr.dataset.users, ...cells(tr, (td) => `${td.dataset.damage}/${td.dataset.uses}`)])
    } : null,
    heal: ht ? [...ht.tBodies[0].rows].map((tr) => [tr.dataset.row, ...cells(tr, (td) => td.dataset.value)]) : null,
    healPlayers: ht ? players(ht) : null
  };
}

// A meter's table by player: its rows with their class cells, total line, class row and sort button.
function readMeter(tab) {
  const root = document.getElementById(`${tab}-view`);
  const chips = root.querySelector('.meter-classes');
  return {
    rows: [...root.querySelectorAll('table.meter-table[data-meter] > tbody > tr.meter-row')].map((tr) => {
      const c = tr.querySelector('.meter-class');
      return { label: tr.dataset.name, amount: Number(tr.dataset.amount), cls: c?.dataset.class ?? '', owner: c?.dataset.owner ?? '',
        text: c?.textContent ?? null, title: c?.title ?? '', width: tr.querySelector('.meter-bar')?.style.getPropertyValue('--w') ?? '' };
    }),
    total: root.querySelector('.meter-total')?.textContent ?? '',
    chips: chips ? [...chips.querySelectorAll('button.meter-chip')].map((b) => ({ cls: b.dataset.class, text: b.textContent, on: b.getAttribute('aria-pressed') === 'true' })) : null,
    note: chips?.querySelector('.meter-classes-note')?.textContent ?? null,
    sorted: root.querySelector('button.meter-sort')?.getAttribute('aria-pressed') ?? null,
    lines: [...document.querySelectorAll('#graphs-view path.gr-line:not(.total):not(.sum)[data-name]')].map((p) => p.dataset.name)
  };
}

// Opens a player's abilities and waits for their roles box to be done (or not to come), the tables shown whole.
async function openPlayer(page, name) {
  await showView(page, 'abilities', { actor: name });
  const settled = () => page.waitForFunction((name) => {
    const view = document.querySelector('[data-view="abilities"]');
    if (view.querySelector('.ac-loading') || view.querySelector('.ac-who h3')?.textContent !== name) return false;
    const box = view.querySelector('.rl-box:not(.rl-cmp)');
    return !box || ['done', 'none', 'old', 'error'].includes(box.dataset.state);
  }, name, { timeout: 120000 }).then(() => true, () => false);
  if (!await settled()) return false;
  await showAll(page);
  return settled();
}

// Opens Compare on these players and waits for its roles box to be done (or not to come).
async function openCompare(page, names) {
  await showView(page, 'abilities', { compare: names.join(',') });
  return page.waitForFunction((n) => {
    const view = document.querySelector('[data-view="abilities"]');
    if (view.querySelectorAll('.ac-chip').length !== n || view.querySelector('.ac-loading')) return false;
    const box = view.querySelector('.rl-box.rl-cmp');
    return !box || ['done', 'none', 'old', 'error'].includes(box.dataset.state);
  }, names.length, { timeout: 120000 }).then(() => true, () => false);
}

// Opens a meter's tab (with these params) and waits for it to show them with its classes, every row shown.
async function showMeter(page, tab, params = {}) {
  await showView(page, tab, params);
  const settled = () => page.waitForFunction(([tab, only, sort]) => {
    const root = document.getElementById(`${tab}-view`);
    const body = root?.querySelector('.meter-body');
    if (!body || body.querySelector('.bd-loading') || root.querySelector('.meter-class.working')) return false;
    const chips = root.querySelector('.meter-classes');
    if (chips && (chips.dataset.state !== 'done' || chips.querySelector('button[aria-pressed="true"]')?.dataset.class !== only)) return false;
    const button = root.querySelector('button.meter-sort');
    return !button || button.getAttribute('aria-pressed') === String(sort);
  }, [tab, params.class ?? '', params.sort === 'class'], { timeout: 120000 }).then(() => true, () => false);
  if (!await settled()) return false;
  const more = page.locator(`#${tab}-view .meter-body > button.more`);
  if (await more.count()) {
    await more.click();
    return settled();
  }
  return true;
}

// Each player's view against install's figures (as many players as about four and a half minutes allow, at least 12,
// the top damage dealers and healers first), and Compare for the class that did the most damage and for the top healers.
async function checkViews(page, folder) {
  const problems = [];
  const r = { checked: 0, of: 0, compared: [] };
  const viewport = page.viewportSize();
  await wholePick(page);
  const got = await page.evaluate(install);
  if (got.old) return { problems: ['the raid has no roles data'], r };
  r.tanks = got.tanks;
  const names = await page.evaluate(() => window.__rolesCheck.players());
  r.of = names.length;
  const started = Date.now();
  for (const name of names) {
    if (r.checked >= 12 && Date.now() - started > 270000) break;
    if (!await openPlayer(page, name)) {
      const text = await page.locator(VIEW).innerText().then((t) => t.replace(/\s+/g, ' ').slice(0, 200), () => '');
      problems.push(`${name}'s abilities didn't settle: ${text}`);
      continue;
    }
    const shown = await page.evaluate(readPlayer);
    const want = await page.evaluate((n) => window.__rolesCheck.expected(n), name);
    problems.push(...shown.bad.map((b) => `${name}: ${b}`));
    delete shown.bad;
    const d = diff(name, shown, want);
    if (d) problems.push(d);
    r.checked++;
    if (problems.length >= 20) break;
  }
  r.seconds = Math.round((Date.now() - started) / 1000);
  const groups = r.groups = await page.evaluate(() => window.__rolesCheck.groups());
  for (const group of [groups.dps, groups.healers].filter(Boolean)) {
    const label = `Compare ${group.join(', ')}`;
    if (!await openCompare(page, group)) {
      problems.push(`${label} didn't settle`);
      continue;
    }
    const d = diff(label, await page.evaluate(readCompare), await page.evaluate((n) => window.__rolesCheck.compare(n), group));
    if (d) problems.push(d);
    r.compared.push(group.join(', '));
  }
  const snap = async (selector, name) => {
    const node = page.locator(`${VIEW} ${selector}`).first();
    if (await node.count()) await shoot(node, name, folder);
  };
  for (const [width, suffix] of [[1280, ''], [1920, '-1920']]) {
    await page.setViewportSize({ width, height: 1000 });
    if (groups.top && await openPlayer(page, groups.top)) {
      await snap('.rl-value-box', `roles-value${suffix}`);
      await snap('.rl-missing-box', `roles-missing${suffix}`);
    }
    if (groups.healer && await openPlayer(page, groups.healer)) await snap('.rl-heal-box', `roles-healer${suffix}`);
    if (groups.dps && await openCompare(page, groups.dps)) await snap('.rl-box.rl-cmp', `roles-compare${suffix}`);
  }
  if (viewport) await page.setViewportSize(viewport);
  await showView(page, 'abilities', {});
  return { problems, r };
}

const TABLES = ['damageDone', 'healing', 'damageTaken'];
const thousands = (n) => Math.round(n).toLocaleString('en-US');

// The Class column, the class row, picking a class and sorting by class in each table by player, against install's
// classes and Compare's; on Damage Done the clicks themselves, mobs shown, and a raid dump's class.
async function checkClasses(page, folder) {
  const problems = [];
  const r = {};
  const viewport = page.viewportSize();
  await wholePick(page);
  if ((await page.evaluate(install)).old) return { problems: ['the raid has no roles data'], r };
  await showView(page, 'abilities', { compare: '-' });
  await page.waitForFunction(() => ['done', 'none'].includes(document.querySelector('[data-view="abilities"] .ac-cmp-same')?.dataset.state), null,
    { timeout: 120000 }).catch(() => {});
  const compared = await page.locator(`${VIEW} select.ac-cmp-add option[data-class]`).evaluateAll((list) => list.map((o) => [o.value.toLowerCase(), o.dataset.class]));
  r.compareClasses = compared.length;
  const address = () => new URL(page.url()).searchParams;
  const cellsOf = (rows) => page.evaluate((labels) => labels.map((l) => ({ label: l, ...window.__rolesCheck.meterCell(l) })), rows.map((x) => x.label));
  // Each row's class cell against the class it should have.
  const checkCells = async (tab, rows) => {
    const cells = await cellsOf(rows);
    let wrong = 0;
    rows.forEach((row, j) => {
      const w = cells[j];
      const bad = w.mob ? row.text !== '—' || row.title !== 'A mob' || row.cls !== ''
        : row.cls !== w.cls || row.owner !== w.owner || (w.cls ? row.text !== w.cls || !row.title.includes(w.dump ? 'from raid dump' : 'inferred') : row.text !== '—');
      if (bad && wrong++ < 3) problems.push(`${tab}: ${row.label}'s class cell is ${JSON.stringify(row)}, not ${JSON.stringify(w)}`);
    });
    return cells;
  };

  for (const [i, tab] of TABLES.entries()) {
    const out = r[tab] = { filtered: {} };
    if (!await showMeter(page, tab)) {
      problems.push(`${tab}: the classes didn't come`);
      continue;
    }
    const all = await page.evaluate(readMeter, tab);
    out.rows = all.rows.length;
    if (!all.rows.length) continue;
    const cells = await checkCells(tab, all.rows);
    const rows = all.rows.map((x, j) => ({ ...x, w: cells[j] }));
    const want = await page.evaluate((labels) => window.__rolesCheck.chips(labels), all.rows.map((x) => x.label));
    const chips = (all.chips ?? []).filter((c) => c.cls);
    if (chips.map((c) => c.text).join() !== want.join()) problems.push(`${tab}: the class row is ${chips.map((c) => c.text).join(', ')}, not ${want.join(', ')}`);
    if (all.chips?.[0]?.cls !== '' || !all.chips[0].on) problems.push(`${tab}: "All" isn't first and on`);
    if (want.length && all.note !== 'inferred') problems.push(`${tab}: the classes are marked ${JSON.stringify(all.note)}`);
    out.classes = want;

    for (const c of (i === 0 ? chips : chips.slice(0, 2)).map((x) => x.cls)) {
      const label = `${tab} class=${c}`;
      if (!await showMeter(page, tab, { class: c })) {
        problems.push(`${label}: didn't settle`);
        continue;
      }
      const shown = await page.evaluate(readMeter, tab);
      const mine = rows.filter((x) => !x.w.mob && x.w.cls === c);
      out.filtered[c] = shown.rows.length;
      if (shown.rows.map((x) => x.label).join('\n') !== mine.map((x) => x.label).join('\n')) {
        problems.push(`${label}: shows ${shown.rows.map((x) => x.label).join(', ')}, not ${mine.map((x) => x.label).join(', ')}`);
      }
      const total = mine.reduce((n, x) => n + x.amount, 0);
      if (!shown.total.startsWith(`${thousands(total)} ·`)) problems.push(`${label}: the total says ${shown.total}, its rows add up to ${thousands(total)}`);
      if (address().get('class') !== c) problems.push(`${label}: the address is ${page.url()}`);
      if (!shown.chips?.find((x) => x.cls === c)?.on) problems.push(`${label}: its chip isn't on`);
      const names = new Set(all.rows.map((x) => x.label.toLowerCase()));
      const theirs = compared.filter(([n, k]) => k === c && names.has(n)).map(([n]) => n).sort();
      const players = mine.filter((x) => !x.w.owner).map((x) => x.label.toLowerCase()).sort();
      if (players.join() !== theirs.join()) problems.push(`${label}: its players are ${players.join(', ')}, Compare's ${theirs.join(', ')}`);
      const lines = mine.map((x) => x.label.toLowerCase());
      if (!await page.waitForFunction((lines) => [...document.querySelectorAll('#graphs-view path.gr-line:not(.total):not(.sum)[data-name]')]
        .every((p) => lines.includes(p.dataset.name.toLowerCase())), lines, { timeout: 10000 }).then(() => true, () => false)) {
        problems.push(`${label}: the graph draws ${(await page.evaluate(readMeter, tab)).lines.join(', ')}`);
      }
    }

    if (!await showMeter(page, tab, { sort: 'class' })) problems.push(`${tab} sort=class: didn't settle`);
    else {
      const sorted = await page.evaluate(readMeter, tab);
      const name = (x) => x.w.cls || null;
      const order = [...rows].sort((a, b) => (name(a) === null) - (name(b) === null) || (name(a) ?? '').localeCompare(name(b) ?? '') ||
        b.amount - a.amount || a.label.localeCompare(b.label)).map((x) => x.label);
      if (sorted.rows.map((x) => x.label).join('\n') !== order.join('\n')) problems.push(`${tab} sort=class: the order is ${sorted.rows.slice(0, 8).map((x) => x.label).join(', ')}…`);
      if (sorted.sorted !== 'true' || address().get('sort') !== 'class') problems.push(`${tab} sort=class: the button or the address doesn't say so`);
      const top = Math.max(...sorted.rows.map((x) => x.amount));
      if (sorted.rows.find((x) => x.amount === top)?.width !== '100%') problems.push(`${tab} sort=class: the biggest bar isn't full`);
    }

    if (i === 0) {
      const root = page.locator(`#${tab}-view`);
      const clickTo = async (locator, test, arg, what) => {
        await locator.click();
        if (!await page.waitForFunction(test, arg, { timeout: 30000 }).then(() => true, () => false)) problems.push(`${tab}: clicking ${what} didn't work`);
      };
      await showMeter(page, tab);
      const first = chips[0]?.cls;
      if (first) {
        await clickTo(root.locator(`.meter-classes button.meter-chip[data-class="${first}"]`), ([tab, c]) => new URLSearchParams(location.search).get('class') === c &&
          document.querySelector(`#${tab}-view .meter-classes button[data-class="${c}"]`)?.getAttribute('aria-pressed') === 'true', [tab, first], first);
        await clickTo(root.locator('.meter-classes button.meter-chip[data-class=""]'), (tab) => !new URLSearchParams(location.search).get('class') &&
          document.querySelector(`#${tab}-view .meter-classes button[data-class=""]`)?.getAttribute('aria-pressed') === 'true', tab, 'All');
      }
      await clickTo(root.locator('button.meter-sort'), (tab) => new URLSearchParams(location.search).get('sort') === 'class' &&
        document.querySelector(`#${tab}-view button.meter-sort`)?.getAttribute('aria-pressed') === 'true', tab, 'Class');
      await clickTo(root.locator('button.meter-sort'), (tab) => !new URLSearchParams(location.search).get('sort') &&
        document.querySelector(`#${tab}-view button.meter-sort`)?.getAttribute('aria-pressed') === 'false', tab, 'Class again');

      // Mobs shown: none has a class, and the class row doesn't count them.
      await root.locator('.meter-mobs input').check();
      if (await showMeter(page, tab)) {
        const mobs = await page.evaluate(readMeter, tab);
        const mobCells = (await checkCells(`${tab} with mobs`, mobs.rows)).filter((w) => w.mob).length;
        if (!mobCells) problems.push(`${tab}: showing mobs too shows no mob`);
        if (mobs.chips?.filter((c) => c.cls).map((c) => c.text).join() !== want.join()) problems.push(`${tab}: showing mobs too changes the class row`);
        out.mobs = mobCells;
      }
      await root.locator('.meter-mobs input').uncheck();
      await showMeter(page, tab);

      // A raid dump's class wins over the guess; forgetting it brings the guess back.
      const player = rows.find((x) => !x.w.mob && !x.w.owner);
      if (!player) problems.push(`${tab}: no player to give a raid dump's class`);
      const took = player ? await page.evaluate((n) => window.ForgeClasses.known({ [n]: 'enc' }), player.label) : 0;
      await page.evaluate(install);
      if (player && await showMeter(page, tab)) {
        const dumped = await page.evaluate(readMeter, tab);
        const cell = dumped.rows.find((x) => x.label === player.label);
        if (took !== 1 || cell?.cls !== 'Enchanter' || !cell.title.includes('from raid dump')) problems.push(`${tab}: a raid dump's Enchanter ${player.label} shows ${JSON.stringify(cell)}`);
        await checkCells(`${tab} with a raid dump`, dumped.rows);
        const inferred = rows.some((x) => x !== player && !x.w.mob && !x.w.owner && x.w.cls);
        if (dumped.note !== (inferred ? 'from raid dump, else inferred' : 'from raid dump')) problems.push(`${tab}: with a raid dump, the classes are marked ${dumped.note}`);
        const chipsNow = await page.evaluate((labels) => window.__rolesCheck.chips(labels), dumped.rows.map((x) => x.label));
        if (dumped.chips?.filter((c) => c.cls).map((c) => c.text).join() !== chipsNow.join()) problems.push(`${tab}: with a raid dump, the class row is wrong`);
        out.dump = cell?.cls;
      }
      await page.evaluate(() => window.ForgeClasses.known(null));
      await page.evaluate(install);
      if (await showMeter(page, tab)) {
        const back = (await page.evaluate(readMeter, tab)).rows.find((x) => x.label === player.label);
        if (back?.cls !== player.w.cls) problems.push(`${tab}: with the raid dump forgotten, ${player.label} shows ${back?.cls}, not ${player.w.cls}`);
      }

      for (const [width, suffix] of [[1280, ''], [1920, '-1920']]) {
        await page.setViewportSize({ width, height: 1000 });
        if (first && await showMeter(page, tab, { class: first })) await shoot(root, `meter-class${suffix}`, folder);
        if (await showMeter(page, tab, { sort: 'class' })) await shoot(root, `meter-class-sort${suffix}`, folder);
      }
      if (viewport) await page.setViewportSize(viewport);
    }
    await showMeter(page, tab);
    if (problems.length >= 20) break;
  }
  return { problems, r };
}

// A raid page stored before the roles data was kept (its manifest without roles, as the page at url reads it from stored):
// a player's abilities must say so.
async function checkOld(browser, url, stored) {
  const problems = [];
  const page = await browser.newPage();
  page.on('pageerror', (error) => problems.push(`old raid page: ${error.message}`));
  try {
    await page.route((u) => u.href.startsWith(stored) && u.pathname.endsWith('/manifest.json'), async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      delete json.roles;
      await route.fulfill({ response, json });
    });
    await page.goto(url);
    await page.waitForFunction(() => window.ForgeViews?.segments?.ready?.() === true, null, { timeout: 120000 });
    const actor = await page.evaluate(async () => {
      const s = window.ForgeViews.segments;
      const { call } = s.breakdown();
      for (const f of s.data().fights) {
        const d = await call('actions', { number: f.number });
        const ours = new Set(d?.raid ?? []);
        const use = d?.uses.find(([, a]) => ours.has(a) && d.names[a]);
        if (use) return d.names[use[1]];
      }
      return null;
    });
    if (!actor) return { problems: [...problems, 'old raid page: no raider used anything'] };
    await showView(page, 'abilities', { actor });
    const text = await page.locator(`${VIEW} .rl-box[data-state="old"] .rl-old`).textContent({ timeout: 120000 }).catch(() => null);
    if (!text?.startsWith('This raid was merged before spell value and healing were worked out.')) {
      problems.push(`old raid page: ${actor}'s abilities say ${JSON.stringify(text)}`);
    }
  } finally {
    await page.close();
  }
  return { problems };
}

// The constructed raid (run in the page): a 300-second fight and a 120-second one ten minutes on, the actions, breakdown
// and roles data of each, the fight picker and a spell catalog stubbed. Three Wizards (Wiza casts Ethereal Skyfire Rk. II,
// Wizb its Rk. III, Wizc the spell itself), two Clerics, a Magician with her pet Kabann, and the tanks, Tanka (Taunt and
// Bazu Bellow: too little to tell a class by) and Tankb (no casts).
function sampleRaid() {
  const N1 = ['Wiza', 'Wizb', 'Wizc', 'Clerica', 'Clericb', 'Tanka', 'Magea', 'Kabann', 'a fire giant', 'Ethereal Skyfire Rk. II',
    'Ethereal Skyfire', 'Ethereal Skyfire Rk. III', 'Chaos Flame', 'Chaos Flame Strike', 'Conflagration', 'Mana Vortex', 'Sparkling Wisp',
    'Force of Will', 'Arcane Fusion', 'Gate', 'Pyromancy', 'Elemental Backlash', 'Cloudburst Strike', 'Harvest of Druzzil',
    'Shocking Vortex', 'Complete Heal', 'Remedy', 'Pure Blood', 'Radiant Cure', 'Celestial Regeneration', 'Taunt', 'Bazu Bellow',
    'Bolt of Many', 'Burning Earth', 'Summon Fireblade', 'hits', 'claws', 'bites', 'Tankb', 'kicks', 'Bash'];
  const N2 = ['Clerica', 'Complete Heal', 'Remedy', 'Tanka', 'a fire giant', 'Wiza', 'Ethereal Skyfire Rk. II', 'Ethereal Skyfire', 'Taunt',
    'claws'];
  const at = (who, spell, times, kind = 0) => times.map((t) => [t, who, spell, kind]);
  const first = '2025-01-01 21:00:00', second = '2025-01-01 21:10:00';
  const DATA = {
    actions: {
      1: {
        number: 1, start: first, seconds: 300, names: N1, raid: [0, 1, 2, 3, 4, 5, 6, 7, 38],
        spells: [[9, 10, -1, 0], [10, 10, -1, 0], [11, 10, -1, 0], ...[12, 14, 15, 16, 17, 18, 19, 22, 23, 24, 25, 26, 27, 28, 30, 31, 32, 33, 34, 40]
          .map((s) => [s, s, -1, [17, 30, 31, 40].includes(s) ? 1 : 0])],
        uses: [
          ...at(0, 9, [10, 30, 50, 70, 90, 110, 130, 150, 170, 190]), ...at(0, 12, [20, 60, 100, 140]), ...at(0, 14, [40, 80]),
          ...at(0, 15, [120, 160]), ...at(0, 16, [180, 200]), ...at(0, 17, [25, 65, 105], 1), ...at(0, 18, [210]), ...at(0, 19, [290]),
          ...at(1, 11, [12, 42, 72, 102, 132, 162]), ...at(1, 12, [30, 90]), ...at(1, 22, [50, 110, 170]), ...at(1, 23, [200]), ...at(1, 19, [295]),
          ...at(2, 10, [14, 44, 74, 104, 134, 164, 194, 224]), ...at(2, 22, [60]), ...at(2, 15, [120]), ...at(2, 24, [150, 250]), ...at(2, 23, [210]),
          ...at(3, 25, [10, 40, 70, 100]), ...at(3, 26, [20, 30, 50, 60, 80, 90]), ...at(3, 27, [110]), ...at(3, 28, [115]),
          ...at(4, 25, [20, 200]), ...at(4, 26, [100]), ...at(4, 27, [150]),
          ...at(5, 30, [5, 95, 185], 1), ...at(5, 31, [50], 1),
          ...at(6, 32, [15, 75, 135]), ...at(6, 33, [45, 105]), ...at(6, 34, [0]),
          ...at(7, 40, [60], 1)
        ].sort((a, b) => a[0] - b[0]),
        interrupts: [[185, 0, 24]], effects: [], fades: [], deaths: [[130, 3]], fought: [8]
      },
      2: {
        number: 2, start: second, seconds: 120, names: N2, raid: [0, 3, 5],
        spells: [[1, 1, -1, 1], [2, 2, -1, 1], [6, 7, -1, 0], [7, 7, -1, 0], [8, 8, -1, -1]],
        uses: [[5, 3, 8, 1], [10, 0, 1, 0], [20, 0, 2, 0], [30, 5, 6, 0], [70, 0, 1, 0]],
        interrupts: [], effects: [], fades: [], deaths: [], fought: [4]
      }
    },
    // [mob, by, to, kind (0 melee, 1 spell, 2 damage over time, 3 damage shield, 4 other), ability, amount, hits, crits, max];
    // healing [healer, kind, spell, amount, heals, crits, max, overheal, heals with a known overheal].
    breakdown: {
      1: {
        number: 1, start: first, seconds: 300, names: N1, pets: [[7, 6]],
        damage: [
          [8, 0, 8, 1, 9, 80000, 10, 0, 8000], [8, 0, 8, 1, 12, 24000, 4, 0, 6000], [8, 0, 8, 1, 13, 2000, 2, 0, 1000],
          [8, 0, 8, 1, 14, 6000, 2, 0, 3000], [8, 0, 8, 2, 14, 3000, 6, 0, 500], [8, 0, 8, 1, 15, 2000, 2, 0, 1000],
          [8, 0, 8, 1, 16, 2, 2, 0, 1], [8, 0, 8, 1, 17, 6000, 3, 0, 2000], [8, 0, 8, 1, 18, 1500, 1, 0, 1500],
          [8, 0, 8, 1, 20, 3000, 3, 0, 1000], [8, 0, 8, 0, 35, 300, 2, 0, 150], [8, 0, 0, 4, 21, 500, 1, 0, 500],
          [8, 1, 8, 1, 11, 42000, 6, 0, 7000], [8, 1, 8, 1, 12, 10000, 2, 0, 5000], [8, 1, 8, 1, 22, 15000, 3, 0, 5000],
          [8, 2, 8, 1, 10, 72000, 8, 0, 9000], [8, 2, 8, 1, 22, 7000, 1, 0, 7000], [8, 2, 8, 1, 15, 3000, 1, 0, 3000],
          [8, 2, 8, 1, 24, 8000, 2, 0, 4000],
          [8, 5, 8, 0, 35, 20000, 50, 0, 600], [8, 5, 8, 0, 39, 2000, 10, 0, 300], [8, 5, 8, 1, 31, 1500, 1, 0, 1500],
          [8, 6, 8, 1, 32, 9000, 3, 0, 3000], [8, 6, 8, 2, 33, 6000, 12, 0, 500],
          [8, 7, 8, 0, 35, 12000, 40, 0, 400],
          [8, 8, 5, 0, 36, 60000, 40, 0, 2000], [8, 8, 38, 0, 36, 25000, 25, 0, 1500], [8, 8, 3, 0, 36, 20000, 5, 0, 5000],
          [8, 8, 7, 0, 36, 5000, 30, 0, 300]
        ],
        healing: [
          [3, 0, 25, 40000, 4, 0, 10000, 5000, 4], [3, 0, 26, 18000, 6, 0, 3000, 3000, 4], [3, 1, 29, 2000, 4, 0, 500, 0, 0],
          [3, 0, 28, 1000, 1, 0, 1000, 0, 1], [4, 0, 25, 20000, 2, 0, 10000, 4000, 2], [4, 0, 26, 3000, 1, 0, 3000, 0, 1]
        ],
        deaths: [{ mob: 8, at: 130, who: 3, killer: 8, blow: null, events: [] }]
      },
      2: {
        number: 2, start: second, seconds: 120, names: N2, pets: [],
        damage: [[4, 5, 4, 1, 6, 9000, 1, 0, 9000], [4, 4, 3, 0, 9, 30000, 20, 0, 2000]],
        healing: [[0, 0, 1, 20000, 2, 0, 10000, 2000, 2], [0, 0, 2, 3000, 1, 0, 3000, 500, 1]],
        deaths: []
      }
    },
    // Cast times in ms (0 instant, -1 unknown); heals [healer, target, amount, heals, overheal, heals with a known overheal].
    roles: {
      1: {
        number: 1, start: first, seconds: 300, names: N1, raid: [0, 1, 2, 3, 4, 5, 6, 7, 38],
        casts: [[10, 4000], [12, 3000], [14, 3000], [15, 5000], [16, 1000], [17, 0], [18, -1], [19, 5000], [22, 3000], [23, 10000], [24, 3000],
          [25, 10000], [26, 2000], [27, 3000], [28, 0], [30, 0], [31, 0], [32, 3000], [33, 4000], [34, 8000], [40, 0]],
        heals: [[3, 5, 46000, 6, 6000, 6], [4, 5, 20000, 2, 4000, 2], [3, 0, 7000, 4, 1000, 1], [3, 3, 7000, 4, 1000, 1], [4, 38, 3000, 1, 0, 1],
          [3, 6, 1000, 1, 0, 1]]
      },
      2: { number: 2, start: second, seconds: 120, names: N2, raid: [0, 3, 5], casts: [[1, 10000], [2, 2000], [7, 4000], [8, 0]], heals: [[0, 3, 23000, 3, 2500, 3]] }
    }
  };
  const call = async (command, { number }) => DATA[command]?.[number] ?? null;
  window.__key = {};
  window.ForgeViews = { segments: {
    breakdown: () => ({ call, key: window.__key, seconds: 420, labels: { 1: 'Fight 1', 2: 'Fight 2' }, fights: [{ number: 1, mobs: null }, { number: 2, mobs: null }] }),
    data: () => ({ fights: [{ number: 1, start: first, mobs: [] }, { number: 2, start: second, mobs: [] }] }),
    mobs: () => new Set(['a fire giant'])
  } };
  // Force of Will is an alternate ability (level 254: no class evidence); Taunt names no class; Gate most casters'.
  const CATALOG = {
    'ethereal skyfire': ['WIZ/70'], 'chaos flame': ['WIZ/65'], conflagration: ['WIZ/60'], 'mana vortex': ['WIZ/75'], 'sparkling wisp': ['WIZ/50'],
    'force of will': ['WIZ/254'], 'arcane fusion': ['WIZ/70'], 'cloudburst strike': ['WIZ/90'], 'harvest of druzzil': ['WIZ/85'],
    'shocking vortex': ['WIZ/95'], gate: ['CLR/4 DRU/4 SHM/5 NEC/4 MAG/4 ENC/4 WIZ/4'],
    'complete heal': ['CLR/39', ['Increase Current HP by 7500']], remedy: ['CLR/51 DRU/60', ['Increase Current HP by 1500']],
    'pure blood': ['CLR/50', ['Decrease Poison Counter by 9', 'Decrease Disease Counter by 9']],
    'radiant cure': ['CLR/60', ['Decrease Curse Counter by 4', 'Increase Current HP by 1000']],
    taunt: [null], 'bazu bellow': ['WAR/60'], 'bolt of many': ['MAG/60'], 'burning earth': ['MAG/65'], 'summon fireblade': ['MAG/70']
  };
  window.ForgeSpells = { describe: async (name) => {
    const family = name.replace(/ Rk\. ?[IVX]+$/, '').toLowerCase();
    if (!(family in CATALOG)) return null;
    const [classes, effects = []] = CATALOG[family];
    return { name, description: '', duration: null, beneficial: true, classes, effects };
  } };
}

// The constructed raid (sampleRaid), every figure worked out by hand (below): each player's view and Compare's against
// these and against install's; Wizc an Enchanter by a raid dump, and back; then the views with no spell catalog.
// Screenshots: roles-sample-value.png, roles-sample-healer.png and roles-sample-compare.png.
async function checkSample(context, base, folder) {
  const problems = [];
  const r = { players: 0, compared: 0 };
  const blank = { state: 'done', value: null, quiet: null, missing: null, heal: null };
  // Wiza: Ethereal Skyfire 11 times (Rk. II; 10 in fight 1 for 80,000, once in fight 2 for 9,000); Chaos Flame 4 for 24,000
  // and the 2,000 of its Chaos Flame Strike procs; Conflagration 2 for 6,000 and 3,000 over time; Force of Will (instant)
  // 3 for 6,000; Mana Vortex 2 for 2,000, 200 per cast second (2 x 5 s), under half her average of 1,703 (126,002 over the
  // 74 s of casting her spells with a cast time: 44 + 12 + 6 + 10 + 2); Arcane Fusion (no cast time known) once for
  // 1,500; Sparkling Wisp 2 for 2, a token hit, not marked; Pyromancy a proc (no spell of hers by that name), 3,000; 500 of
  // Elemental Backlash on herself; 300 melee. Gate did nothing to mobs; Shocking Vortex was only interrupted. The other
  // Wizards: Wizb (Rk. III 6 times for 42,000, Chaos Flame 2 for 10,000, Cloudburst Strike 3 for 15,000, Harvest of
  // Druzzil once) and Wizc (8 for 72,000, Cloudburst Strike once for 7,000, Mana Vortex once for 3,000, Shocking Vortex 2
  // for 8,000, Harvest once).
  const WIZA = { ...blank,
    value: { damage: '137302', average: '1703', heads: '9', sum: '137.3K damage · 1,703 per cast second on average over their damage spells with a cast time',
      rows: S([['Ethereal Skyfire', 11, 4000, 89000, 0, 2, 7, 8000, ''], ['Chaos Flame', 4, 3000, 26000, 0, 1, 2, 5000, '+ Chaos Flame Strike'],
        ['Conflagration', 2, 3000, 9000, 0, 0, '', '', ''], ['Force of Will', 3, 0, 6000, 0, 0, '', '', ''], ['Pyromancy', 'other', 3000],
        ['Mana Vortex', 2, 5000, 2000, 1, 1, 1, 3000, ''], ['Arcane Fusion', 1, -1, 1500, 0, 0, '', '', ''], ['Elemental Backlash', 'raid', 500],
        ['Melee', 'melee', 300], ['Sparkling Wisp', 2, 1000, 2, 0, 0, '', '', '']]) },
    quiet: { label: 'Also used, with no damage to mobs seen: ', items: S([['Gate', 1]]) },
    missing: { cls: 'Wizard', others: '2', rows: S([['Cloudburst Strike', 2, 2, 6000, ''], ['Harvest of Druzzil', 2, 1, '', '']]) } };
  // Her spells' cast time, share, per use and per cast second as shown.
  const WIZA_CELLS = [['Ethereal Skyfire', '4s', '64.8%', '8,091', '2,023'], ['Chaos Flame', '3s', '18.9%', '6,500', '2,167'],
    ['Conflagration', '3s', '6.6%', '4,500', '1,500'], ['Force of Will', 'instant', '4.4%', '2,000', '—'], ['Mana Vortex', '5s', '1.5%', '1,000', '200'],
    ['Arcane Fusion', '—', '1.1%', '1,500', '—'], ['Sparkling Wisp', '1s', '0.0%', '1', '1']];
  // Clerica heals Tanka for 46,000 (6 heals, 6,000 over) and 23,000 in fight 2, Wiza and herself for 7,000 each, Magea for
  // 1,000: 84,000 in 18 heals (Celestial Regeneration's 4 a proc, not cast), 10,500 over in the 12 whose overheal is known.
  // 15 casts in the 420 s of the fights she cast in; her longest stretch without one is fight 2's 50 s from 20 to 70 (fight
  // 1's last ended when she died at 130, 15 s after her last cast). Pure Blood and Radiant Cure cure; Radiant Cure heals too.
  const CLERICA = { ...blank,
    quiet: { label: 'Used: ', items: S([['Remedy', 7], ['Complete Heal', 6], ['Pure Blood', 1], ['Radiant Cure', 1]]) },
    missing: { text: 'There\'s nothing most of the 1 other Cleric used in the picked time that Clerica didn\'t.' },
    heal: {
      attrs: S([[84000, 18, 10500, 12, 'Tanka,Tankb', 69000, 15, 420, 50, 2, 20]])[0],
      stats: [['84.0K', 'Clerics\' median 23.0K'], ['82.1%', 'Clerics\' median 100.0%'], ['11.1%', 'Clerics\' median 14.8%'], ['2.1', 'Clerics\' median 0.8'],
        ['50s', 'Fight 2, 21:10:20 – 21:11:10']],
      split: ['69000', '15000'],
      targets: S([['Tanka', 69000, 9, 8500, 9, 1], ['Clerica', 7000, 4, 1000, 1, 0], ['Wiza', 7000, 4, 1000, 1, 0], ['Magea', 1000, 1, 0, 1, 0]]),
      heals: S([['Complete Heal', 6, 10000, 60000, 6, 7000, 6], ['Remedy', 7, 2000, 21000, 7, 3500, 5], ['(other)', 'Celestial Regeneration', 2000, 4, 0, 0],
        ['Radiant Cure', 1, 0, 1000, 1, 0, 1]]),
      cures: S([['Pure Blood', 1, 0, 'poison counters, disease counters'], ['Radiant Cure', 1, 1, 'curse counters']])
    } };
  // Clericb: Complete Heal twice on Tanka (20,000, 4,000 over) and Remedy on Tankb (3,000), all to the main tanks; 4 casts
  // in fight 1 (at 20, 100, 150 and 200), then 100 s to its end. Radiant Cure is Clerica's alone: 1,000 from one cast.
  const CLERICB = { ...blank,
    quiet: { label: 'Used: ', items: S([['Complete Heal', 2], ['Pure Blood', 1], ['Remedy', 1]]) },
    missing: { cls: 'Cleric', others: '1', rows: S([['Radiant Cure', 1, 1, '', 1000]]) },
    heal: {
      attrs: S([[23000, 3, 4000, 3, 'Tanka,Tankb', 23000, 4, 300, 100, 1, 200]])[0],
      stats: [['23.0K', 'Clerics\' median 84.0K'], ['100.0%', 'Clerics\' median 82.1%'], ['14.8%', 'Clerics\' median 11.1%'], ['0.8', 'Clerics\' median 2.1'],
        ['1m 40s', 'Fight 1, 21:03:20 – 21:05:00, to the fight\'s end']],
      split: ['23000', '0'],
      targets: S([['Tanka', 20000, 2, 4000, 2, 1], ['Tankb', 3000, 1, 0, 1, 1]]),
      heals: S([['Complete Heal', 2, 10000, 20000, 2, 4000, 2], ['Remedy', 1, 2000, 3000, 1, 0, 1]]),
      cures: S([['Pure Blood', 1, 0, 'poison counters, disease counters']])
    } };
  // Tanka: 22,000 melee (hits and kicks), Bazu Bellow (instant) once for 1,500, Taunt 4 times; no class told.
  const TANKA = { ...blank,
    value: { damage: '23500', average: '', heads: '7', sum: '23.5K damage', rows: S([['Melee', 'melee', 22000], ['Bazu Bellow', 1, 0, 1500, 0, 0, '', '', '']]) },
    quiet: { label: 'Also used, with no damage to mobs seen: ', items: S([['Taunt', 4]]) },
    missing: { text: 'Tanka\'s class couldn\'t be told from the spells they cast, so there\'s no one to compare with.' } };
  // Magea: her pet Kabann's 12,000, Bolt of Many 3 times for 9,000 and Burning Earth's 6,000 over time from 2 casts: 15,000
  // over 17 s of casting, 882 a second. The only Magician.
  const MAGEA = { ...blank,
    value: { damage: '27000', average: '882', heads: '7',
      sum: '27.0K damage, their pets\' included · 882 per cast second on average over their damage spells with a cast time',
      rows: S([['Kabann', 'pet', 12000], ['Bolt of Many', 3, 3000, 9000, 0, 0, '', '', ''], ['Burning Earth', 2, 4000, 6000, 0, 0, '', '', '']]) },
    quiet: { label: 'Also used, with no damage to mobs seen: ', items: S([['Summon Fireblade', 1]]) },
    missing: { text: 'No other Magician used anything in the picked time.' } };
  // Compare: spells most of them used first, then by their damage together; each player's damage/uses.
  const WIZARDS = { state: 'done', heal: null, healPlayers: null, value: { players: ['Wiza', 'Wizb', 'Wizc'], all: ['137302', '67000', '90000'],
    rows: [['Ethereal Skyfire', '3', '89000/11', '42000/6', '72000/8'], ['Chaos Flame', '2', '26000/4', '10000/2', '0/0'],
      ['Cloudburst Strike', '2', '0/0', '15000/3', '7000/1'], ['Mana Vortex', '2', '2000/2', '0/0', '3000/1'], ['Conflagration', '1', '9000/2', '0/0', '0/0'],
      ['Shocking Vortex', '1', '0/0', '0/0', '8000/2'], ['Force of Will', '1', '6000/3', '0/0', '0/0'], ['Arcane Fusion', '1', '1500/1', '0/0', '0/0'],
      ['Sparkling Wisp', '1', '2/2', '0/0', '0/0']] } };
  const CLERICS = { state: 'done', value: null, healPlayers: ['Clerica', 'Clericb'],
    heal: S([['healing', 84000, 23000], ['tanks', 69000, 23000], ['overheal', 10500, 4000], ['casts', 15, 4], ['gap', 50, 100]]) };
  // Wiza's damage and Clerica's healing: both tables, each with its own heading row of the two (the rest is install's).
  const MIXED = { players: ['Wiza', 'Clerica'], all: ['137302', '0'], healPlayers: ['Wiza', 'Clerica'], healing: ['0', '84000'] };
  const mixed = (shown) => ({ players: shown.value?.players, all: shown.value?.all, healPlayers: shown.healPlayers, healing: shown.heal?.[0]?.slice(1) });
  // Wizc an Enchanter by a raid dump: Wizb is Wiza's only other Wizard, and Wizc has no one of their class.
  const medians = (rows, changes) => rows.map((row) => changes[row[0]] ? [...row.slice(0, 5), ...changes[row[0]].map(String), row[8]] : row);
  const WIZA_DUMP = { ...WIZA,
    value: { ...WIZA.value, rows: medians(WIZA.value.rows, { 'Ethereal Skyfire': [1, 6, 7000], 'Chaos Flame': [1, 2, 5000], 'Mana Vortex': [0, '', ''] }) },
    missing: { cls: 'Wizard', others: '1', rows: S([['Cloudburst Strike', 1, 3, 5000, ''], ['Harvest of Druzzil', 1, 1, '', '']]) } };
  // Wizc: 90,000 over 46 s of casting, 1,957 a second; Mana Vortex is low (600) but cast once, so not marked.
  const WIZC_DUMP = { ...blank,
    value: { damage: '90000', average: '1957', heads: '7', sum: '90.0K damage · 1,957 per cast second on average over their damage spells with a cast time',
      rows: S([['Ethereal Skyfire', 8, 4000, 72000, 0, 0, '', '', ''], ['Shocking Vortex', 2, 3000, 8000, 0, 0, '', '', ''],
        ['Cloudburst Strike', 1, 3000, 7000, 0, 0, '', '', ''], ['Mana Vortex', 1, 5000, 3000, 0, 0, '', '', '']]) },
    quiet: { label: 'Also used, with no damage to mobs seen: ', items: S([['Harvest of Druzzil', 1]]) },
    missing: { text: 'No other Enchanter used anything in the picked time.' } };
  // No spell catalog: no classes, so no medians; no cures told.
  const NO_CATALOG = 'There\'s no spell catalog here to tell classes by.';
  const WIZA_BARE = { ...WIZA, missing: { text: NO_CATALOG },
    value: { ...WIZA.value, heads: '7', rows: WIZA.value.rows.map((row) => row.length > 3 ? [...row.slice(0, 5), '0', '', '', row[8]] : row) } };
  const CLERICA_BARE = { ...CLERICA, missing: { text: NO_CATALOG }, heal: { ...CLERICA.heal, cures: 'none',
    stats: [['84.0K', '18 heals'], ['82.1%', 'Tanka, Tankb'], ['11.1%', 'over 12 of 18 heals'], ['2.1', '15 casts in 7m 00s'], ['50s', 'Fight 2, 21:10:20 – 21:11:10']] } };

  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  const view = page.locator(VIEW);
  // A player's view against the hand's figures (when given) and install's.
  const check = async (label, name, hand) => {
    if (!await openPlayer(page, name)) {
      problems.push(`${label}: ${name}'s abilities didn't settle: ${(await view.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)}`);
      return false;
    }
    const shown = await page.evaluate(readPlayer);
    problems.push(...shown.bad.map((b) => `${label}: ${name}: ${b}`));
    delete shown.bad;
    const want = await page.evaluate((n) => window.__rolesCheck.expected(n), name);
    for (const d of [hand && diff(`${label}: ${name}`, shown, hand), diff(`${label}: ${name} (install)`, shown, want)]) if (d) problems.push(d);
    r.players++;
    return true;
  };
  const setUp = async (label, classes) => {
    const got = await page.evaluate(install);
    const told = await page.evaluate(() => window.__rolesCheck.classes);
    if (got.old || got.players !== 7 || got.tanks.join() !== 'Tanka,Tankb' || told !== classes) {
      problems.push(`${label}: install found ${JSON.stringify({ ...got, classes: told })}, not 7 players, the tanks Tanka and Tankb and ${classes} classes`);
    }
  };
  try {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto(new URL('style.css', base).href);
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${new URL('style.css', base).href}"></head>` +
      '<body><main><section class="card ac-card" data-view="abilities" hidden></section></main></body></html>');
    await page.evaluate(sampleRaid);
    for (const file of ['actions.js', 'classes.js', 'breakdown.js', 'abilities.js', 'roles.js']) {
      await page.addScriptTag({ content: await (await fetch(new URL(file, base))).text() });
    }
    await page.evaluate(() => window.ForgeViews.abilities.show((...a) => window.ForgeViews.segments.breakdown().call(...a)));

    // Classes: the three Wizards, the two Clerics and Magea; not Tanka, nor Kabann (a pet, no box of its own).
    await setUp('whole raid', 6);
    for (const [name, hand] of [['Wiza', WIZA], ['Wizb', null], ['Wizc', null], ['Clerica', CLERICA], ['Clericb', CLERICB], ['Tanka', TANKA], ['Magea', MAGEA],
      ['Kabann', { ...blank, state: 'none' }]]) {
      if (!await check('whole raid', name, hand)) continue;
      if (name === 'Wiza') {
        const cells = await page.evaluate(() => [...document.querySelectorAll('[data-view="abilities"] table.rl-value > tbody > tr[data-family]')]
          .map((tr) => [tr.dataset.family, ...[2, 4, 5, 6].map((i) => tr.cells[i].textContent)]));
        const d = diff('whole raid: Wiza\'s cells', cells, WIZA_CELLS);
        if (d) problems.push(d);
        const row = view.locator('table.rl-value tr[data-family="Mana Vortex"]');
        const flag = await row.locator('.rl-flag').getAttribute('title', { timeout: 5000 }).catch(() => null);
        if (!flag?.startsWith('Lands for 200 per cast second, less than half Wiza\'s average of 1,703 per cast second')) {
          problems.push(`whole raid: Wiza's Mana Vortex mark says ${JSON.stringify(flag)}`);
        }
        // What the spell does, from the catalog, on its name.
        const spell = row.locator('td.name [data-spell]');
        await spell.hover();
        const told = await page.waitForFunction((n) => n.title || null, await spell.elementHandle(), { timeout: 10000 }).then((h) => h.jsonValue(), () => null);
        if (told !== 'Mana Vortex\nBeneficial · WIZ/75') problems.push(`whole raid: Mana Vortex's name says ${JSON.stringify(told)} when hovered`);
        await shoot(view.locator('.rl-value-box'), 'roles-sample-value', folder);
      }
      if (name === 'Clerica') await shoot(view.locator('.rl-heal-box'), 'roles-sample-healer', folder);
    }
    for (const [names, hand, pick] of [[['Wiza', 'Wizb', 'Wizc'], WIZARDS], [['Clerica', 'Clericb'], CLERICS], [['Wiza', 'Clerica'], MIXED, mixed]]) {
      const label = `whole raid: Compare ${names.join(', ')}`;
      if (!await openCompare(page, names)) {
        problems.push(`${label} didn't settle`);
        continue;
      }
      const shown = await page.evaluate(readCompare);
      const want = await page.evaluate((n) => window.__rolesCheck.compare(n), names);
      for (const d of [diff(label, pick ? pick(shown) : shown, hand), diff(`${label} (install)`, shown, want)]) if (d) problems.push(d);
      r.compared++;
      if (names.length === 3) await shoot(view.locator('.rl-box.rl-cmp'), 'roles-sample-compare', folder);
      if (pick) await shoot(view.locator('.rl-box.rl-cmp'), 'roles-sample-compare-mixed', folder);
    }

    // A raid dump's class wins over the spells', and forgetting it brings the guess back.
    const known = await page.evaluate(() => window.ForgeClasses.known({ Wizc: 'Enchanter' }));
    if (known !== 1) problems.push(`raid dump: ForgeClasses.known took ${known} classes, not 1`);
    await setUp('raid dump', 6);
    await check('raid dump', 'Wiza', WIZA_DUMP);
    await check('raid dump', 'Wizc', WIZC_DUMP);
    const forgot = await page.evaluate(() => window.ForgeClasses.known(null));
    if (forgot !== 0) problems.push(`raid dump: forgetting it left ${forgot} classes`);
    await setUp('raid dump forgotten', 6);
    await check('raid dump forgotten', 'Wiza', WIZA);

    // No spell catalog (a new merge, so nothing is kept from before).
    await page.evaluate(() => {
      delete window.ForgeSpells;
      window.__key = {};
    });
    await setUp('no catalog', null);
    await check('no catalog', 'Wiza', WIZA_BARE);
    await check('no catalog', 'Clerica', CLERICA_BARE);
  } finally {
    await page.close();
  }
  return { problems, r };
}

module.exports = { checkData, checkViews, checkClasses, checkOld, checkSample };
