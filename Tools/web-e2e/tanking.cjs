// The Tanking tab's end-to-end checks (WebForge/wwwroot/tanking.js, from Core/Tanking.cs and Core/AggroAbilities.cs), run
// by forge.cjs (the merge page) and raidpages.cjs (a shared raid page, from the stored tanking-N.json):
// - every fight's tanking must be well formed and agree with the same fight's actions (its raid, spells begun and
//   deaths): names and times in range; the swings rows a mob's on the raid's players and pets, unique and in order, each
//   with its mob in the fight picker and the hits' damage and biggest hit making sense; each mob's main tank, and its
//   tank's first aggro ability from 10 seconds before the mob's first swing or hit; the aggro uses exactly the players'
//   spells begun and abilities activated of the list's names; the aggro pulls never on the mob's main tank, 6 seconds or
//   more apart, each death the player's first within 20 seconds of the last hit; the early deaths every player's death
//   in a fight's first 30 seconds (and later ones within 30 seconds of their killer's first swing or hit), each with
//   exactly their spells and abilities from 10 seconds before that;
// - against the master log (countLog): every mob's melee swing at the raid (hit, miss, parry, riposte, block, shield
//   block, dodge, absorbed, invulnerable) by mob, player and outcome, with the hits' damage and biggest hit; every failed
//   and improved taunt; every aggro ability seen landing (its line at that second), and every landing line one of them
//   unless its player was seen starting it;
// - the tab on the whole raid at 1280 and 1920 wide (tanking.png, tanking-1920.png): no error, the caveats (no hate in
//   the logs, no gear), nothing wider than the page; with every row shown, Swings at the raid must add up to the data,
//   the most swung at first and the pets last; the lanes hold a mark per aggro use and taunt and a bar per mob tanked;
//   the tanks' rows add up to every aggro use; Aggro pulls (tanks and pets left out, then in) and Early deaths list them
//   all, as the stats say. A death opens in the Deaths tab, a pull's time the Events tab on that fight with the mob and
//   player filtered, a lane's name the Abilities tab on them; 'forge:open' with a player marks just their rows; on
//   raid.html a fresh page on ?tab=tanking draws the tab;
// - a case's facts, worked out by hand from the logs, in Tools/local-data/tanking.json beside the config (when it's there):
//   { "cases": { "<case name>": FACTS }, "extra": [{ name, files, reference, start, end, identities, expect: FACTS }] }
//   FACTS: { early: [{ who, time, killer, after, firstHit, tankFirst, hitFirst, hits, used: [spells], aggro: [spells] }],
//            tanks: [{ name, class, keys: ['+Key' used, '-Key' not], failed, improved, fights }],
//            taunts: { failed, improved }, outcomes: [the Swings table's outcome columns], pulls: [{ time, player, mob, hits }] }
//   Each field given must be what the tab shows. The "extra" cases (checkExtra) are merged on the merge page over their
//   window and checked as above, with their downloaded master log (a lone log, which makes none, with its own file);
// - on a raid page (checkStored): the manifest says the tanking is stored, each tanking-N.json is the engine's, and the
//   engine's agrees with its actions and the stored master log as above; a raid merged before the tab (its manifest
//   without "tanking") says so on raid.html?tab=tanking (checkOld; tanking-old.png).
const fs = require('fs');
const path = require('path');
const { showView } = require('./views.cjs');

const VIEW = '[data-view="tanking"]';
// Core/Tanking.cs: EarlySeconds, PullGap, DiedWithin, PullLead, LandingBefore and LandingAfter.
const EARLY = 30, GAP = 6, DIED = 20, LEAD = 10, BEFORE = 12, AFTER = 1;
// Tanking.Hit ... Invulnerable, as the Swings table heads them.
const OUTCOMES = ['Hit', 'Miss', 'Parry', 'Riposte', 'Block', 'Shield block', 'Dodge', 'Absorbed', 'Invulnerable'];
// Core/AggroAbilities.cs: each landing the log shows after the player's name, and the entries it can be.
const LANDINGS = {
  ' is fueled by the Rage of Rallos Zek.': ['Rage of Rallos Zek'],
  ' feels the strong desire to provoke their enemies.': ['Rageful Provocation', 'Untamed Provocation'],
  ' assumes a mocking demeanor.': ['Mocking of Lanys'],
  ' has been filled with a spirit of rage.': ['Spirit of Rage Discipline'],
  '\'s body shivers with dark energy.': ['Gift of Iglum', 'Gift of Lanys', 'Gift of the Soulbleeder', 'Gift of the Wailing Three', 'Gift of Draygun'],
  ' is surrounded by the preservation of Marr.': ['Preservation of Marr'],
  ' is surrounded by the ward of Tunare.': ['Preservation of Tunare']
};
// RaidSide.Pet's words.
const PET_WORDS = ['pet', 'warder', 'ward', 'familiar'];
const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const LINE = /^\[\w{3} (\w{3}) (\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})\] (.*)$/;
// EqParser's melee hits and misses, as the master log writes them (third person, the game's verbs).
const MELEE = /^(.+?) (slashes|bashes|crushes|punches|smashes|backstabs|bites|claws|cleaves|gores|hits|kicks|mauls|pierces|reaves|rends|shoots|slams|slices|smites|stabs|stings|strikes|sweeps|frenzies on) (.+?) for (\d+) points? of damage\.(?: \((.*)\))?$/;
const DEFENSE = /^(.+?) tries to (slash|bash|crush|punch|smash|backstab|bite|claw|cleave|gore|hit|kick|maul|pierce|reave|rend|shoot|slam|slice|smite|stab|sting|strike|sweep|frenzy on) (.+?), but (.+?)!(?: \((.*)\))?$/;
const FAILED = /^(.+?) failed to taunt (.+?)\.$/;
const IMPROVED = /^(.+?) is focused on attacking (.+?) due to an improved taunt\.$/;

const lower = (s) => String(s ?? '').toLowerCase();
const count = (n) => Math.round(n).toLocaleString('en-US');
const seconds = (stamp) => Date.parse(`${stamp.replace(' ', 'T')}Z`) / 1000;
const add = (map, key, n = 1) => map.set(key, (map.get(key) ?? 0) + n);
// What multiset a has beyond b, as [key, how many more].
const minus = (a, b) => [...a].flatMap(([k, n]) => n > (b.get(k) ?? 0) ? [[k, n - (b.get(k) ?? 0)]] : []);
const ordered = (rows, at = (x) => x[0]) => rows.every((x, i) => !i || at(rows[i - 1]) <= at(x));

// The facts file beside the config, or null.
function factsFile(configPath) {
  const file = path.join(path.dirname(configPath), 'local-data', 'tanking.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : null;
}

// ---------- The data ----------

// Every fight's tanking, with the same fight's actions and its mobs in the fight picker (once the picker has its first pick).
async function gather(page) {
  await page.waitForFunction(() => !!window.ForgeViews?.segments?.breakdown?.(), null, { timeout: 120000 });
  return page.evaluate(async () => {
    const seg = window.ForgeViews.segments.data();
    const { call } = window.ForgeViews.segments.breakdown();
    const out = [];
    for (const f of seg.fights) {
      const [t, a] = await Promise.all([call('tanking', { number: f.number }), call('actions', { number: f.number })]);
      out.push({ number: f.number, start: f.start, mobs: f.mobs.map((m) => m.name), t,
        a: a && { names: a.names, raid: a.raid, uses: a.uses, deaths: a.deaths, seconds: a.seconds, start: a.start } });
    }
    return out;
  });
}

// Checks each fight's tanking ({ number, start, mobs: the picker's mob names, t: tanking, a: actions }); returns the
// problems, what countLog needs of each fight and the totals.
function check(fights) {
  const problems = [];
  const summaries = [];
  const r = { fights: fights.length, swings: 0, hits: 0, damage: 0, aggro: 0, keyed: 0, landings: 0, failed: 0, improved: 0,
    mobs: 0, pulls: 0, pullsDied: 0, early: 0, bytes: 0, largest: 0, classes: {} };
  for (const f of fights) {
    const mine = [];
    const bad = (what) => { if (mine.length < 10) mine.push(`fight ${f.number}: ${what}`); };
    const d = f.t, a = f.a;
    if (!d || !a) { problems.push(`fight ${f.number}: no ${d ? 'actions' : 'tanking'}`); continue; }
    const size = JSON.stringify(d).length;
    r.bytes += size;
    r.largest = Math.max(r.largest, size);
    if (d.number !== f.number) bad(`numbered ${d.number}`);
    if (d.start !== f.start || d.start !== a.start) bad(`starts ${d.start}, the picker's fight ${f.start}, its actions ${a.start}`);
    if (d.seconds !== a.seconds) bad(`lasts ${d.seconds} s, its actions ${a.seconds} s`);
    const name = (i) => Number.isInteger(i) && i >= 0 && i < d.names.length;
    const text = (i) => lower(d.names[i]);
    const time = (at) => Number.isInteger(at) && at >= 0 && at < d.seconds;
    if (new Set(d.names.map(lower)).size !== d.names.length) bad('a name is in its names twice');
    // The raid's side (RaidSide.Ours) and its players (RaidSide.Players): the fight's pets are the tanking's own.
    const raid = new Set(a.raid.map((i) => lower(a.names[i])));
    const pets = new Set(d.pets.map(([p]) => text(p)));
    const isPet = (n) => {
      if (pets.has(n)) return true;
      let at = n.indexOf('`s ');
      if (at < 0) at = n.indexOf('\'s ');
      if (at <= 0) return false;
      const what = n.slice(at + 3);
      return raid.has(n.slice(0, at)) || PET_WORDS.includes(what.slice(what.lastIndexOf(' ') + 1));
    };
    const players = new Set([...raid].filter((n) => !isPet(n)));
    for (const p of d.pets) if (p.length !== 2 || !name(p[0]) || !name(p[1]) || p[0] === p[1]) { bad(`pet row ${JSON.stringify(p)}`); break; }
    for (const k of d.keys) if (k.length !== 2 || ![0, 1, 2].includes(k[0]) || !name(k[1])) { bad(`key row ${JSON.stringify(k)}`); break; }
    const keys = new Set(d.keys.map((k) => k[1]));
    const segMob = (n) => f.mobs.findIndex((m) => m !== null && lower(m) === n);

    // The swings: [mob, attacker, defender, outcome, swings, damage, biggest], by defender, attacker and outcome.
    const swings = new Map();
    let last = null;
    for (const s of d.swings) {
      const [mob, att, def, outcome, n, damage, biggest] = s;
      if (s.length !== 7 || !Number.isInteger(mob) || mob < -1 || mob >= f.mobs.length || !name(att) || !name(def) || att === def ||
        !Number.isInteger(outcome) || outcome < 0 || outcome > 8 || !Number.isInteger(n) || n < 1 ||
        !(outcome === 0 ? biggest >= 0 && biggest <= damage && damage <= biggest * n : damage === 0 && biggest === 0)) {
        bad(`swing row ${JSON.stringify(s)}`);
        continue;
      }
      if (raid.has(text(att))) bad(`${d.names[att]} is the raid's, but has swings at ${d.names[def]}`);
      if (!raid.has(text(def))) bad(`${d.names[def]} isn't the raid's, but has swings from ${d.names[att]}`);
      if (mob !== segMob(text(att))) bad(`${d.names[att]}'s swings are the picker's mob ${mob}, not ${segMob(text(att))}`);
      const key = [def, att, outcome];
      if (last && !(last[0] < def || last[0] === def && (last[1] < att || last[1] === att && last[2] < outcome))) {
        bad(`the swing rows aren't in order (or one is there twice) at ${JSON.stringify(s)}`);
      }
      last = key;
      swings.set(`${text(att)}|${text(def)}|${outcome}`, [n, damage, biggest]);
      r.swings += n;
      if (outcome === 0) { r.hits += n; r.damage += damage; }
    }

    // The tanks: [tank, class or -1], each once.
    const tanks = new Map();
    for (const t of d.tanks) {
      if (t.length !== 2 || !name(t[0]) || ![-1, 0, 1, 2].includes(t[1]) || tanks.has(t[0])) { bad(`tank row ${JSON.stringify(t)}`); continue; }
      tanks.set(t[0], t[1]);
      if (t[1] >= 0) r.classes[d.names[t[0]]] = t[1];
    }

    // The aggro uses: exactly the players' spells begun and abilities activated of the list's names (AggroAbilities.Find
    // doesn't depend on the class, so a spell is on the list for every use or none), plus the landings.
    const aggro = new Map();
    const listed = new Set();
    const landings = [];
    for (const x of d.aggro) {
      const [at, who, spell, key, how] = x;
      if (x.length !== 5 || !time(at) || !name(who) || !name(spell) || !(key === -1 || keys.has(key)) || ![0, 1, 2].includes(how)) {
        bad(`aggro row ${JSON.stringify(x)}`);
        continue;
      }
      if (!players.has(text(who))) bad(`${d.names[who]} used ${d.names[spell]}, but isn't one of the raid's players`);
      if (!tanks.has(who)) bad(`${d.names[who]} used ${d.names[spell]}, but isn't among the tanks`);
      if (how < 2) {
        listed.add(text(spell));
        add(aggro, `${at}|${text(who)}|${text(spell)}|${how}`);
      } else landings.push({ at, who: text(who), entry: d.names[spell] });
      r.aggro++;
      if (key >= 0) r.keyed++;
    }
    r.landings += landings.length;
    if (!ordered(d.aggro)) bad('the aggro rows aren\'t in time order');
    const begun = new Map();
    for (const [at, actor, spell, kind] of a.uses) {
      if (spell < 0 || !players.has(lower(a.names[actor])) || !listed.has(lower(a.names[spell]))) continue;
      add(begun, `${at}|${lower(a.names[actor])}|${lower(a.names[spell])}|${kind}`);
    }
    const unseen = minus(begun, aggro), made = minus(aggro, begun);
    if (unseen.length) bad(`${unseen.length} aggro uses in its actions aren't in the tanking, e.g. ${unseen[0][0]}`);
    if (made.length) bad(`${made.length} aggro uses aren't in its actions, e.g. ${made[0][0]}`);

    // The taunts: [at, actor, mob, improved], every one in the fight.
    const taunts = new Map();
    for (const x of d.taunts) {
      const [at, actor, mob, improved] = x;
      if (x.length !== 4 || !time(at) || !name(actor) || !name(mob) || ![0, 1].includes(improved)) { bad(`taunt row ${JSON.stringify(x)}`); continue; }
      if (raid.has(text(actor)) && !tanks.has(actor)) bad(`${d.names[actor]} taunted, but isn't among the tanks`);
      add(taunts, `${at}|${text(actor)}|${text(mob)}|${improved}`);
      if (improved) r.improved++; else r.failed++;
    }
    if (!ordered(d.taunts)) bad('the taunt rows aren\'t in time order');

    // The mobs: [mob, main tank, swings at the tank, swings at anyone, first swing or hit, the tank's first aggro use, picker's mob].
    const mobs = new Map();
    for (const m of d.mobs) {
      const [mob, tank, atTank, all, first, tankFirst, seg] = m;
      if (m.length !== 7 || !name(mob) || !name(tank) || mobs.has(mob) || !(atTank >= 1 && atTank <= all) || !time(first) ||
        !(tankFirst === -1 || time(tankFirst)) || seg !== segMob(text(mob))) {
        bad(`mob row ${JSON.stringify(m)}`);
        continue;
      }
      mobs.set(mob, m);
      if (raid.has(text(mob)) || !raid.has(text(tank))) bad(`${d.names[mob]}'s main tank is ${d.names[tank]}`);
      if (!tanks.has(tank)) bad(`${d.names[tank]} main-tanked ${d.names[mob]}, but isn't among the tanks`);
      const rows = d.swings.filter((s) => s[1] === mob);
      const at = rows.filter((s) => s[2] === tank).reduce((n, s) => n + s[4], 0);
      const every = rows.reduce((n, s) => n + s[4], 0);
      if (atTank > at || all > every) bad(`${d.names[mob]} swung ${atTank} times at ${d.names[tank]} of ${all}, but its swing rows hold ${at} of ${every}`);
      const want = d.aggro.find((x) => x[1] === tank && x[0] >= first - LEAD)?.[0] ?? -1;
      if (tankFirst !== want) bad(`${d.names[tank]}'s first aggro use for ${d.names[mob]} is at ${tankFirst}, not ${want}`);
    }
    r.mobs += mobs.size;
    if (!ordered(d.mobs, (m) => m[4])) bad('the mob rows aren\'t in order of their first swing or hit');

    // The aggro pulls: [at, last hit, mob, player, hits, swings, damage, death, died at, their first damage to it].
    const deaths = a.deaths.map(([at, who]) => ({ at, who: lower(a.names[who]) }));
    const lastHit = new Map();
    for (const p of d.pulls) {
      const [at, end, mob, victim, hits, aimed, damage, death, died, firstOn] = p;
      const m = mobs.get(mob);
      if (p.length !== 10 || !time(at) || !time(end) || end < at || !m || !name(victim) || victim === m[1] || !(hits >= 1 && hits <= aimed) ||
        !(damage >= 0) || !(firstOn === -1 || time(firstOn))) {
        bad(`pull row ${JSON.stringify(p)}`);
        continue;
      }
      if (!raid.has(text(victim))) bad(`${d.names[mob]} pulled ${d.names[victim]}, who isn't the raid's`);
      const rows = d.swings.filter((s) => s[1] === mob && s[2] === victim && s[3] === 0);
      if (hits > rows.reduce((n, s) => n + s[4], 0) || damage > rows.reduce((n, s) => n + s[5], 0)) {
        bad(`${d.names[mob]}'s pull of ${d.names[victim]} at ${at} has more hits or damage than its swing rows`);
      }
      const pair = `${mob}|${victim}`;
      if (lastHit.has(pair) && at - lastHit.get(pair) <= GAP) bad(`${d.names[mob]}'s pulls of ${d.names[victim]} at ${lastHit.get(pair)} and ${at} are one`);
      lastHit.set(pair, end);
      const first = deaths.findIndex((x) => x.who === text(victim) && x.at >= at && x.at <= end + DIED);
      if (death !== first || died !== (first >= 0 ? deaths[first].at : -1)) {
        bad(`${d.names[victim]}'s death after ${d.names[mob]}'s pull at ${at} is ${death} at ${died}, not ${first}`);
      }
      if (death >= 0) r.pullsDied++;
    }
    r.pulls += d.pulls.length;
    if (!ordered(d.pulls)) bad('the pulls aren\'t in time order');

    // The early deaths: every player's death in the first 30 seconds, and later ones soon after their killer's first swing
    // or hit (or before it: a mob that killed with a spell before it swung or was hit).
    const early = new Set();
    for (const e of d.early) {
      const { at, who, killer, death, pull, firstDamage, firstOn, hits, uses } = e;
      const x = deaths[death];
      const from = Math.max(0, pull - LEAD);
      if (!time(at) || !name(who) || !(killer === -1 || name(killer)) || !x || x.at !== at || x.who !== text(who) ||
        !(at <= EARLY ? pull === 0 : killer >= 0 && time(pull) && at - pull <= EARLY) ||
        !(firstDamage === -1 || firstDamage >= from && firstDamage <= at) || !(firstOn === -1 || firstOn >= 0 && firstOn <= at) ||
        !(hits >= 0) || !Array.isArray(uses) || early.has(death)) {
        bad(`early death ${JSON.stringify({ ...e, uses: uses?.length })}`);
        continue;
      }
      early.add(death);
      if (!players.has(text(who)) || pets.has(text(who))) bad(`${d.names[who]} died early but isn't one of the raid's players`);
      const want = new Map(), got = new Map();
      for (const [t, actor, spell] of a.uses) {
        if (spell >= 0 && t >= from && t <= at && lower(a.names[actor]) === text(who)) add(want, `${t}|${lower(a.names[spell])}`);
      }
      for (const u of uses) {
        if (u.length !== 3 || !name(u[1]) || u[0] < from || u[0] > at || u[2] !== (listed.has(text(u[1])) ? 1 : 0)) bad(`${d.names[who]}'s use ${JSON.stringify(u)}`);
        add(got, `${u[0]}|${text(u[1])}`);
      }
      const missed = minus(want, got), extra = minus(got, want);
      if (missed.length || extra.length) {
        bad(`${d.names[who]}'s uses before dying at ${at} miss ${missed.map(([k]) => k).slice(0, 3).join(', ') || 'none'}, and have ${extra.map(([k]) => k).slice(0, 3).join(', ') || 'none'} besides`);
      }
    }
    deaths.forEach((x, i) => {
      if (x.at <= EARLY && players.has(x.who) && !early.has(i)) bad(`${x.who} died ${x.at} s in, but isn't an early death`);
    });
    r.early += d.early.length;
    if (!ordered(d.early, (e) => e.at)) bad('the early deaths aren\'t in time order');

    problems.push(...mine);
    summaries.push({ number: f.number, start: d.start, seconds: d.seconds, raid, players, swings, taunts, landings,
      starts: d.aggro.filter((x) => x[4] < 2).map(([at, who, spell]) => ({ at, who: text(who), spell: text(spell) })) });
    if (problems.length > 40) break;
  }
  return { problems, fights: summaries, r };
}

async function checkData(page) {
  return check(await gather(page));
}

// ---------- The master log ----------

// What the clause after "but" is: Tanking's outcome, or -1.
function outcomeOf(clause, defender) {
  if (clause === 'misses') return 1;
  if (!clause.startsWith(defender)) return -1;
  return { ' parries': 2, ' ripostes': 3, ' blocks': 4, ' blocks with their shield': 5, ' blocks with their staff': 5, ' dodges': 6,
    '\'s magical skin absorbs the blow': 7, ' is invulnerable': 8 }[clause.slice(defender.length).replace(/ with (?:his|her|its) /, ' with their ')] ?? -1;
}

// A lone log's lines about its owner (YOU) in the third person, as a master log has them: the mobs' swings and how they ended.
function thirdPerson(text, name) {
  const yours = { parry: 'parries', riposte: 'ripostes', block: 'blocks', dodge: 'dodges' };
  return text.split(/\r?\n/).map((line) => !line.includes('YOU') ? line : line
    .replace(/^(\[[^\]]+\] .+? (?:tries to (?:frenzy on|\w+)|\w+(?: on)?)) YOU(?=,| for \d)/, `$1 ${name}`)
    .replace(/, but YOU (parry|riposte|block|dodge)( with your (?:shield|staff))?!/, (_, verb, what) => `, but ${name} ${yours[verb]}${what ? what.replace('your', 'their') : ''}!`)
    .replace(/, but YOUR magical skin absorbs the blow!/, `, but ${name}'s magical skin absorbs the blow!`)
    .replace(/, but YOU are INVULNERABLE!/, `, but ${name} is INVULNERABLE!`)).join('\n');
}

// The master log's lines in each fight (check's summaries) against its swings, taunts and landings.
function countLog(text, fights) {
  const problems = [];
  const r = { swingLines: 0, tauntLines: 0, landingLines: 0, landingsChecked: 0, landingsUnknown: 0, otherDefense: 0 };
  const lines = [];
  for (const line of text.split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (m) lines.push([Date.UTC(+m[6], MONTHS[m[1]] - 1, +m[2], +m[3], +m[4], +m[5]) / 1000, m[7]]);
  }
  const from = (t) => {
    let lo = 0, hi = lines.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid][0] < t) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
  const suffixes = Object.entries(LANDINGS).map(([s, entries]) => [lower(s), entries.map(lower)]);
  const landingOf = new Map(suffixes.flatMap(([s, entries]) => entries.map((e) => [e, s])));
  for (const f of fights) {
    const bad = (what) => problems.push(`fight ${f.number}: ${what}`);
    const start = seconds(f.start);
    const seen = new Map();
    const taunts = new Map();
    const landed = [];
    for (let i = from(start); i < lines.length && lines[i][0] < start + f.seconds; i++) {
      const at = lines[i][0] - start;
      const body = lines[i][1];
      let m;
      if ((m = MELEE.exec(body))) {
        const att = lower(m[1]), def = lower(m[3]);
        if (f.raid.has(att) || !f.raid.has(def)) continue;
        const row = seen.get(`${att}|${def}|0`) ?? seen.set(`${att}|${def}|0`, [0, 0, 0]).get(`${att}|${def}|0`);
        row[0]++;
        row[1] += Number(m[4]);
        row[2] = Math.max(row[2], Number(m[4]));
        r.swingLines++;
      } else if ((m = DEFENSE.exec(body))) {
        const att = lower(m[1]), def = lower(m[3]);
        if (f.raid.has(att) || !f.raid.has(def)) continue;
        const outcome = outcomeOf(lower(m[4]), def);
        if (outcome < 0) { r.otherDefense++; continue; }
        const key = `${att}|${def}|${outcome}`;
        (seen.get(key) ?? seen.set(key, [0, 0, 0]).get(key))[0]++;
        r.swingLines++;
      } else if ((m = FAILED.exec(body))) {
        add(taunts, `${at}|${lower(m[1])}|${lower(m[2])}|0`);
        r.tauntLines++;
      } else if ((m = IMPROVED.exec(body))) {
        add(taunts, `${at}|${lower(m[2])}|${lower(m[1])}|1`);
        r.tauntLines++;
      } else {
        const said = lower(body);
        const s = suffixes.find(([suffix]) => said.endsWith(suffix) && said.length > suffix.length);
        if (s) landed.push({ at, who: said.slice(0, -s[0].length), suffix: s[0], entries: s[1] });
      }
    }

    // Every mob, player and outcome: the swings, and the hits' damage and biggest hit.
    const wrong = [];
    for (const key of new Set([...seen.keys(), ...f.swings.keys()])) {
      const log = seen.get(key) ?? [0, 0, 0], tab = f.swings.get(key) ?? [0, 0, 0];
      if (log.join() !== tab.join()) wrong.push(`${key} ${tab.join('/')} (the log ${log.join('/')})`);
    }
    if (wrong.length) bad(`${wrong.length} of the mobs' swings at a player (swings/damage/biggest) aren't the master log's: ${wrong.slice(0, 3).join('; ')}`);
    const missing = minus(taunts, f.taunts), extra = minus(f.taunts, taunts);
    if (missing.length || extra.length) {
      bad(`the taunts miss ${missing.map(([k]) => k).slice(0, 3).join(', ') || 'none'} and have ${extra.map(([k]) => k).slice(0, 3).join(', ') || 'none'} besides`);
    }

    // The aggro abilities seen landing: at a landing line, and each landing line a use unless its start was seen.
    for (const x of f.landings) {
      const suffix = landingOf.get(lower(x.entry));
      if (!suffix) { r.landingsUnknown++; continue; }
      r.landingsChecked++;
      if (!landed.some((l) => l.at === x.at && l.who === x.who && l.suffix === suffix)) bad(`${x.who}'s ${x.entry} landing at ${x.at} has no line in the master log`);
    }
    for (const l of landed) {
      if (!f.players.has(l.who)) continue;
      r.landingLines++;
      if (l.at < BEFORE || l.at + AFTER >= f.seconds) continue;
      const row = f.landings.some((x) => x.at === l.at && x.who === l.who && l.entries.includes(lower(x.entry)));
      const started = f.starts.some((s) => s.who === l.who && s.at >= l.at - BEFORE && s.at <= l.at + AFTER && l.entries.some((e) => s.spell.startsWith(e)));
      if (row === started) bad(`${l.who}'s landing at ${l.at} (${l.suffix.trim()}) is ${row ? 'a use, though they were seen starting it' : 'no use, and they weren\'t seen starting it'}`);
    }
    if (problems.length > 40) break;
  }
  return { problems, r };
}

// ---------- The tab ----------

// Waits for the tab to be drawn (its stats, or a notice instead); false if it isn't.
const drawn = (page, timeout = 120000) => page.waitForFunction((sel) => {
  const v = document.querySelector(sel);
  return !!v && !v.hidden && !v.querySelector('.ac-loading') && !!v.querySelector('.ac-stats, .notice');
}, VIEW, { timeout }).then(() => true, () => false);

// Clicks every "Show all" in the tab (each one draws it again) so its tables are whole.
async function showAll(page) {
  for (let i = 0; i < 8; i++) {
    const more = page.locator(`${VIEW} button.more`);
    const n = await more.count();
    if (!n) return;
    await more.first().click({ timeout: 30000 }).catch(() => more.first().dispatchEvent('click'));
    await page.waitForFunction(([sel, n]) => {
      const v = document.querySelector(sel);
      return !!v.querySelector('.ac-stats') && !v.querySelector('.ac-loading') && v.querySelectorAll('button.more').length < n;
    }, [VIEW, n], { timeout: 60000 }).catch(() => {});
  }
}

// Ticks "Include tanks and pets" (which draws the tab again); whether it's ticked.
async function everyPull(page) {
  const box = page.locator(`${VIEW} input.tk-all`);
  if (!await box.count()) return false;
  if (!await page.locator(`${VIEW} input.tk-all:checked`).count()) {
    await box.click({ timeout: 30000 }).catch(() => box.dispatchEvent('click'));
  }
  return page.waitForFunction((sel) => !!document.querySelector(`${sel} input.tk-all:checked`) && !document.querySelector(`${sel} .ac-loading`),
    VIEW, { timeout: 60000 }).then(() => true, () => false);
}

// What the whole pick should show, worked out from the tanking as tanking.js does.
function expected(page) {
  return page.evaluate(async () => {
    const segments = window.ForgeViews.segments;
    const pick = segments.breakdown();
    if (!pick) return null;
    const seg = segments.data();
    const lower = (s) => String(s ?? '').toLowerCase();
    const w = { fights: pick.fights.length, whole: pick.fights.every((f) => !f.mobs), swings: 0, hits: 0, damage: 0, aggro: 0, ticks: 0,
      bars: 0, tankRows: 0, failed: 0, improved: 0, pulls: 0, pullsAll: 0, pullHits: 0, early: 0 };
    const people = new Map(), lanes = new Set(), outcomes = new Set();
    for (const f of pick.fights) {
      const d = await pick.call('tanking', { number: f.number });
      if (!d) return { old: f.number };
      const name = (i) => lower(d.names[i]);
      const pets = new Set(d.pets.map(([p]) => p));
      const classes = new Map(d.tanks.map(([t, c]) => [t, c]));
      const mobs = seg.fights.find((s) => s.number === f.number)?.mobs ?? [];
      for (const [, , def, outcome, n, damage] of d.swings) {
        const p = people.get(name(def)) ?? people.set(name(def), { swings: 0, pet: false }).get(name(def));
        p.swings += n;
        if (pets.has(def)) p.pet = true;
        outcomes.add(outcome);
        w.swings += n;
        if (outcome === 0) { w.hits += n; w.damage += damage; }
      }
      for (const [t] of d.tanks) {
        const uses = d.aggro.filter((x) => x[1] === t).length;
        const taunts = d.taunts.filter((x) => x[1] === t);
        const tanked = d.mobs.filter((m) => m[1] === t);
        if (!uses && !taunts.length && !tanked.length) continue;
        w.tankRows++;
        lanes.add(name(t));
        w.aggro += uses;
        w.ticks += uses + taunts.length;
        w.failed += taunts.filter((x) => !x[3]).length;
        w.improved += taunts.filter((x) => x[3]).length;
        w.bars += tanked.filter((m) => m[6] >= 0 && mobs[m[6]]).length;
      }
      for (const p of d.pulls) {
        w.pullsAll++;
        w.pullHits += p[4];
        if (!pets.has(p[3]) && !((classes.get(p[3]) ?? -1) >= 0)) w.pulls++;
      }
      w.early += d.early.length;
    }
    return { ...w, people: people.size, pets: [...people].filter(([, p]) => p.pet).map(([n]) => n).sort(), lanes: [...lanes].sort(),
      outcomes: [...outcomes].sort((a, b) => a - b) };
  });
}

async function checkViews(page, folder) {
  const problems = [];
  const r = {};
  const root = page.locator(VIEW);
  // Everything picked.
  await page.evaluate(() => window.ForgeViews.segments.set(''));
  await page.waitForFunction(() => {
    const s = window.ForgeViews.segments;
    const pick = s.breakdown();
    return !!pick && pick.fights.length === s.data().fights.length && pick.fights.every((f) => !f.mobs);
  }, null, { timeout: 60000 }).catch(() => {});
  const want = await expected(page);
  if (!want || want.old) return { r, problems: [want ? `fight ${want.old} has no tanking` : 'nothing is picked'] };
  r.want = { ...want, pets: want.pets.length, lanes: want.lanes.length };
  const stats = () => root.locator('.ac-stat .v').allInnerTexts();
  const size = page.viewportSize();
  // The tab keeps "Include tanks and pets" until the next merge: start without it.
  await showView(page, 'tanking');
  if (await drawn(page) && await root.locator('input.tk-all:checked').count()) {
    await root.locator('input.tk-all').click();
    await page.waitForFunction((sel) => !!document.querySelector(`${sel} input.tk-all:not(:checked)`) && !document.querySelector(`${sel} .ac-loading`),
      VIEW, { timeout: 60000 }).catch(() => {});
  }

  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    const label = `${width} wide`;
    await showView(page, 'tanking');
    if (!await drawn(page) || !await root.locator('.ac-stats').count()) {
      problems.push(`${label}: the tab didn't draw: ${(await root.innerText()).slice(0, 300)}`);
      return { r, problems };
    }
    for (const error of await root.locator('.notice.error').allInnerTexts()) problems.push(`${label}: it says ${error}`);
    if (!await root.locator('p.tk-caveat').count() || !await root.locator('p.tk-gear').count()) problems.push(`${label}: no caveat about hate or gear`);
    // The lanes are drawn on the next animation frame.
    if (want.ticks) await root.locator('.ac-chart .ac-tick').first().waitFor({ state: 'attached', timeout: 10000 }).catch(() => {});
    const wide = await page.evaluate((sel) => {
      const v = document.querySelector(sel);
      const over = (e) => e.scrollWidth > e.clientWidth + 1;
      return { view: over(v), boxes: [...v.querySelectorAll('.ac-table-box, .ac-chart')].filter(over).map((b) => b.querySelector('table')?.className ?? 'lanes') };
    }, VIEW);
    if (wide.view || wide.boxes.length) problems.push(`${label}: wider than the page: ${wide.view ? 'the tab' : wide.boxes.join(', ')}`);
    const shown = await stats();
    const stat = [want.swings, want.aggro, want.pulls, want.early].map(count);
    if (shown.join('|') !== stat.join('|')) problems.push(`${label}: the stats say ${shown.join(', ')}, not ${stat.join(', ')}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await root.screenshot({ path: path.join(folder, width === 1280 ? 'tanking.png' : `tanking-${width}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 1000 });
  await showView(page, 'tanking');
  await drawn(page);
  await showAll(page);

  // Swings at the raid: everyone swung at, the most first and the pets last, adding up to the data.
  const avoid = await root.locator('table.tk-avoid tbody tr[data-actor]').evaluateAll((rows) => rows.map((tr) => ({ name: tr.dataset.actor,
    swings: Number(tr.dataset.swings), hits: Number(tr.dataset.hits), damage: Number(tr.dataset.damage), pet: tr.hasAttribute('data-pet') })));
  const sum = (list, key) => list.reduce((n, x) => n + x[key], 0);
  r.avoid = { rows: avoid.length, pets: avoid.filter((x) => x.pet).length, swings: sum(avoid, 'swings'), hits: sum(avoid, 'hits'), damage: sum(avoid, 'damage') };
  if (avoid.length !== want.people || r.avoid.swings !== want.swings || r.avoid.hits !== want.hits || r.avoid.damage !== want.damage) {
    problems.push(`Swings at the raid lists ${avoid.length} (${r.avoid.swings} swings, ${r.avoid.hits} hits, ${r.avoid.damage} damage), the data ${want.people} (${want.swings}, ${want.hits}, ${want.damage})`);
  }
  const pets = avoid.filter((x) => x.pet).map((x) => x.name.toLowerCase()).sort();
  if (pets.join('|') !== want.pets.join('|')) problems.push(`Swings at the raid marks ${pets.join(', ') || 'nobody'} as pets, not ${want.pets.join(', ') || 'nobody'}`);
  const firstPet = avoid.findIndex((x) => x.pet);
  if (firstPet >= 0 && avoid.slice(firstPet).some((x) => !x.pet)) problems.push('Swings at the raid lists a player after the pets');
  const people = avoid.filter((x) => !x.pet);
  if (people.some((x, i) => i && people[i - 1].swings < x.swings)) problems.push('Swings at the raid doesn\'t list the most swung at first');
  const heads = await root.locator('table.tk-avoid thead th').allTextContents();
  const columns = heads.slice(2, -3);
  r.outcomes = columns;
  if (columns.join('|') !== want.outcomes.map((o) => OUTCOMES[o]).join('|')) {
    problems.push(`Swings at the raid has the columns ${columns.join(', ')}, not ${want.outcomes.map((o) => OUTCOMES[o]).join(', ')}`);
  }

  // The lanes: one per tank, a mark per aggro use and taunt, a bar per mob tanked.
  if (want.ticks) {
    await page.waitForFunction(([sel, n]) => document.querySelectorAll(`${sel} .ac-chart .ac-tick`).length >= n, [VIEW, want.ticks], { timeout: 10000 }).catch(() => {});
  }
  const lanes = await root.locator('.ac-chart g.ac-lane').evaluateAll((list) => list.map((g) => {
    const tip = g.querySelector('text.ac-label')?.getAttribute('data-tip') ?? '';
    return { name: tip.slice(0, tip.indexOf(': ')).toLowerCase(), ticks: g.querySelectorAll('rect.ac-tick').length, bars: g.querySelectorAll('rect.ac-bar.tk-tanked').length };
  }));
  r.lanes = { lanes: lanes.length, ticks: sum(lanes, 'ticks'), bars: sum(lanes, 'bars') };
  if (lanes.map((l) => l.name).sort().join('|') !== want.lanes.join('|')) problems.push(`the lanes are ${lanes.map((l) => l.name).join(', ')}, not ${want.lanes.join(', ')}`);
  if (r.lanes.ticks !== want.ticks || r.lanes.bars !== want.bars) {
    problems.push(`the lanes have ${r.lanes.ticks} marks and ${r.lanes.bars} bars, not ${want.ticks} and ${want.bars}`);
  }

  // The tanks' rows: every aggro use, and the taunts.
  const tanks = await tankRows(page);
  const taunts = (key) => tanks.reduce((n, x) => n + x[key], 0);
  r.tanks = { rows: tanks.length, uses: sum(tanks, 'uses'), failed: taunts('failed'), improved: taunts('improved') };
  if (tanks.length !== want.tankRows || r.tanks.uses !== want.aggro) problems.push(`the tanks' table has ${tanks.length} rows and ${r.tanks.uses} uses, not ${want.tankRows} and ${want.aggro}`);
  if (r.tanks.failed !== want.failed || r.tanks.improved !== want.improved) {
    problems.push(`the tanks' table shows ${r.tanks.failed} failed and ${r.tanks.improved} improved taunts, not ${want.failed} and ${want.improved}`);
  }
  if (tanks.some((x) => !/^[+-]/.test(x.keys) && x.keys !== '')) problems.push('a tank\'s key abilities aren\'t marked used or not');

  // Aggro pulls, the tanks and pets left out and then in; the early deaths.
  r.pulls = await root.locator('table.tk-pulls tbody tr').count();
  if (r.pulls !== want.pulls) problems.push(`Aggro pulls lists ${r.pulls}, not ${want.pulls}`);
  if (!await everyPull(page)) problems.push('"Include tanks and pets" didn\'t take');
  await showAll(page);
  const all = await root.locator('table.tk-pulls tbody tr').evaluateAll((rows) => rows.map((tr) => Number(tr.dataset.hits)));
  r.pullsAll = { rows: all.length, hits: all.reduce((n, h) => n + h, 0) };
  if (all.length !== want.pullsAll || r.pullsAll.hits !== want.pullHits) {
    problems.push(`Aggro pulls with the tanks and pets lists ${all.length} (${r.pullsAll.hits} hits), not ${want.pullsAll} (${want.pullHits})`);
  }
  const third = (await stats())[2];
  if (third !== count(want.pullsAll)) problems.push(`with the tanks and pets, the Aggro pulls stat says ${third}, not ${count(want.pullsAll)}`);
  r.early = await root.locator('table.tk-early tbody tr').count();
  if (r.early !== want.early) problems.push(`Early deaths lists ${r.early}, not ${want.early}`);

  // A death opens in the Deaths tab.
  let death = root.locator('table.tk-early tbody tr:has(button.ac-cross)').first();
  let who = 'data-who', index = 'data-death';
  if (!await death.count()) {
    death = root.locator('table.tk-pulls tbody tr[data-died]:has(button.ac-cross)').first();
    who = 'data-player';
    index = 'data-died';
  }
  if (await death.count()) {
    const row = { fight: await death.getAttribute('data-fight'), death: await death.getAttribute(index), who: await death.getAttribute(who) };
    await death.locator('button.ac-cross').first().click();
    const opened = await page.locator(`#deaths-view .dt-detail[data-death="${row.fight}/${row.death}"]`).waitFor({ timeout: 60000 }).then(() => true, () => false);
    const selected = await page.evaluate(() => window.ForgeViews.deaths.current()?.selected?.who ?? null);
    r.deathLink = { ...row, opened, selected };
    if (!opened || lower(selected) !== lower(row.who)) problems.push(`${row.who}'s death ${row.fight}/${row.death} opened ${opened ? `${selected}'s` : 'nothing'} in the Deaths tab`);
    await showView(page, 'tanking');
    await drawn(page);
  } else r.deathLink = null;

  // A pull's time opens the Events tab on its fight, the mob's lines at the player.
  const pull = root.locator('table.tk-pulls tbody tr').first();
  if (await pull.count()) {
    const row = { fight: Number(await pull.getAttribute('data-fight')), mob: await pull.getAttribute('data-mob'),
      player: await pull.getAttribute('data-player'), hits: Number(await pull.getAttribute('data-hits')) };
    const before = await page.evaluate(() => window.ForgeViews.events?.current?.().drawn ?? 0);
    await pull.locator('button.ac-link:not(.ac-cross)').first().click();
    const opened = await page.waitForFunction(([n, mob]) => {
      const c = window.ForgeViews.events.current();
      return c.missing || c.drawn > n && c.filters.actor.toLowerCase() === mob;
    }, [before, lower(row.mob)], { timeout: 300000 }).then(() => true, () => false);
    const c = await page.evaluate(() => window.ForgeViews.events.current());
    r.pullLink = { ...row, opened, total: c.total, fight: c.focus?.fight ?? null, actor: c.filters.actor, target: c.filters.target };
    if (!opened || lower(c.filters.actor) !== lower(row.mob) || lower(c.filters.target) !== lower(row.player) || c.focus?.fight !== row.fight || !(c.total >= row.hits)) {
      problems.push(`the pull ${JSON.stringify(row)} opened Events on ${JSON.stringify({ fight: c.focus?.fight, actor: c.filters.actor, target: c.filters.target, total: c.total, missing: c.missing })}`);
    }
    await showView(page, 'tanking');
    await drawn(page);
  } else r.pullLink = null;

  // A lane's name opens the Abilities tab on them.
  const lane = root.locator('.ac-chart g.ac-lane.link').first();
  if (await lane.count()) {
    const tip = await lane.locator('text.ac-label').getAttribute('data-tip');
    const name = tip.slice(0, tip.indexOf(': '));
    await lane.dispatchEvent('click');
    const opened = await page.waitForFunction((n) => (document.querySelector('[data-view="abilities"] .ac-who h3')?.textContent ?? '').toLowerCase() === n,
      lower(name), { timeout: 60000 }).then(() => true, () => false);
    r.laneLink = { name, opened };
    if (!opened) problems.push(`${name}'s lane didn't open their abilities (the Abilities tab shows ${await page.locator('[data-view="abilities"] .ac-who h3').textContent().catch(() => 'none')})`);
    await showView(page, 'tanking');
    await drawn(page);
  } else r.laneLink = null;

  // 'forge:open' with a player marks their rows, and only theirs; without one, nobody's.
  const top = people[0]?.name;
  if (top) {
    await showView(page, 'tanking', { actor: top });
    await drawn(page);
    const marks = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} tr[data-actor], ${sel} tr[data-tank], ${sel} tr[data-player], ${sel} tr[data-who]`)]
      .map((tr) => ({ name: (tr.dataset.actor ?? tr.dataset.tank ?? tr.dataset.player ?? tr.dataset.who).toLowerCase(), on: tr.classList.contains('on') })), VIEW);
    const wrong = marks.filter((m) => m.on !== (m.name === lower(top)));
    r.marked = { actor: top, rows: marks.filter((m) => m.on).length };
    if (wrong.length || !r.marked.rows) problems.push(`'forge:open' on ${top} marks ${r.marked.rows} rows, and ${wrong.length} wrongly`);
    await showView(page, 'tanking');
    await drawn(page);
    if (await root.locator('tr.on').count()) problems.push('\'forge:open\' without a player left rows marked');
  }

  // A copied link to the tab (or a reload on it), on the whole raid, draws it.
  if (/\/raid\.html/.test(page.url())) {
    const url = new URL(page.url());
    url.search = '?tab=tanking';
    const fresh = await page.context().newPage();
    fresh.on('pageerror', (e) => problems.push(`raid.html?tab=tanking: page error ${e.message}`));
    await fresh.setViewportSize(page.viewportSize());
    await fresh.goto(url.href);
    const ok = await fresh.waitForFunction((sel) => {
      const v = document.querySelector(sel);
      return !!v?.querySelector('.ac-stats') && !v.querySelector('.ac-loading');
    }, VIEW, { timeout: 180000 }).then(() => true, () => false);
    const swings = ok ? await fresh.locator(`${VIEW} .ac-stat .v`).first().innerText() : null;
    r.fresh = { ok, swings };
    if (!ok || swings !== count(want.swings)) {
      problems.push(`raid.html?tab=tanking on a fresh page shows ${ok ? `${swings} swings, not ${count(want.swings)}` : (await fresh.locator(VIEW).innerText().catch(() => '')).slice(0, 200)}`);
    }
    await fresh.close();
  }
  await page.setViewportSize(size);
  return { r, problems };
}

// The tanks' table as shown.
function tankRows(page) {
  return page.locator(`${VIEW} table.tk-tanks tbody tr`).evaluateAll((rows) => rows.map((tr) => {
    const said = tr.lastElementChild.textContent;
    const n = (re) => Number((re.exec(said)?.[1] ?? '0').replace(/,/g, ''));
    return { fight: Number(tr.dataset.fight), tank: tr.dataset.tank, uses: Number(tr.dataset.uses), keys: tr.dataset.keys ?? '',
      cls: tr.querySelector('td.name .ac-ranks')?.textContent ?? '', failed: n(/([\d,]+) failed/), improved: n(/([\d,]+) improved/) };
  }));
}

// ---------- Facts ----------

// The case's facts (see the top) against the tab on the whole raid, every row shown, the tanks and pets too.
async function checkFacts(page, facts) {
  const problems = [];
  if (!facts) return { r: null, problems };
  const r = {};
  const root = page.locator(VIEW);
  await page.evaluate(() => window.ForgeViews.segments.set(''));
  await showView(page, 'tanking');
  if (!await drawn(page) || !await root.locator('.ac-stats').count()) return { r, problems: ['the tab didn\'t draw'] };
  await everyPull(page);
  await showAll(page);
  const shown = await page.evaluate((sel) => {
    const v = document.querySelector(sel);
    const heads = (table) => table ? [...table.querySelectorAll('thead th')].map((th) => th.textContent) : [];
    const early = v.querySelector('table.tk-early');
    const o = heads(early)[0] === 'Fight' ? 1 : 0;
    const pulls = v.querySelector('table.tk-pulls');
    const p = heads(pulls)[0] === 'Fight' ? 1 : 0;
    return {
      outcomes: heads(v.querySelector('table.tk-avoid')).slice(2, -3),
      early: early ? [...early.querySelectorAll('tbody tr')].map((tr) => {
        const td = tr.children;
        const flagless = (cell) => [...cell.childNodes].filter((n) => !n.classList?.contains('tk-flag')).map((n) => n.textContent).join('');
        return { who: tr.dataset.who, time: td[o].querySelector('button.ac-link')?.textContent ?? '', after: td[o].querySelector('.ac-ranks')?.textContent ?? '',
          killer: td[o + 2].textContent, firstHit: td[o + 3].textContent, tankFirst: flagless(td[o + 4]), hitFirst: !!td[o + 4].querySelector('.tk-flag'),
          hits: Number(td[o + 5].textContent.replace(/\D/g, '') || 0), used: [...td[o + 6].querySelectorAll('.tk-chip')].map((c) => c.dataset.spell),
          aggro: [...td[o + 6].querySelectorAll('.tk-chip.aggro')].map((c) => c.dataset.spell) };
      }) : [],
      pulls: pulls ? [...pulls.querySelectorAll('tbody tr')].map((tr) => ({ time: tr.children[p].querySelector('button.ac-link')?.textContent ?? '',
        player: tr.dataset.player, mob: tr.dataset.mob, hits: Number(tr.dataset.hits) })) : []
    };
  }, VIEW);
  const tanks = await tankRows(page);
  r.early = shown.early.length;
  r.tanks = tanks.length;

  for (const want of facts.early ?? []) {
    const row = shown.early.find((x) => lower(x.who) === lower(want.who) && (!want.time || x.time === want.time));
    if (!row) {
      problems.push(`no early death of ${want.who}${want.time ? ` at ${want.time}` : ''} (the list: ${shown.early.map((x) => `${x.who} ${x.time}`).join(', ') || 'none'})`);
      continue;
    }
    for (const [key, value] of Object.entries(want)) {
      if (key === 'who' || key === 'time') continue;
      if (key === 'used' || key === 'aggro') {
        const gone = value.filter((s) => !row[key].some((u) => lower(u) === lower(s)));
        if (gone.length) problems.push(`${want.who}'s early death at ${row.time} doesn't show ${gone.join(', ')}${key === 'aggro' ? ' as aggro abilities' : ''} (it shows ${row[key].join(', ') || 'none'})`);
      } else if (row[key] !== value) problems.push(`${want.who}'s early death at ${row.time}: ${key} is ${JSON.stringify(row[key])}, not ${JSON.stringify(value)}`);
    }
  }
  for (const want of facts.tanks ?? []) {
    const rows = tanks.filter((x) => lower(x.tank) === lower(want.name));
    if (!rows.length) { problems.push(`${want.name} isn't among the tanks`); continue; }
    const classes = [...new Set(rows.map((x) => x.cls))];
    if (want.class && (classes.length !== 1 || classes[0] !== want.class)) problems.push(`${want.name} is shown as ${classes.join(', ')}, not ${want.class}`);
    for (const key of want.keys ?? []) {
      if (!rows.some((x) => x.keys.split('|').includes(key))) problems.push(`no fight of ${want.name}'s shows the key ability ${key}`);
    }
    for (const key of ['failed', 'improved']) {
      const n = rows.reduce((s, x) => s + x[key], 0);
      if (key in want && n !== want[key]) problems.push(`${want.name} has ${n} ${key} taunts, not ${want[key]}`);
    }
    if ('fights' in want && rows.length !== want.fights) problems.push(`${want.name} has ${rows.length} fights' rows, not ${want.fights}`);
  }
  if (facts.taunts) {
    for (const key of ['failed', 'improved']) {
      const n = tanks.reduce((s, x) => s + x[key], 0);
      if (key in facts.taunts && n !== facts.taunts[key]) problems.push(`the tanks show ${n} ${key} taunts, not ${facts.taunts[key]}`);
    }
  }
  if (facts.outcomes && shown.outcomes.join('|') !== facts.outcomes.join('|')) problems.push(`Swings at the raid shows ${shown.outcomes.join(', ')}, not ${facts.outcomes.join(', ')}`);
  for (const want of facts.pulls ?? []) {
    const row = shown.pulls.find((x) => lower(x.player) === lower(want.player) && x.time === want.time && (!want.mob || lower(x.mob) === lower(want.mob)));
    if (!row) {
      const then = shown.pulls.filter((x) => x.time === want.time).map((x) => `${x.player} by ${x.mob}`);
      problems.push(`no aggro pull of ${want.player}${want.mob ? ` by ${want.mob}` : ''} at ${want.time} (then: ${then.join(', ') || 'none'})`);
    } else if ('hits' in want && row.hits !== want.hits) problems.push(`the aggro pull of ${want.player} by ${row.mob} at ${want.time} is ${row.hits} hits, not ${want.hits}`);
  }
  return { r, problems };
}

// A case on its page (the merge page or raid.html): the data, the tab and the case's facts. The fights come back for countLog.
async function checkCase(page, folder, caseName, configPath) {
  const data = await checkData(page);
  const views = await checkViews(page, folder);
  const facts = await checkFacts(page, factsFile(configPath)?.cases?.[caseName] ?? null);
  return { r: { ...data.r, views: views.r, facts: facts.r }, fights: data.fights,
    problems: [...data.problems, ...views.problems, ...facts.problems.map((p) => `facts: ${p}`)] };
}

// ---------- A raid page ----------

// The stored tanking-N.json against the engine's (raidpages.cjs's engine answers, its actions and segments among them),
// and against the stored master log (a Buffer, or null when the raid has none).
async function checkStored({ read, engine, manifest, master }) {
  const problems = [];
  const r = { files: 0, bytes: 0, largest: 0 };
  if (!manifest.tanking) problems.push('the manifest doesn\'t say the tanking is stored');
  for (const f of engine.fights.fights) {
    const raw = await read(`tanking-${f.number}.json`, false).catch((e) => { problems.push(e.message); return null; });
    if (!raw) continue;
    if (JSON.stringify(JSON.parse(raw.toString('utf8'))) !== JSON.stringify(engine[`tanking-${f.number}`])) problems.push(`tanking-${f.number}.json differs from the engine's answer`);
    Object.assign(r, { files: r.files + 1, bytes: r.bytes + raw.length, largest: Math.max(r.largest, raw.length) });
  }
  const data = check(engine.segments.fights.map((s) => ({ number: s.number, start: s.start, mobs: s.mobs.map((m) => m.name),
    t: engine[`tanking-${s.number}`], a: engine[`actions-${s.number}`] })));
  r.data = data.r;
  problems.push(...data.problems);
  if (master) {
    const log = countLog(master.toString('utf8'), data.fights);
    Object.assign(r, log.r);
    problems.push(...log.problems);
  }
  return { r, problems };
}

// A raid merged before the Tanking tab (its manifest without "tanking"): raid.html?tab=tanking says so.
async function checkOld(browser, url, stored, folder) {
  const problems = [];
  const r = {};
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.on('pageerror', (e) => problems.push(`page error ${e.message}`));
  await page.route(`${stored}manifest.json`, async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    delete json.tanking;
    await route.fulfill({ response, json });
  });
  const address = new URL(url);
  address.search = '?tab=tanking';
  await page.goto(address.href);
  const notice = page.locator(`${VIEW} p.notice`);
  r.notice = await notice.first().waitFor({ timeout: 180000 }).then(() => notice.first().innerText(), () => null);
  if (!/^This raid was merged before the Tanking tab existed/.test(r.notice ?? '')) {
    problems.push(`the tab says ${JSON.stringify(r.notice ?? (await page.locator(VIEW).innerText().catch(() => '')).slice(0, 200))}`);
  }
  if (await page.locator(`${VIEW} .ac-stats`).count()) problems.push('the tab shows stats');
  await page.locator(VIEW).screenshot({ path: path.join(folder, 'tanking-old.png') }).catch(() => {});
  await page.close();
  return { r, problems };
}

// ---------- More logs ----------

// The facts file's "extra" cases, each merged on the merge page (base) over its window and checked like a case, its
// master log downloaded for countLog. Screenshots go in OUT/tanking-<name>/.
async function checkExtra(browser, base, out, configPath) {
  // The From and To boxes are set as typing sets them, so a box the page happens to hide can't stop the check.
  const setWindow = (page, start, end) => page.evaluate(([from, to]) => {
    for (const [id, value] of [['start', from], ['end', to]]) {
      if (!value) continue;
      const box = document.getElementById(id);
      box.value = value;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, [start, end]);
  const problems = [];
  const r = {};
  for (const c of factsFile(configPath)?.extra ?? []) {
    const bad = (p) => problems.push(`${c.name}: ${p}`);
    const gone = c.files.filter((file) => !fs.existsSync(file));
    if (gone.length) { bad(`no ${gone.map((file) => path.basename(file)).join(', ')}`); continue; }
    const folder = path.join(out, `tanking-${c.name.replace(/\W+/g, '-')}`);
    fs.mkdirSync(folder, { recursive: true });
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 1000 } });
    const page = await context.newPage();
    page.on('pageerror', (e) => bad(`page error ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) bad(m.text()); });
    const idle = () => page.waitForFunction(() => !document.body.classList.contains('busy'), null, { timeout: 600000 });
    const t = Date.now();
    try {
      await page.goto(base);
      await page.waitForSelector('#engine', { state: 'hidden', timeout: 120000 });
      await page.setInputFiles('#pick-files', c.files);
      await idle();
      for (const [file, who] of Object.entries(c.identities ?? {})) {
        const row = page.locator('.source.unknown').filter({ hasText: file });
        await row.locator('.identity input').first().fill(who.character);
        await row.locator('.identity input').nth(1).fill(who.server);
        await row.locator('button[type=submit]').click();
        await idle();
      }
      await page.selectOption('#reference', c.reference);
      await idle();
      await setWindow(page, c.start, c.end);
      await page.click('#build');
      await page.waitForSelector('#report', { state: 'visible', timeout: 600000 });
      await idle();
      const data = await checkData(page);
      const views = await checkViews(page, folder);
      const facts = await checkFacts(page, c.expect ?? null);
      await showView(page, 'logs');
      // One log makes no master log: its own file stands in, put in the third person as a master log has it.
      let text, master = null;
      if (await page.locator('#download').isVisible()) {
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 600000 }), page.click('#download')]);
        const saved = path.join(folder, download.suggestedFilename());
        await download.saveAs(saved);
        text = fs.readFileSync(saved, 'utf8');
        master = 'downloaded';
      } else if (c.files.length === 1) {
        text = thirdPerson(fs.readFileSync(c.files[0], 'utf8'), c.reference);
        master = 'the one log';
      } else bad('no master log to download');
      const log = text ? countLog(text, data.fights) : { r: {}, problems: [] };
      r[c.name] = { ...data.r, ...log.r, master, views: views.r, facts: facts.r, seconds: (Date.now() - t) / 1000 };
      for (const p of [...data.problems, ...views.problems, ...facts.problems.map((p) => `facts: ${p}`), ...log.problems]) bad(p);
    } catch (e) {
      bad(e.message);
    }
    await context.close();
  }
  return { r, problems };
}

module.exports = { checkData, countLog, checkViews, checkFacts, checkCase, checkStored, checkOld, checkExtra };
