// End-to-end checks of the Support tab (support.js) and of raid dumps (dumps.js on the merge page, raid-dumps.js on
// raid.html), for forge.cjs and raidpages.cjs:
// - check: each fight's support (the engine's support, or a raid page's support-N.json: players, groups, gifts, casts,
//   auras) and the raid's groups (supportRaid / support.json: stints, numbers, classes, dumps, notes) against the engine's
//   own rules (Core/RaidSupport.cs, Core/RaidGroups.cs): a player's group in a fight is where they were longest, a group's
//   number is the nearest dump's, gifts are ordered, unique and never a buffer's own, a cast is in the first fight it could
//   buff, an aura is coverage only (up from its invoke, never reaching its caster, no estimate, coming down by zoning only
//   when short-term; what else covered its effect on a receiver no longer than they had it); blocks only for a buffer whose
//   own log has those lines (recorded), summed by what blocked them, and their other buffs' blocks (otherBlocks) only for them
//   too, never a group buff listed there, each once; coverage by what covered which effect how surely, no longer than the buff
//   was held, and "covered" only with no estimate and every effect covered the whole time; procs only (procsOnly) only for
//   buffs given there, never with an estimate.
// - countLog: each fight's exact proc damage a receiver got from others' buffs is at most what the master log's lines of
//   those buffs' procs by the receiver (or their pets) come to ("X hit Y for N points of T damage by <proc>.").
// - checkViews: the tab over the whole raid against the same numbers summed as support.js sums them (buffers and buffs
//   ordered by exact procs, never by estimates; an estimate shown as a number only when its 95% range is above zero, "no
//   clear uplift" otherwise, the rule checked on its own too; Blocked a count, 0, "not recorded", or "—" for no one named,
//   what blocked them on hover, its heading saying it counts the group buffs listed; the line under a buffer for their other
//   buffs blocked, its top three and every one with whom on hover; "covered by" where something else covered every effect
//   the whole time; "procs only" where a buff's only damage effect is its proc); the top buffer and its top buff opened (its
//   receivers and what covered them, its blocks, its coverage, whom it was seen or likely to reach, casts and hover, and its
//   first cast's Events button marking that cast's line in the Events tab); the Auras section (checkAuras: a row for each
//   caster's aura, short-term ones tagged, no estimate, the one that reached the most opened, what covered it on each
//   receiver; the line under a buffer for their auras, its button opening one and scrolling to it); the Groups view and a
//   group opened (its members' classes those the raid dump or classes.js gives); screenshots support-1280.png,
//   support-1920.png, support-groups-1280.png and support-groups-1920.png.
// - checkDumpDrop (merge page): a broken raid dump refused; a made-up one of the raid's own groups dropped beside the logs,
//   placed on the raid's clock, its groups exact from then and its classes known; then removed, which gives the raid's
//   groups back (support-dump-groups.png, dumps.png).
// - checkStored (raid pages): the stored support-N.json and support.json are the engine's, and pass check.
// - checkDumpUpload (raid.html): a raid dump from another server refused; one added, merged in and placed, its rows stored;
//   not removable without the edit link; removed by the raid's creator, which gives the first merge back (raid-dumps.png).
// - checkOld: a raid merged before the tab (its manifest without "support") says so (support-old.png); one merged before
//   auras, blocks and coverage were kept (support-N.json without "auras", "recorded", "otherBlocks" or "procsOnly", its
//   gifts without blocks or coverage) shows its buffers, their blocks "not recorded", no auras lines or "procs only", and says
//   its auras weren't recorded.
// - checkPrivate: a raider's own case (local-data/support.json beside the config: files, reference, start, end, report:
//   buffers to report, expect: { buffers: { name: { buff: { exact, gain, procsOnly } } }, otherBlocks: { name: { spell as
//   written: count } }, auras: { caster: { aura: { short } } } }), against what it expects; screenshots support-own-1280.png
//   and support-own-1920.png, and support-own-buffN-<width>.png: the first reported buffer's two largest buffs opened in turn;
//   support-own-auras-<width>.png: their aura opened (else the one that reached the most).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { showView } = require('./views.cjs');

const VIEW = '#support-view';
const MIN_SWINGS = 30;        // support.js: estimates from fewer swings with the buff are left out
const BUFFER_ROWS = 40, CAST_ROWS = 12;
const UNKNOWN = '(not known)';
const SOURCES = ['raid dump', 'group messages', 'inferred from group buffs'];
const SOURCE_LABEL = { 'raid dump': 'raid dump', 'group messages': 'group messages', 'inferred from group buffs': 'inferred (estimate)' };
const CLASSES = ['Warrior', 'Cleric', 'Paladin', 'Ranger', 'Shadow Knight', 'Druid', 'Monk', 'Bard', 'Rogue', 'Shaman', 'Necromancer',
  'Wizard', 'Magician', 'Enchanter', 'Beastlord', 'Berserker'];
const HOWS = ['log', 'zone', 'clock'];
const DUMP_SOURCES = ['name', 'modified', 'asked'];
const GAME = /^RaidRoster_([A-Za-z0-9]{1,32})-(\d{8})-(\d{6})\.txt$/i;
// A buff's proc, from its effects (SupportSpells): "Add Melee Proc: Tiger Maw III", "Cast: X on Spell Use".
const PROC = /^(?:Add (?:Melee|Skill|Range|Defensive) Proc: (.+?)(?: with -?\d+% Rate Mod.*)?|Cast: (.+?) on (?:Spell|Skill) Use\b.*)$/;
const HIT = /^(.+?) hit (.+?) for (\d+) points? of (?:\w+ )?damage by (.+?)\.(?: \(.*\))?$/;
const LINE = /^\[\w{3} (\w{3}) (\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})\] (.*)$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const lower = (s) => (s ?? '').toLowerCase();
const pad = (n) => String(n).padStart(2, '0');
const count = (n) => Math.round(n).toLocaleString('en-US').replace('-', '−');
// support.js's stretch of seconds, "1:05:09" or "5:09"; and how an aura came down (RaidSupport.AuraEnd…).
const lasted = (s) => s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` :
  `${Math.floor(s / 60)}:${pad(s % 60)}`;
const AURA_END = ['not seen', 'caster died', 'faded', 'invoked again', 'caster zoned', 'raid moved'];
// RaidSupport.AuraZoned and AuraRaidMoved: only a short-term aura comes down by zoning.
const ZONING_ENDS = [4, 5];
// support.js: a buff whose only damage effect is its proc has nothing to estimate.
const PROCS_ONLY = 'procs only';
// 'yyyy-MM-dd HH:mm:ss' as seconds, as if UTC, and back.
const seconds = (stamp) => {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(stamp ?? '');
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000 : NaN;
};
const stampOf = (s) => {
  const d = new Date(s * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:` +
    pad(d.getUTCSeconds());
};
// .NET's OrdinalIgnoreCase, as the engine orders names; and support.js's order.
const cmp = (a, b) => {
  const x = (a ?? '').toUpperCase(), y = (b ?? '').toUpperCase();
  return x < y ? -1 : x > y ? 1 : 0;
};
const byName = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' });
const entry = (map, key, make) => map.get(key) ?? map.set(key, make()).get(key);
const range = (variance) => 1.96 * Math.sqrt(variance);
// support.js's estimate text: a number only when the whole 95% range is above zero.
const UNCLEAR = 'no clear uplift';
const estimateText = (gain, spread) => gain - spread > 0 ? `≈${count(gain)} ± ${count(spread)}` : UNCLEAR;
// support.js's coverage summed over fights (by what covered which effect how surely, longest first), its text ("crit chance
// likely covered by Eagle Eye (49%)" of the time held) and "covered by" cell; and what blocked a buff, most first.
const COMPONENT = { critChance: 'crit chance', critDamage: 'crit damage', meleeDamage: 'melee damage', spellDamage: 'spell damage',
  haste: 'haste', doubleAttack: 'double attack' };
const NOT_RECORDED = 'not recorded';
const addCover = (map, c, names) => {
  const by = names[c.by];
  const x = entry(map, `${by}\n${c.component}\n${c.confidence}`, () => ({ by, component: c.component, confidence: c.confidence, seconds: 0 }));
  x.seconds += c.seconds;
};
const coverList = (map) => [...map.values()].sort((a, b) => b.seconds - a.seconds || byName(a.by, b.by) ||
  byName(a.component, b.component) || byName(a.confidence, b.confidence));
const coverShot = (c) => ({ by: c.by, component: c.component, confidence: c.confidence, seconds: c.seconds });
const percentText = (part, whole) => {
  if (!whole || !Number.isFinite(part / whole)) return '';
  const p = (100 * part) / whole, a = Math.abs(p), sign = p < 0 ? '−' : '';
  if (a === 0) return '0%';
  return a < 0.05 ? `${sign}<0.1%` : `${sign}${a.toFixed(a < 10 ? 1 : 0)}%`;
};
const coverText = (c, whole) => `${COMPONENT[c.component] ?? c.component} ${c.confidence === 'likely' ? 'likely ' : ''}covered by ` +
  `${c.by} (${percentText(c.seconds, whole) || '0%'})`;
// At most three named in the cell ("covered by A, B, C and 4 more"), every one on hover.
const coveredText = (by, likely) => {
  const all = [...by].sort(byName);
  return `${likely ? 'likely ' : ''}covered by ${all.length > 4 ? `${all.slice(0, 3).join(', ')} and ${all.length - 3} more` : all.join(', ')}`;
};
// A receivers table's Covered cell: the four longest, "; and 3 more".
const coverCellText = (list, whole) => list.length
  ? list.slice(0, 4).map((c) => coverText(c, whole)).join('; ') + (list.length > 4 ? `; and ${list.length - 4} more` : '') : '—';
const blockedList = (by) => [...by].sort((a, b) => b[1] - a[1] || byName(a[0], b[0]));
// support.js's line under a buffer for their other buffs that didn't take hold: "Other buffs blocked: Exigent Focusing Rk. III
// ×25 (by Armor of the Earnest Rk. II)", "(by A ×2, not named ×1)" with more than one, no "by" with none named; the top three.
const times = (list) => list.map(([k, n]) => `${k || 'not named'} ×${count(n)}`).join(', ');
const othersText = (list) => `Other buffs blocked: ${list.slice(0, 3).map((o) => `${o.spell} ×${count(o.count)}` +
  (!o.by.some(([k]) => k) ? '' : o.by.length === 1 ? ` (by ${o.by[0][0]})` : ` (by ${times(o.by)})`)).join('; ')}` +
  (list.length > 3 ? `; and ${list.length - 3} more` : '');
const letters = (id) => {
  let s = '';
  for (let n = id; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
// SpellBook.Family ("Talisman of the Tiger Rk. III" -> "Talisman of the Tiger") and SpellTable.Base ("Tiger Maw III" -> "Tiger Maw").
const family = (name) => /^(.+) Rk\.\s*([IVX]+)\s*$/.exec(name)?.[1] ?? name;
const base = (name) => name.replace(/( [IVXLC]+)+$/, '') || name;
const keyOf = (spell) => spell.includes(' / ') ? spell : base(family(spell));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const close = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
const idle = (page) => page.waitForFunction(() => !document.body.classList.contains('busy'), null, { timeout: 600000 });

// Where two values first differ (numbers to a rounding), or null.
function differ(a, b, at = '') {
  if (typeof a === 'number' && typeof b === 'number') return close(a, b) ? null : `${at}: ${a} ≠ ${b}`;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return `${at}: ${JSON.stringify(a)?.slice(0, 160)} ≠ ${JSON.stringify(b)?.slice(0, 160)}`;
    }
    for (let i = 0; i < a.length; i++) {
      const d = differ(a[i], b[i], `${at}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = differ(a[k], b[k], `${at}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return a === b ? null : `${at}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`;
}

// ---------- The engine's answers ----------

// The raid's groups and every fight's support, as the page's engine (or a raid page's stored files) gives them, with the
// dumps the merge page has; and each fight's pets, [pet, owner].
async function gather(page) {
  await page.waitForFunction(() => !!window.ForgeViews?.segments?.breakdown?.(), null, { timeout: 120000 });
  return page.evaluate(async () => {
    const seg = window.ForgeViews.segments.data();
    const { call } = window.ForgeViews.segments.breakdown();
    const dumps = window.ForgeDumps?.list?.() ?? [];
    const raid = await call('supportRaid', { dumps });
    const fights = [];
    for (const f of seg.fights) {
      const [s, b] = await Promise.all([call('support', { number: f.number, dumps }), call('breakdown', { number: f.number })]);
      fights.push({ number: f.number, s, pets: (b?.pets ?? []).map(([pet, owner]) => [b.names[pet], b.names[owner]]) });
    }
    return { raid, fights };
  });
}

// A buff's (or an aura's) coverage on a receiver, [{ by, component, confidence, seconds, source }], as RaidSupport.Rows gives
// it: by component, then longest, then by name; each (component, what covered it) once, never the buff itself, never
// longer than the time (whole) the buff was held or the aura reached them. The rows by component, for "covered".
const COMPONENTS = ['critChance', 'critDamage', 'meleeDamage', 'spellDamage', 'haste', 'doubleAttack'];
function coverCheck(list, fn, whole, said, problems, self) {
  const valid = (i) => Number.isInteger(i) && i >= 0 && i < fn.length;
  const by = new Map(), seen = new Set();
  let prev = null;
  for (const c of list) {
    if (!c || !valid(c.by) || !valid(c.source) || !COMPONENTS.includes(c.component) || !['sure', 'likely'].includes(c.confidence) ||
      !Number.isInteger(c.seconds) || c.seconds < 1 || c.seconds > whole ||
      Object.keys(c).some((k) => !['by', 'component', 'confidence', 'seconds', 'source'].includes(k))) {
      problems.push(`${said} is covered by ${JSON.stringify(c)}`);
      continue;
    }
    const name = fn[c.by], key = `${c.component}\n${lower(name)}`;
    if (self != null && lower(name) === lower(self)) problems.push(`${said} is covered by itself`);
    if (seen.has(key)) problems.push(`${said}'s ${c.component} is covered by ${name} twice`);
    seen.add(key);
    if (prev && ((COMPONENTS.indexOf(prev.component) - COMPONENTS.indexOf(c.component)) || (c.seconds - prev.seconds) ||
      cmp(fn[prev.by], name)) > 0) {
      problems.push(`${said}'s coverage is out of order at ${c.component} by ${name}`);
    }
    prev = c;
    entry(by, c.component, () => []).push(c);
  }
  return by;
}

// The raid's groups ({ raid, fights } as gather gives them) against the engine's rules; the problems and counts.
function check({ raid, fights }) {
  const problems = [];
  const r = { fights: fights.length, players: 0, stints: { dump: 0, messages: 0, inferred: 0 }, groups: 0, numbered: 0, gifts: 0,
    procs: 0, exact: 0, estimates: 0, few: 0, casts: { landings: 0, group: 0, mass: 0 }, classes: 0, dumps: 0, notes: 0, auras: 0,
    aurasConfirmed: 0, recorded: 0, blocked: 0, otherBlocks: 0, coverage: 0, covered: 0, auraCoverage: 0, auraEnds: AURA_END.map(() => 0),
    shortAuras: 0, procsOnly: [] };
  if (!raid) return { r, problems: ['the raid has no support overview'] };
  const names = raid.names ?? [];
  const valid = (i, list) => Number.isInteger(i) && i >= 0 && i < list.length;
  const raidStart = seconds(raid.start);
  if (!Number.isFinite(raidStart) || !(raid.seconds > 0)) problems.push(`the raid starts ${raid.start} and lasts ${raid.seconds} s`);

  // The groups over time: [player, group, from, to, how], by group, start and name, never two at once for a player.
  const mine = new Map();
  let previous = null;
  for (const s of raid.stints ?? []) {
    const [p, g, from, to, src, ...rest] = s;
    if (!valid(p, names) || !(Number.isInteger(g) && g > 0) || !Number.isInteger(from) || !Number.isInteger(to) || from > to ||
      ![0, 1, 2].includes(src) || rest.length) {
      problems.push(`the stint ${JSON.stringify(s)} isn't one`);
      continue;
    }
    r.stints[['dump', 'messages', 'inferred'][src]]++;
    if (previous && (previous[1] - g || previous[2] - from || cmp(names[previous[0]], names[p])) > 0) {
      problems.push(`the stints ${JSON.stringify(previous)} and ${JSON.stringify(s)} are out of order`);
    }
    previous = s;
    entry(mine, lower(names[p]), () => []).push(s);
  }
  for (const [name, list] of mine) {
    list.sort((a, b) => a[2] - b[2] || a[3] - b[3]);
    for (let i = 1; i < list.length; i++) {
      if (list[i][2] < list[i - 1][3]) problems.push(`${name} is in two groups at once: ${JSON.stringify(list[i - 1])}, ${JSON.stringify(list[i])}`);
    }
  }
  for (const n of raid.numbers ?? []) {
    const [g, at, number, ...rest] = n;
    if (!(Number.isInteger(g) && g > 0) || !Number.isInteger(at) || !(Number.isInteger(number) && number >= 1 && number <= 12) || rest.length) {
      problems.push(`the group number ${JSON.stringify(n)} isn't one`);
    }
  }
  const classes = new Map(Object.entries(raid.classes ?? {}).map(([name, cls]) => [lower(name), cls]));
  for (const [name, cls] of classes) if (!CLASSES.includes(cls)) problems.push(`${name}'s class is ${cls}`);
  r.classes = classes.size;
  let last = -Infinity;
  for (const d of raid.dumps ?? []) {
    if (!/^[A-Za-z0-9_-]{22}$/.test(d.id ?? '') || !Number.isFinite(seconds(d.made)) || !DUMP_SOURCES.includes(d.source) ||
      !Number.isInteger(d.at) || !HOWS.includes(d.how) || !(d.raiders > 0) || !(d.groups >= 0) || !(d.matched >= 0 && d.matched <= d.raiders) ||
      (d.how === 'log') !== !!d.dumper || ('fileName' in d && !GAME.test(d.fileName)) || ('problem' in d && !d.problem)) {
      problems.push(`the raid dump ${JSON.stringify(d)} isn't one`);
    }
    if (d.at < last) problems.push('the raid dumps are out of time order');
    last = d.at;
    if (d.how === 'clock' && d.at !== seconds(d.made) - raidStart) problems.push(`the raid dump made ${d.made} is placed at ${d.at} s, not by the raid's clock`);
    r.dumps++;
  }
  last = -Infinity;
  for (const n of raid.notes ?? []) {
    if (!Number.isInteger(n.at) || !n.dumper || !GAME.test(n.file ?? '')) problems.push(`the raid dump note ${JSON.stringify(n)} isn't one`);
    if (n.at < last) problems.push('the raid dump notes are out of time order');
    last = n.at;
    r.notes++;
  }

  // Each player's group over a stretch, as GroupTimeline.Main: where they were longest, the least certain source there.
  const main = (startAt, endAt) => {
    const by = new Map();
    for (const [p, g, from, to, src] of raid.stints ?? []) {
      if (!(from <= endAt && to > startAt)) continue;
      const x = entry(entry(by, lower(names[p]), () => new Map()), g, () => ({ secs: 0, src: 0 }));
      x.secs += Math.min(to, endAt) - Math.max(from, startAt);
      x.src = Math.max(x.src, src);
    }
    return new Map([...by].map(([name, groups]) => {
      const [group, x] = [...groups].sort((a, b) => b[1].secs - a[1].secs || a[0] - b[0])[0];
      return [name, { group, src: x.src }];
    }));
  };
  // The number the nearest dump gave a group, as GroupTimeline.Number.
  const numberOf = (group, at) => {
    let best = null;
    for (const [g, t, n] of raid.numbers ?? []) if (g === group && (!best || Math.abs(t - at) < Math.abs(best[1] - at))) best = [g, t, n];
    return best?.[2] ?? 0;
  };

  const windows = fights.filter((f) => f.s).map((f) => ({ number: f.number, from: seconds(f.s.start), to: seconds(f.s.start) + f.s.seconds - 1 }));
  for (const f of fights) {
    const s = f.s;
    const where = `fight ${f.number}`;
    if (!s) {
      problems.push(`${where} has no support`);
      continue;
    }
    if (s.number !== f.number) problems.push(`${where}'s support is numbered ${s.number}`);
    const fn = s.names ?? [];
    const startAt = seconds(s.start) - raidStart, endAt = startAt + s.seconds - 1;
    if (!Number.isInteger(startAt) || !(s.seconds > 0)) problems.push(`${where} starts ${s.start} and lasts ${s.seconds} s`);
    const m = main(startAt, endAt);

    // Players: everyone with a group or a number, by damage, each in the group they were longest in.
    const seen = new Set();
    let prev = null;
    for (const p of s.players ?? []) {
      if (!valid(p.name, fn)) {
        problems.push(`${where}: the player ${JSON.stringify(p)} isn't one`);
        continue;
      }
      const name = fn[p.name], key = lower(name);
      if (seen.has(key)) problems.push(`${where} lists ${name} twice`);
      seen.add(key);
      if (![p.damage, p.healing, p.deaths].every((v) => Number.isInteger(v) && v >= 0)) problems.push(`${where}: ${name}'s numbers are ${JSON.stringify(p)}`);
      const want = m.get(key)?.group ?? 0;
      if (p.group !== want) problems.push(`${where}: ${name} is in group ${p.group}, where the stints say ${want}`);
      if ((p.class ?? '') !== (classes.get(key) ?? '')) problems.push(`${where}: ${name}'s class is "${p.class}", the dumps say "${classes.get(key) ?? ''}"`);
      if (prev && (prev.damage < p.damage || (prev.damage === p.damage && cmp(fn[prev.name], name) > 0))) problems.push(`${where}: the players are out of order at ${name}`);
      prev = p;
      r.players++;
    }
    for (const [name, x] of m) if (!seen.has(name)) problems.push(`${where} doesn't list ${name}, in group ${x.group} then`);

    // Groups: those of its players, by id, each numbered by the nearest dump, as sure as its least sure member.
    const expected = new Map();
    for (const p of s.players ?? []) {
      const x = m.get(lower(fn[p.name]));
      if (!x) continue;
      const g = entry(expected, x.group, () => ({ src: 0, members: [] }));
      g.src = Math.max(g.src, x.src);
      g.members.push(lower(fn[p.name]));
    }
    const ids = [...expected.keys()].sort((a, b) => a - b);
    if ((s.groups ?? []).map((g) => g.id).join() !== ids.join()) problems.push(`${where}'s groups are ${(s.groups ?? []).map((g) => g.id).join(', ')}, not ${ids.join(', ')}`);
    for (const g of s.groups ?? []) {
      const want = expected.get(g.id);
      if (!want) continue;
      r.groups++;
      if (g.number) r.numbered++;
      if (g.number !== numberOf(g.id, startAt)) problems.push(`${where}: group ${g.id} is numbered ${g.number}, the nearest dump numbers it ${numberOf(g.id, startAt)}`);
      if (g.source !== SOURCES[want.src]) problems.push(`${where}: group ${g.id} is known from ${g.source}, not ${SOURCES[want.src]}`);
      const members = (g.members ?? []).map((i) => lower(fn[i]));
      if (members.join('\n') !== want.members.join('\n')) problems.push(`${where}: group ${g.id}'s members are ${members.join(', ')}, not ${want.members.join(', ')}`);
    }

    // Gifts: a buffer's buff to a receiver, its procs exact and never the buffer's own, its estimate's parts adding up; its
    // blocks only where the buffer's own log keeps them (recorded), its coverage what else the receiver held, "covered"
    // only with no estimate and every effect covered the whole time.
    const players = new Set((s.players ?? []).map((p) => lower(fn[p.name])));
    const recorded = new Set();
    if (s.recorded != null) {
      if (!Array.isArray(s.recorded) || s.recorded.some((i) => !valid(i, fn))) problems.push(`${where}: recorded is ${JSON.stringify(s.recorded)}`);
      else {
        for (let i = 1; i < s.recorded.length; i++) if (s.recorded[i] <= s.recorded[i - 1]) problems.push(`${where}: recorded is out of order`);
        for (const i of s.recorded) recorded.add(lower(fn[i]));
        r.recorded += s.recorded.length;
      }
    }
    const keys = new Set();
    let before = null;
    for (const gift of s.gifts ?? []) {
      const { buffer, spell, cast, receiver, proc, procs, estimate, blocked, blockedBy, coverage, covered, held } = gift;
      if (!(buffer === -1 || valid(buffer, fn)) || !valid(spell, fn) || !valid(cast, fn) || !(receiver === -1 || valid(receiver, fn)) ||
        !Number.isInteger(proc) || proc < 0 || !Number.isInteger(procs) || procs < 0 ||
        !(blocked == null || (Number.isInteger(blocked) && blocked > 0)) || (blocked == null) !== (blockedBy == null) ||
        !(coverage == null || (Array.isArray(coverage) && coverage.length > 0)) || (coverage == null) !== (held == null) ||
        !(covered == null || covered === 'sure' || covered === 'likely')) {
        problems.push(`${where}: the gift ${JSON.stringify(gift)} isn't one`);
        continue;
      }
      const who = buffer >= 0 ? fn[buffer] : '', to = receiver >= 0 ? fn[receiver] : '', said = `${who || 'someone'}'s ${fn[spell]} on ${to || 'no one named'}`;
      const reached = procs > 0 || !!estimate || !!coverage;
      if (who && lower(who) === lower(to)) problems.push(`${where}: ${said} is the buffer's own`);
      if (!reached && !blocked) problems.push(`${where}: ${said} has no procs, estimate, block or coverage`);
      if (reached && receiver === -1) problems.push(`${where}: ${said} reached no one named`);
      if ((proc > 0) !== (procs > 0)) problems.push(`${where}: ${said} has ${procs} procs for ${proc}`);
      if (estimate && !who) problems.push(`${where}: ${said} has an estimate without a buffer`);
      if (reached && !players.has(lower(to))) problems.push(`${where}: ${said} reached ${to}, who isn't among the fight's players`);
      if (lower(keyOf(fn[cast])) !== lower(fn[spell]) && lower(fn[cast]) !== lower(fn[spell])) problems.push(`${where}: ${said} was cast as ${fn[cast]}`);
      const key = `${lower(who)}\n${lower(fn[spell])}\n${lower(to)}`;
      if (keys.has(key)) problems.push(`${where}: ${said} is listed twice`);
      keys.add(key);
      const order = [who ? 0 : 1, who, fn[spell], to];
      if (before && ((before[0] - order[0]) || cmp(before[1], order[1]) || cmp(before[2], order[2]) || cmp(before[3], order[3])) > 0) {
        problems.push(`${where}: the gifts are out of order at ${said}`);
      }
      before = order;
      if (blocked) {
        if (!who || !recorded.has(lower(who))) problems.push(`${where}: ${said} was blocked ${blocked} times, where ${who || 'no one'}'s blocks aren't recorded`);
        const bad = !Array.isArray(blockedBy) || !blockedBy.length || blockedBy.some((x) => !Array.isArray(x) || x.length !== 2 ||
          !(x[0] === -1 || valid(x[0], fn)) || !(Number.isInteger(x[1]) && x[1] > 0));
        if (bad) problems.push(`${where}: ${said} was blocked by ${JSON.stringify(blockedBy)}`);
        else {
          if (blockedBy.reduce((n, x) => n + x[1], 0) !== blocked) problems.push(`${where}: ${said}'s blocks ${JSON.stringify(blockedBy)} don't add up to ${blocked}`);
          const text = (x) => x[0] >= 0 ? fn[x[0]] : '';
          if (new Set(blockedBy.map((x) => lower(text(x)))).size !== blockedBy.length) problems.push(`${where}: ${said} names a blocker twice`);
          for (let i = 1; i < blockedBy.length; i++) {
            if ((blockedBy[i - 1][1] - blockedBy[i][1] || -cmp(text(blockedBy[i - 1]), text(blockedBy[i]))) < 0) {
              problems.push(`${where}: ${said}'s blockers are out of order`);
            }
          }
          r.blocked += blocked;
        }
      }
      if (coverage) {
        if (!who) problems.push(`${where}: ${said} has coverage without a buffer`);
        if (!(Number.isInteger(held) && held > 0)) problems.push(`${where}: ${said} was held ${held} s`);
        const rows = coverCheck(coverage, fn, held, `${where}: ${said}`, problems, fn[spell]);
        if (covered) {
          if (estimate) problems.push(`${where}: ${said} is covered and has an estimate`);
          for (const [component, list] of rows) {
            const sum = list.reduce((n, c) => n + c.seconds, 0);
            if (sum < held - list.length) problems.push(`${where}: ${said} is covered, but its ${component} only ${sum} s of ${held}`);
          }
          r.covered++;
        }
        r.coverage++;
      } else if (covered) problems.push(`${where}: ${said} is covered by nothing`);
      if (estimate) {
        const parts = ['gain', 'error', 'moreCrits', 'biggerCrits', 'biggerHits', 'swings', 'crits', 'critDamage', 'hitDamage', 'without',
          'critsWithout', 'critDamageWithout', 'hitDamageWithout'];
        const bad = parts.filter((k) => typeof estimate[k] !== 'number' || !Number.isFinite(estimate[k]));
        if (bad.length) problems.push(`${where}: ${said}'s estimate has no ${bad.join(', ')}`);
        else {
          if (Math.abs(estimate.gain - (estimate.moreCrits + estimate.biggerCrits + estimate.biggerHits)) > 2) {
            problems.push(`${where}: ${said}'s estimate ${estimate.gain} isn't its parts ${estimate.moreCrits} + ${estimate.biggerCrits} + ${estimate.biggerHits}`);
          }
          if (estimate.error < 0 || estimate.swings < 1 || estimate.crits > estimate.swings || estimate.critsWithout > estimate.without) {
            problems.push(`${where}: ${said}'s estimate is ${JSON.stringify(estimate)}`);
          }
        }
        if (estimate.swings >= MIN_SWINGS) r.estimates++;
        else r.few++;
      }
      r.gifts++;
      r.procs += procs;
      r.exact += proc;
    }

    // Other blocks: [caster, spell as written, blocker (-1 none named), whom (-1 no one), count], only for casters whose own
    // log keeps blocks here, never a group buff listed (those count with their gifts), each once, by caster then count.
    if (s.otherBlocks != null) {
      if (!Array.isArray(s.otherBlocks) || !s.otherBlocks.length) problems.push(`${where}: otherBlocks is ${JSON.stringify(s.otherBlocks)}`);
      const listed = new Set([...(s.gifts ?? []).map((g) => lower(fn[g.spell])), ...(s.casts ?? []).map((c) => lower(fn[c[1]]))]);
      const seen = new Set();
      let last = null;
      for (const row of Array.isArray(s.otherBlocks) ? s.otherBlocks : []) {
        const [caster, spell, by, on, n] = Array.isArray(row) ? row : [];
        if (!Array.isArray(row) || row.length !== 5 || !valid(caster, fn) || !valid(spell, fn) || !(by === -1 || valid(by, fn)) ||
          !(on === -1 || valid(on, fn)) || !(Number.isInteger(n) && n > 0)) {
          problems.push(`${where}: the other block ${JSON.stringify(row)} isn't one`);
          continue;
        }
        const said = `${fn[caster]}'s ${fn[spell]} on ${on >= 0 ? fn[on] : 'no one named'}`;
        if (!recorded.has(lower(fn[caster]))) problems.push(`${where}: ${said} was blocked, where ${fn[caster]}'s blocks aren't recorded`);
        if (listed.has(lower(keyOf(fn[spell])))) problems.push(`${where}: ${said} is a group buff listed here, not another buff`);
        const key = [caster, spell, by, on].map((i) => i >= 0 ? lower(fn[i]) : '').join('\n');
        if (seen.has(key)) problems.push(`${where}: ${said} is listed twice`);
        seen.add(key);
        if (last && (cmp(fn[last[0]], fn[caster]) > 0 || (cmp(fn[last[0]], fn[caster]) === 0 && last[4] < n))) {
          problems.push(`${where}: the other blocks are out of order at ${said}`);
        }
        last = row;
        r.otherBlocks += n;
      }
    }

    // Procs only: the buffs given here whose only damage effect is their proc, so nothing to estimate: each once, in order,
    // never one with an estimate.
    if (s.procsOnly != null) {
      const given = new Set((s.gifts ?? []).map((g) => lower(fn[g.spell])));
      if (!Array.isArray(s.procsOnly) || !s.procsOnly.length || s.procsOnly.some((i) => !valid(i, fn))) {
        problems.push(`${where}: procsOnly is ${JSON.stringify(s.procsOnly)}`);
      } else {
        for (let i = 1; i < s.procsOnly.length; i++) if (s.procsOnly[i] <= s.procsOnly[i - 1]) problems.push(`${where}: procsOnly is out of order`);
        for (const i of s.procsOnly) {
          const key = lower(fn[i]);
          if (!given.has(key)) problems.push(`${where}: ${fn[i]} is procs only, but it isn't given here`);
          if ((s.gifts ?? []).some((g) => lower(fn[g.spell]) === key && g.estimate)) problems.push(`${where}: ${fn[i]} is procs only, with an estimate`);
          if (!r.procsOnly.includes(fn[i])) r.procsOnly.push(fn[i]);
        }
      }
    }

    // Casts: [caster, key, cast, at, how, ...reached], in the first fight they could buff, never reaching their caster.
    for (const c of s.casts ?? []) {
      const [caster, key, cast, at, how, ...reached] = c;
      if (!valid(caster, fn) || !valid(key, fn) || !valid(cast, fn) || !Number.isInteger(at) || ![0, 1, 2].includes(how) ||
        reached.some((i) => !valid(i, fn))) {
        problems.push(`${where}: the cast ${JSON.stringify(c)} isn't one`);
        continue;
      }
      const said = `${fn[caster]}'s ${fn[cast]} at ${at} s`;
      if (at > s.seconds - 1) problems.push(`${where}: ${said} is after the fight`);
      if (lower(keyOf(fn[cast])) !== lower(fn[key])) problems.push(`${where}: ${said} is shown as ${fn[key]}`);
      const who = reached.map((i) => lower(fn[i]));
      if (new Set(who).size !== who.length) problems.push(`${where}: ${said} reached someone twice`);
      if (who.includes(lower(fn[caster]))) problems.push(`${where}: ${said} counts its caster as reached`);
      if (how === 1 && who.length > 6) problems.push(`${where}: ${said} reached ${who.length} others, more than a group`);
      const t = seconds(s.start) + at;
      const earlier = windows.find((w) => w.number !== f.number && w.from < seconds(s.start) && t >= w.from && t <= w.to);
      if (earlier) problems.push(`${where}: ${said} was during fight ${earlier.number}`);
      r.casts[['landings', 'group', 'mass'][how]]++;
    }

    // Auras: those up in the fight by caster, aura and invoke, each with whom it likely reached (never its caster), by time
    // in its caster's group, and no estimate.
    if (!Array.isArray(s.auras)) problems.push(`${where} has no auras`);
    let prior = null;
    for (const a of s.auras ?? []) {
      if (!valid(a.caster, fn) || !valid(a.spell, fn) || !valid(a.cast, fn) || !Number.isInteger(a.from) ||
        !(a.to == null || Number.isInteger(a.to)) || !AURA_END.some((_, i) => i === a.end) || !Number.isInteger(a.seconds) ||
        !(a.pets == null || a.pets === true) || !(a.short == null || a.short === true) || !Array.isArray(a.reach)) {
        problems.push(`${where}: the aura ${JSON.stringify(a)} isn't one`);
        continue;
      }
      const said = `${fn[a.caster]}'s ${fn[a.cast]} from ${a.from} s`;
      if (Object.keys(a).some((k) => !['caster', 'spell', 'cast', 'from', 'to', 'end', 'seconds', 'pets', 'reach', 'short'].includes(k))) {
        problems.push(`${where}: ${said} has ${Object.keys(a).join(', ')}, more than coverage`);
      }
      if (ZONING_ENDS.includes(a.end) && !a.short) problems.push(`${where}: ${said} came down by zoning (${AURA_END[a.end]}), yet it isn't short-term`);
      r.auraEnds[a.end]++;
      if (a.short) r.shortAuras++;
      if (a.to != null && a.from > a.to) problems.push(`${where}: ${said} came down before it went up, at ${a.to} s`);
      if ((a.to == null) !== (a.end === 0)) problems.push(`${where}: ${said} came down at ${a.to} s, as end ${a.end}`);
      if (a.from > s.seconds - 1 || (a.to != null && a.to < 1)) problems.push(`${where}: ${said} wasn't up in the fight`);
      const up = Math.min(a.to ?? s.seconds - 1, s.seconds - 1) - Math.max(a.from, 0);
      if (a.seconds !== up) problems.push(`${where}: ${said} was up ${a.seconds} s in the fight, not ${up}`);
      if (lower(keyOf(fn[a.cast])) !== lower(fn[a.spell])) problems.push(`${where}: ${said} is shown as ${fn[a.spell]}`);
      const order = [fn[a.caster], fn[a.spell], a.from];
      if (prior && (cmp(prior[0], order[0]) || cmp(prior[1], order[1]) || prior[2] - order[2]) > 0) problems.push(`${where}: the auras are out of order at ${said}`);
      prior = order;
      let last = null;
      const who = new Set();
      for (const x of a.reach) {
        if (!valid(x.receiver, fn) || !Number.isInteger(x.seconds) || !Number.isInteger(x.confirmed) || x.seconds < 0 || x.confirmed < 0 ||
          x.seconds > a.seconds || (!x.seconds && !x.confirmed) || Object.keys(x).some((k) => !['receiver', 'seconds', 'confirmed', 'coverage'].includes(k))) {
          problems.push(`${where}: ${said} reached ${JSON.stringify(x)}`);
          continue;
        }
        const name = fn[x.receiver];
        if (x.coverage != null) {
          if (!Array.isArray(x.coverage) || !x.coverage.length || a.pets || !x.seconds) problems.push(`${where}: ${said} on ${name} is covered by ${JSON.stringify(x.coverage)}`);
          else coverCheck(x.coverage, fn, x.seconds, `${where}: ${said} on ${name}`, problems);
          r.auraCoverage++;
        }
        if (lower(name) === lower(fn[a.caster])) problems.push(`${where}: ${said} counts its caster as reached`);
        if (who.has(lower(name))) problems.push(`${where}: ${said} reached ${name} twice`);
        who.add(lower(name));
        if (last && ((x.seconds - last.seconds) || (x.confirmed - last.confirmed) || cmp(fn[last.receiver], name)) > 0) {
          problems.push(`${where}: ${said}'s receivers are out of order at ${name}`);
        }
        last = x;
        r.aurasConfirmed += x.confirmed;
      }
      r.auras++;
    }
  }
  return { r, problems };
}

// ---------- What the tab should show ----------

// The picked fights' support summed as support.js's gather sums it: what current() gives (buffers, groups), the stats, and
// each buff's receivers and each group's procs given and received, for the rows.
function sums(fights, overview) {
  const list = fights.filter((f) => f.s).map((f) => ({ number: f.number, data: f.s, start: seconds(f.s.start) * 1000,
    rows: new Map(f.s.players.map((p) => [f.s.names[p.name], p])) })).sort((a, b) => a.start - b.start || a.number - b.number);
  const byNumber = new Map(list.map((f) => [f.number, f]));
  const buffers = new Map(), players = new Map(), groups = new Map(), auras = new Map(), others = new Map();
  let total = 0, recorded = true;
  const spellOf = (buffer, key) => entry(entry(buffers, buffer || UNKNOWN, () => ({ key: buffer || UNKNOWN, name: buffer, spells: new Map() })).spells,
    key, () => ({ key, spellings: new Map(), giftCast: '', proc: 0, procs: 0, receivers: new Map(), casts: [], reached: new Set(), seen: new Set(),
      touched: new Set(), fights: new Set(), kept: new Set(), blocked: 0, blockedBy: new Map(), coverage: new Map(), held: 0, covered: 0,
      coveredBy: new Set(), likely: false, procsOnly: false }));
  const groupOf = (id) => entry(groups, id, () => ({ id, numbers: new Map(), sources: new Set(), members: new Map(), given: new Map(), received: new Map() }));
  const tally = (map, buffer, key, add) => {
    const t = entry(map, `${buffer}\n${key}`, () => ({ buffer, key, proc: 0, procs: 0, gain: 0, variance: 0, estimated: 0 }));
    t.proc += add.proc;
    t.procs += add.procs;
    if (add.estimate) {
      t.gain += add.estimate.gain;
      t.variance += add.estimate.error ** 2;
      t.estimated++;
    }
  };
  for (const f of list) {
    const d = f.data, names = d.names;
    total += d.seconds;
    for (const p of d.players) {
      const name = names[p.name];
      const x = entry(players, name, () => ({ name, cls: '', damage: 0, healing: 0, deaths: 0 }));
      x.damage += p.damage;
      x.healing += p.healing;
      x.deaths += p.deaths;
      if (p.class) x.cls = p.class;
      if (!p.damage && !p.healing && !p.deaths && !p.group) continue;
      const m = entry(groupOf(p.group).members, name, () => ({ name, damage: 0, healing: 0, deaths: 0, fights: 0 }));
      m.damage += p.damage;
      m.healing += p.healing;
      m.deaths += p.deaths;
      m.fights++;
    }
    for (const sg of d.groups) {
      const g = groupOf(sg.id);
      if (sg.number) g.numbers.set(sg.number, (g.numbers.get(sg.number) ?? 0) + 1);
      g.sources.add(sg.source);
    }
    const keeps = new Set((d.recorded ?? []).map((i) => lower(names[i])));
    const procsOnly = new Set((d.procsOnly ?? []).map((i) => lower(names[i])));
    const kept = (s, buffer) => {
      s.fights.add(f.number);
      if (buffer && keeps.has(lower(buffer))) s.kept.add(f.number);
      if (procsOnly.has(lower(s.key))) s.procsOnly = true;
    };
    for (const gift of d.gifts) {
      const buffer = gift.buffer >= 0 ? names[gift.buffer] : '';
      const key = names[gift.spell], receiver = gift.receiver >= 0 ? names[gift.receiver] : '';
      const s = spellOf(buffer, key);
      s.giftCast ||= names[gift.cast];
      kept(s, buffer);
      if (gift.blocked) {
        s.blocked += gift.blocked;
        for (const [by, n] of gift.blockedBy ?? []) {
          const k = by >= 0 ? names[by] : '';
          s.blockedBy.set(k, (s.blockedBy.get(k) ?? 0) + n);
        }
      }
      if (!gift.procs && !gift.estimate && !gift.coverage) continue;
      s.proc += gift.proc;
      s.procs += gift.procs;
      if (gift.procs) s.seen.add(receiver);
      s.touched.add(`${f.number}\n${receiver}`);
      const r = entry(s.receivers, receiver, () => ({ name: receiver, proc: 0, procs: 0, estimates: [], few: 0, coverage: new Map(), held: 0,
        covered: 0, coveredBy: new Set(), likely: false }));
      r.proc += gift.proc;
      r.procs += gift.procs;
      const estimate = gift.estimate && gift.estimate.swings >= MIN_SWINGS ? gift.estimate : null;
      if (estimate) r.estimates.push(estimate);
      else if (gift.estimate) r.few++;
      for (const c of gift.coverage ?? []) {
        addCover(s.coverage, c, names);
        addCover(r.coverage, c, names);
        if (gift.covered) {
          s.coveredBy.add(names[c.by]);
          r.coveredBy.add(names[c.by]);
        }
      }
      s.held += gift.held ?? 0;
      r.held += gift.held ?? 0;
      if (gift.covered) {
        s.covered++;
        r.covered++;
        if (gift.covered === 'likely') s.likely = r.likely = true;
      }
      const add = { proc: gift.proc, procs: gift.procs, estimate };
      if (gift.procs || gift.estimate) {
        tally(groupOf(f.rows.get(receiver)?.group ?? 0).received, buffer, key, add);
        if (buffer) tally(groupOf(f.rows.get(buffer)?.group ?? 0).given, buffer, key, add);
      }
    }
    for (const [caster, key, cast, at, how, ...reached] of d.casts) {
      const s = spellOf(names[caster], names[key]);
      s.spellings.set(names[cast], (s.spellings.get(names[cast]) ?? 0) + 1);
      kept(s, names[caster]);
      const who = reached.map((i) => names[i]);
      s.casts.push({ fight: f, at, how, spell: names[cast], reached: who });
      for (const name of who) {
        s.reached.add(name);
        if (how !== 1) s.seen.add(name);
        s.touched.add(`${f.number}\n${name}`);
      }
    }
    // A buffer's other buffs' blocks, by the spell as written: how many, by what, on whom.
    for (const [caster, spell, by, on, n] of d.otherBlocks ?? []) {
      const o = entry(entry(others, lower(names[caster]), () => new Map()), names[spell], () => ({ spell: names[spell], count: 0, by: new Map(),
        on: new Map() }));
      const k = by >= 0 ? names[by] : '', w = on >= 0 ? names[on] : '';
      o.count += n;
      o.by.set(k, (o.by.get(k) ?? 0) + n);
      o.on.set(w, (o.on.get(w) ?? 0) + n);
    }
    if (!d.auras) recorded = false;
    for (const a of d.auras ?? []) {
      const caster = names[a.caster], key = names[a.spell];
      const x = entry(auras, `${caster}\n${key}`, () => ({ caster, key, spellings: new Map(), ups: new Map(), seconds: 0, pets: false,
        short: false, receivers: new Map() }));
      x.spellings.set(names[a.cast], (x.spellings.get(names[a.cast]) ?? 0) + 1);
      const at = f.start + a.from * 1000;
      const up = entry(x.ups, at, () => ({ at, end: a.end, to: a.to == null ? null : f.start + a.to * 1000, seconds: 0 }));
      up.seconds += a.seconds;
      x.seconds += a.seconds;
      if (a.pets) x.pets = true;
      if (a.short) x.short = true;
      for (const r of a.reach) {
        const t = entry(x.receivers, names[r.receiver], () => ({ name: names[r.receiver], seconds: 0, confirmed: 0, coverage: new Map() }));
        t.seconds += r.seconds;
        t.confirmed += r.confirmed;
        for (const c of r.coverage ?? []) addCover(t.coverage, c, names);
      }
    }
  }
  const damageOf = (touched) => {
    let n = 0;
    for (const k of touched) {
      const cut = k.indexOf('\n');
      n += byNumber.get(+k.slice(0, cut))?.rows.get(k.slice(cut + 1))?.damage ?? 0;
    }
    return n;
  };

  const finished = [...buffers.values()].map((b) => {
    const spells = [...b.spells.values()].map((s) => {
      let gain = 0, variance = 0, few = 0, estimated = 0;
      for (const r of s.receivers.values()) {
        for (const e of r.estimates) {
          gain += e.gain;
          variance += e.error ** 2;
          estimated++;
        }
        few += r.few;
      }
      const reached = new Set([...s.reached, ...s.receivers.keys()]);
      reached.delete(b.name);
      const seen = new Set([...s.seen].filter((n) => reached.has(n)));
      s.casts.sort((x, y) => (x.fight.start + x.at * 1000) - (y.fight.start + y.at * 1000));
      const cast = [...s.spellings].sort((x, y) => y[1] - x[1])[0]?.[0] || s.giftCast || s.key;
      const receivers = [...s.receivers.values()].map((r) => {
        const gain = r.estimates.reduce((n, e) => n + e.gain, 0), variance = r.estimates.reduce((n, e) => n + e.error ** 2, 0);
        return { ...r, gain, variance, estimated: r.estimates.length > 0, coverage: coverList(r.coverage), procsOnly: s.procsOnly };
      }).sort((x, y) => y.proc - x.proc || byName(x.name, y.name));
      const recorded = s.kept.size > 0;
      return { key: s.key, cast, casts: s.casts, receivers, receiverNames: [...s.receivers.keys()], reached, seen, touched: s.touched, proc: s.proc,
        procs: s.procs, gain, range: range(variance), clear: estimated > 0 && gain - range(variance) > 0, few, estimated,
        damage: damageOf(s.touched), recorded, partial: recorded && s.kept.size < s.fights.size, blocked: s.blocked,
        blockedBy: blockedList(s.blockedBy), coverage: coverList(s.coverage), held: s.held, covered: s.covered, coveredBy: s.coveredBy,
        likely: s.likely, fights: s.fights, kept: s.kept, procsOnly: s.procsOnly };
    }).sort((x, y) => y.proc - x.proc || y.casts.length - x.casts.length || byName(x.key, y.key));
    // Only a clear estimate is shown on the buffer's row, and never orders the buffers.
    const best = spells.filter((s) => s.clear).sort((x, y) => y.gain - x.gain)[0] ?? null;
    const exact = spells.reduce((n, s) => n + s.proc, 0);
    const recorded = spells.some((s) => s.recorded);
    const fights = new Set(spells.flatMap((s) => [...s.fights])), kept = new Set(spells.flatMap((s) => [...s.kept]));
    const by = new Map();
    for (const s of spells) for (const [k, n] of s.blockedBy) by.set(k, (by.get(k) ?? 0) + n);
    return { key: b.key, name: b.name, spells, best, exact, estimated: spells.some((s) => s.estimated),
      procsOnly: spells.length > 0 && spells.every((s) => s.procsOnly),
      casts: spells.reduce((n, s) => n + s.casts.length, 0), reached: new Set(spells.flatMap((s) => [...s.reached])),
      recorded, partial: recorded && kept.size < fights.size, blocked: spells.reduce((n, s) => n + s.blocked, 0), blockedBy: blockedList(by),
      others: b.name ? [...others.get(lower(b.name))?.values() ?? []].map((o) => ({ spell: o.spell, count: o.count, by: blockedList(o.by),
        on: blockedList(o.on) })).sort((x, y) => y.count - x.count || byName(x.spell, y.spell)) : [] };
  }).sort((a, b) => (a.key === UNKNOWN) - (b.key === UNKNOWN) || b.exact - a.exact || b.casts - a.casts || byName(a.key, b.key));

  const span = list.length ? [list[0].start, Math.max(...list.map((f) => f.start + f.data.seconds * 1000))] : [0, 0];
  const grouped = [...groups.values()].filter((g) => g.members.size).map((g) => {
    const members = [...g.members.values()].sort((a, b) => b.damage - a.damage || byName(a.name, b.name));
    const number = [...g.numbers].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
    const source = [...SOURCES].reverse().find((s) => g.sources.has(s)) ?? SOURCES[2];
    let changes = 0;
    if (overview && g.id) {
      const start = seconds(overview.start) * 1000;
      // A player's stints back to back in the group (its source changing, as at a raid dump) are one stay.
      const stays = [], open = new Map();
      for (const [p, group, from, to] of overview.stints) {
        if (group !== g.id) continue;
        const s = open.get(p);
        if (s && from - s.to <= 1) s.to = Math.max(s.to, to);
        else {
          open.set(p, { from, to });
          stays.push(open.get(p));
        }
      }
      for (const { from, to } of stays) {
        const joined = start + from * 1000, left = start + to * 1000;
        if (from > 0 && joined >= span[0] && joined <= span[1]) changes++;
        if (to < overview.seconds - 1 && left >= span[0] && left <= span[1]) changes++;
      }
    }
    return { id: g.id, number, source, members, changes, damage: members.reduce((n, m) => n + m.damage, 0),
      healing: members.reduce((n, m) => n + m.healing, 0), deaths: members.reduce((n, m) => n + m.deaths, 0),
      given: [...g.given.values()].reduce((n, t) => n + t.proc, 0), received: [...g.received.values()].reduce((n, t) => n + t.proc, 0) };
  }).sort((a, b) => (a.id === 0) - (b.id === 0) || (a.number || 99) - (b.number || 99) || b.damage - a.damage);
  for (const g of grouped) g.name = g.id === 0 ? 'No known group' : g.number ? `Group ${g.number}` : `Group ${letters(g.id)}`;
  const named = new Map();
  for (const g of grouped) named.set(g.name, (named.get(g.name) ?? 0) + 1);
  for (const g of grouped) if (g.id && g.number && named.get(g.name) > 1) g.name += ` (${letters(g.id)})`;

  // Auras by caster and aura, never ranked; an invoke up in several fights once.
  const stampAt = (ms) => stampOf(ms / 1000);
  const aurasDone = [...auras.values()].map((x) => {
    const ups = [...x.ups.values()].sort((a, b) => a.at - b.at);
    const receivers = [...x.receivers.values()].map((r) => ({ ...r, coverage: coverList(r.coverage) }))
      .sort((a, b) => b.seconds - a.seconds || b.confirmed - a.confirmed || byName(a.name, b.name));
    return { id: `${x.caster} / ${x.key}`, caster: x.caster, spell: x.key, cast: [...x.spellings].sort((a, b) => b[1] - a[1])[0]?.[0] || x.key,
      invokes: ups.length, seconds: x.seconds, ends: AURA_END.map((_, i) => ups.filter((u) => u.end === i).length), pets: x.pets,
      short: x.short, confirmed: receivers.reduce((n, r) => n + r.confirmed, 0),
      ups: ups.map((u) => ({ at: stampAt(u.at), to: u.to == null ? null : stampAt(u.to), end: u.end, seconds: u.seconds })),
      receivers };
  }).sort((a, b) => byName(a.caster, b.caster) || byName(a.spell, b.spell));

  return {
    fights: list.map((f) => f.number), seconds: total, players, finished, grouped,
    stats: [count(finished.reduce((n, b) => n + b.exact, 0)), count(finished.filter((b) => b.name).length),
      count(finished.reduce((n, b) => n + b.casts, 0)), count(new Set(finished.flatMap((b) => [...b.reached])).size)],
    // As support.js's snapshot (current()) has them.
    buffers: finished.map((b) => ({ name: b.name || null, exact: b.exact, casts: b.casts, reached: b.reached.size,
      best: b.best ? { spell: b.best.key, gain: b.best.gain, range: Math.round(b.best.range) } : null, estimated: b.estimated,
      blocked: b.recorded ? b.blocked : null, others: b.others,
      spells: b.spells.map((s) => ({ spell: s.key, cast: s.cast, casts: s.casts.length, reached: s.reached.size, exact: s.proc, procs: s.procs,
        gain: s.estimated ? s.gain : null, range: s.estimated ? Math.round(s.range) : null, clear: s.estimated ? s.clear : null, few: s.few,
        damage: s.damage, receivers: s.receiverNames, seen: s.seen.size, blocked: s.recorded ? s.blocked : null, blockedBy: s.blockedBy,
        covered: s.covered, coverage: s.coverage.map(coverShot), held: s.held, procsOnly: s.procsOnly })) })),
    groups: grouped.map((g) => ({ id: g.id, name: g.name, number: g.number, source: g.source, members: g.members.map((m) => m.name),
      damage: g.damage, healing: g.healing, deaths: g.deaths, changes: g.changes })),
    recorded, aurasDone,
    auras: recorded ? aurasDone.map(({ id, ...a }) => ({ ...a, receivers: a.receivers.map((r) => ({ name: r.name, seconds: r.seconds,
      confirmed: r.confirmed, coverage: r.coverage.map(coverShot) })) })) : null
  };
}

// Each proc-giving buff's procs (the catalog's effects of its spell as cast and as shown), lower-cased without their
// ranks, by the buff's lower-cased key.
async function procFamilies(page, fights) {
  const asked = new Map();
  for (const f of fights) {
    for (const g of f.s?.gifts ?? []) {
      if (!g.procs) continue;
      entry(asked, lower(f.s.names[g.spell]), () => new Set([f.s.names[g.spell]])).add(f.s.names[g.cast]);
    }
  }
  const effects = await page.evaluate(async (list) => {
    const out = {};
    for (const [key, names] of list) {
      out[key] = [];
      for (const name of names) {
        const d = await Promise.resolve(window.ForgeSpells?.describe?.(name)).catch(() => null);
        if (d?.effects) out[key].push(...d.effects);
      }
    }
    return out;
  }, [...asked].map(([key, names]) => [key, [...names]]));
  return Object.fromEntries(Object.entries(effects).map(([key, list]) => [key,
    [...new Set(list.map((e) => PROC.exec(e)).filter(Boolean).map((m) => lower(base(family(m[1] ?? m[2])))))]]));
}

// Each fight's exact procs for each receiver against the master log: at most its lines of those buffs' procs by the
// receiver or their pets ("You" is the reference) in the fight.
function countLog(text, data, reference, families) {
  const problems = [];
  const r = { procLines: 0, receiversChecked: 0, receiversUnknownProcs: 0, exactChecked: 0, logProcDamage: 0 };
  const wanted = [];
  for (const f of data.fights) {
    const s = f.s;
    if (!s) continue;
    const receivers = new Map();
    for (const g of s.gifts) {
      if (!g.procs) continue;
      const x = entry(receivers, lower(s.names[g.receiver]), () => ({ name: s.names[g.receiver], proc: 0, procs: 0, families: new Set(), log: 0, lines: 0 }));
      x.proc += g.proc;
      x.procs += g.procs;
      for (const p of families[lower(s.names[g.spell])] ?? []) x.families.add(p);
    }
    if (!receivers.size) continue;
    const from = seconds(s.start);
    wanted.push({ number: f.number, from, to: from + s.seconds - 1, receivers, pets: new Map(f.pets.map(([pet, owner]) => [lower(pet), lower(owner)])) });
  }
  if (!wanted.length) return { r, problems };
  const me = lower(reference);
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes(' damage by ')) continue;
    const m = LINE.exec(line);
    const hit = m && HIT.exec(m[7]);
    if (!hit) continue;
    r.procLines++;
    const t = Date.UTC(+m[6], MONTHS.indexOf(m[1]), +m[2], +m[3], +m[4], +m[5]) / 1000;
    const proc = lower(base(family(hit[4])));
    const who = hit[1] === 'You' ? me : lower(hit[1]);
    for (const w of wanted) {
      if (t < w.from || t > w.to) continue;
      const x = w.receivers.get(w.pets.get(who) ?? who);
      if (x?.families.has(proc)) {
        x.log += +hit[3];
        x.lines++;
      }
    }
  }
  for (const w of wanted) {
    for (const x of w.receivers.values()) {
      if (!x.families.size) {
        r.receiversUnknownProcs++;
        continue;
      }
      r.receiversChecked++;
      r.exactChecked += x.proc;
      r.logProcDamage += x.log;
      if (x.proc > x.log || x.procs > x.lines) {
        problems.push(`fight ${w.number}: ${x.name} got ${x.proc} from ${x.procs} procs of others' buffs, more than the master log's ` +
          `${x.log} from ${x.lines} lines of ${[...x.families].join(', ')} by them`);
      }
    }
  }
  return { r, problems };
}

// ---------- The tab ----------

// Waits for the tab to draw these fights in this view (changed: and not what was drawn when mark() was called); returns
// what it drew.
async function drawn(page, numbers, view, changed = false, timeout = 240000) {
  const want = [...numbers].sort((a, b) => a - b).join();
  await page.waitForFunction(({ sel, want, view, changed }) => {
    const c = window.ForgeViews?.support?.current?.();
    const root = document.querySelector(sel);
    if (!c || !root || (changed && c === window.__supportMark)) return false;
    if (c.old) return !!root.querySelector('.notice');
    return [...c.fights].sort((a, b) => a - b).join() === want && c.view === view && !!root.querySelector('.ac-top');
  }, { sel: VIEW, want, view, changed }, { timeout });
  return page.evaluate(() => window.ForgeViews.support.current());
}
const mark = (page) => page.evaluate(() => { window.__supportMark = window.ForgeViews?.support?.current?.() ?? null; });
const pick = (page, value) => page.evaluate((v) => window.ForgeViews.segments.set(v), value);

// Every row's cells' text and titles.
const rowsOf = (page, selector) => page.locator(selector).evaluateAll((rows) => rows.map((row) => ({
  data: { ...row.dataset },
  cells: [...row.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim()),
  titles: [...row.cells].map((c) => c.title)
})));

// Text no number or name should leave, the card wider than the page, and error notices.
async function tidy(page) {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    const text = root?.innerText ?? '';
    return {
      junk: (text.match(/\b(undefined|NaN|null|Infinity)\b/g) ?? []).slice(0, 5),
      wide: root ? root.scrollWidth > root.clientWidth + 1 : false,
      page: document.documentElement.scrollWidth > window.innerWidth + 1,
      scrolling: [...(root?.querySelectorAll('.ac-table-box') ?? [])].filter((b) => b.scrollWidth > b.clientWidth + 1)
        .map((b) => b.querySelector('table')?.className ?? ''),
      errors: [...(root?.querySelectorAll('.notice.error') ?? [])].map((n) => n.innerText)
    };
  }, VIEW);
}

// The Auras section under the buffers (want: sums'): a row for each caster's aura, never an estimate; the aura that
// reached the most opened (whom it likely reached, its invokes, its effect), which r.aura records.
async function checkAuras(page, want, r) {
  const problems = [];
  r.auras = want.auras ? want.auras.length : 'not recorded';
  if (!want.auras) {
    const none = await page.locator(`${VIEW} .sp-auras-none`).allInnerTexts();
    if (!none.some((t) => t.startsWith('Auras weren\'t recorded'))) problems.push(`with auras not recorded the tab says ${JSON.stringify(none)}`);
    return problems;
  }
  if (!want.auras.length) {
    const none = await page.locator(`${VIEW} .sp-auras-none`).allInnerTexts();
    if (!none.some((t) => t.startsWith('No aura was up'))) problems.push(`with no aura up the tab says ${JSON.stringify(none)}`);
    return problems;
  }
  const rows = await rowsOf(page, `${VIEW} tr.sp-aura`);
  if (rows.length !== want.auras.length) problems.push(`${rows.length} aura rows for ${want.auras.length} auras`);
  rows.forEach((row, i) => {
    const a = want.aurasDone[i];
    if (!a) return;
    const ended = a.ends.map((n, k) => n ? `${AURA_END[k]}${a.ends.filter(Boolean).length > 1 || n > 1 ? ` ${count(n)}` : ''}` : null)
      .filter(Boolean).join(', ');
    const cells = [`▸ ${a.caster}`, `${a.spell}${a.pets ? ' (pets)' : ''}${a.short ? ' (short-term)' : ''}`, count(a.invokes), lasted(a.seconds),
      count(a.receivers.length), a.confirmed ? count(a.confirmed) : '—', ended];
    if (row.data.aura !== a.id || !row.cells[0].startsWith(cells[0]) || differ(row.cells.slice(1), cells.slice(1))) {
      problems.push(`aura row ${i + 1} says ${JSON.stringify(row.cells)}, not ${JSON.stringify(cells)}`);
    }
  });
  const text = await page.locator(`${VIEW} table.sp-auras`).innerText().catch(() => '');
  if (/[≈±]|no clear uplift|estimated/i.test(text)) problems.push('the auras\' table shows an estimate');

  const a = [...want.aurasDone].sort((x, y) => y.receivers.length - x.receivers.length || y.confirmed - x.confirmed)[0];
  await page.locator(`${VIEW} tr.sp-aura[data-aura="${a.id}"] button.ac-link`).click();
  const detail = page.locator(`${VIEW} tr.sp-aura.on + tr.sp-detail-row`);
  await detail.waitFor({ timeout: 30000 }).catch(() => problems.push(`${a.id} didn't open`));
  const now = await page.evaluate(() => window.ForgeViews.support.current());
  if (now.aura !== a.id) problems.push(`opening ${a.id} left the tab on the aura ${JSON.stringify(now.aura)}`);
  const receivers = await rowsOf(page, `${VIEW} tr.sp-aura.on + tr.sp-detail-row table.sp-aura-receivers tbody tr`);
  if (receivers.map((x) => x.data.receiver).join('\n') !== a.receivers.map((x) => x.name).join('\n')) {
    problems.push(`${a.id} reached ${receivers.map((x) => x.data.receiver).join(', ')}, not ${a.receivers.map((x) => x.name).join(', ')}`);
  }
  receivers.forEach((row, i) => {
    const x = a.receivers[i];
    const cells = x && [x.name, x.seconds ? lasted(x.seconds) : '—', x.confirmed ? count(x.confirmed) : '—',
      coverCellText(x.coverage, x.seconds)];
    if (x && differ(row.cells, cells)) problems.push(`${a.id}'s receiver ${x.name} says ${JSON.stringify(row.cells)}, not ${JSON.stringify(cells)}`);
  });
  const ups = await rowsOf(page, `${VIEW} tr.sp-aura.on + tr.sp-detail-row table.sp-aura-ups tbody tr`);
  if (ups.length !== Math.min(CAST_ROWS, a.ups.length)) problems.push(`${a.id} lists ${ups.length} invokes of ${a.ups.length}`);
  ups.forEach((row, i) => {
    const u = a.ups[i];
    const cells = u && [u.at.slice(11), lasted(u.seconds), `${AURA_END[u.end]}${u.to == null ? '' : ` at ${u.to.slice(11)}`}`];
    if (u && (row.cells[0] !== cells[0] || differ(row.cells.slice(-2), cells.slice(1)))) {
      problems.push(`${a.id}'s invoke ${i + 1} says ${JSON.stringify(row.cells)}, not ${JSON.stringify(cells)}`);
    }
  });
  const more = await detail.locator('button.more').count();
  if ((a.ups.length > CAST_ROWS) !== (more > 0)) problems.push(`${a.id} has ${a.ups.length} invokes and ${more ? 'a' : 'no'} Show all button`);
  const effect = await page.waitForFunction((sel) => {
    const x = document.querySelector(`${sel} tr.sp-aura.on + tr.sp-detail-row .sp-effects`);
    return x && x.textContent !== '…' ? x.textContent : false;
  }, VIEW, { timeout: 30000 }).then((h) => h.jsonValue(), () => null);
  if (!effect || effect === 'not in the spell catalog') problems.push(`${a.cast}'s effect shows as ${JSON.stringify(effect)}`);
  const said = await detail.innerText().catch(() => '');
  if (!said.includes('No damage estimate') || /[≈±]|no clear uplift/.test(said)) problems.push(`${a.id} opened shows an estimate, or doesn't say it has none`);
  r.aura = { id: a.id, cast: a.cast, effect, invokes: a.invokes, seconds: a.seconds, ends: a.ends, confirmed: a.confirmed,
    receivers: a.receivers.slice(0, 8).map((x) => `${x.name} ${x.seconds}/${x.confirmed}`) };

  // A buffer's auras: a line under their row, open or not, each a button that opens it under Auras and scrolls to it.
  const lines = await page.locator(`${VIEW} tr.sp-buffer`).evaluateAll((list) => list.map((row) => {
    let next = row.nextElementSibling;
    while (next && !next.classList.contains('sp-buffer') && !next.classList.contains('sp-buffer-auras')) next = next.nextElementSibling;
    return next?.classList.contains('sp-buffer-auras') && next.dataset.buffer === row.dataset.buffer ? next.innerText.replace(/\s+/g, ' ').trim() : null;
  }));
  const linked = [];
  lines.forEach((line, i) => {
    const b = want.finished[i];
    if (!b) return;
    const mine = b.name ? want.aurasDone.filter((x) => lower(x.caster) === lower(b.name)) : [];
    const text = mine.length ? `${mine.length === 1 ? 'Aura' : 'Auras'} (coverage only, no estimate): ` + mine.map((x) =>
      `${x.spell} up ${lasted(x.seconds)}, reached ${count(x.receivers.length)}${x.short ? ' (short-term)' : ''}`).join('; ') : null;
    if (line !== text) problems.push(`the auras' line under ${b.name || 'Not known'} says ${JSON.stringify(line)}, not ${JSON.stringify(text)}`);
    linked.push(...mine);
  });
  r.bufferAuras = linked.map((x) => x.id);
  const link = linked.find((x) => x.id !== a.id) ?? linked[0];
  if (link) {
    await page.locator(`${VIEW} button.sp-aura-link[data-aura-link="${link.id}"]`).click();
    const where = await page.waitForFunction(({ sel, id }) => {
      if (window.ForgeViews.support.current()?.aura !== id) return false;
      const row = [...document.querySelectorAll(`${sel} tr.sp-aura.on`)].find((x) => x.dataset.aura === id);
      const box = row?.getBoundingClientRect();
      return box ? { top: box.top, bottom: box.bottom, height: window.innerHeight } : false;
    }, { sel: VIEW, id: link.id }, { timeout: 30000 }).then((h) => h.jsonValue(), () => null);
    if (!where) problems.push(`the auras' line button for ${link.id} didn't open it`);
    else if (where.top < 0 || where.bottom > where.height) problems.push(`the auras' line button for ${link.id} left its row out of view (${JSON.stringify(where)})`);
  }
  return problems;
}

// The tab over the whole raid, its Buffers and Groups views, against the data (gather's); screenshots in folder.
async function checkViews(page, folder, data) {
  const problems = [];
  const r = {};
  const size = page.viewportSize();
  await pick(page, '');
  await showView(page, 'support', { view: 'buffers' });
  const numbers = data.fights.map((f) => f.number);
  const got = await drawn(page, numbers, 'buffers');
  if (got.old) return { r, problems: ['the tab says the raid was merged before it'] };
  const want = sums(data.fights, data.raid);
  r.buffers = want.buffers.length;
  r.named = want.buffers.filter((b) => b.name).length;
  r.groups = want.groups.length;
  r.stats = want.stats;
  const d = differ({ buffers: got.buffers, groups: got.groups, auras: got.auras }, { buffers: want.buffers, groups: want.groups, auras: want.auras });
  if (d) problems.push(`the tab's numbers differ from the engine's, summed: ${d}`);
  if (got.aura !== '') problems.push(`the tab opens with the aura ${JSON.stringify(got.aura)} open`);
  // The rule itself: "no clear uplift" whenever gain − 1.96 × SE ≤ 0, never a 0 or a negative gain as a number.
  const rules = [[98, 2500, UNCLEAR], [99, 2500, '≈99 ± 98'], [0, 0, UNCLEAR], [-5, 1, UNCLEAR], [1, 0, '≈1 ± 0'], [-250000, 1e10, UNCLEAR]];
  const texts = await page.evaluate((list) => list.map(([g, v]) => window.ForgeViews.support.estimateText?.(g, v) ?? null), rules);
  rules.forEach(([g, v, w], i) => {
    if (texts[i] !== w) problems.push(`an estimate of ${g} with variance ${v} shows "${texts[i]}", not "${w}"`);
  });
  r.unclear = { spells: want.finished.reduce((n, b) => n + b.spells.filter((s) => s.estimated && !s.clear).length, 0),
    clear: want.finished.reduce((n, b) => n + b.spells.filter((s) => s.clear).length, 0),
    buffers: want.finished.filter((b) => b.estimated && !b.best).length };

  // The Buffers view: the stats and a row for each buffer.
  const stats = await page.locator(`${VIEW} .ac-stats .ac-stat .v`).allInnerTexts();
  if (want.finished.length && stats.join('|') !== want.stats.join('|')) problems.push(`the stats say ${stats.join(', ')}, not ${want.stats.join(', ')}`);
  if (!want.finished.length) {
    const empty = await page.locator(`${VIEW} p.ac-loading`).allInnerTexts();
    if (!empty.some((t) => t.startsWith('No group buff or song'))) problems.push(`with no buffers the tab says ${JSON.stringify(empty)}`);
  }
  const rows = await rowsOf(page, `${VIEW} tr.sp-buffer`);
  if (rows.length !== Math.min(BUFFER_ROWS, want.finished.length)) problems.push(`${rows.length} buffer rows for ${want.finished.length} buffers`);
  // Blocked: "—" for no one named, "not recorded" where no picked fight has the buffer's own log of those lines, never 0 there.
  const blockedOf = (x, known) => !known ? '—' : !x.recorded ? NOT_RECORDED : count(x.blocked);
  rows.forEach((row, i) => {
    const b = want.finished[i];
    if (!b) return;
    const cells = [`▸ ${b.name || 'Not known'}`, count(b.casts), count(b.reached.size), blockedOf(b, !!b.name), b.exact ? count(b.exact) : '—',
      b.best ? `≈${count(b.best.gain)} ± ${count(b.best.range)}` : b.estimated ? UNCLEAR : b.procsOnly ? PROCS_ONLY : '—'];
    const bad = row.data.buffer !== b.key || !row.cells[0].startsWith(cells[0]) || row.cells[1] !== cells[1] || row.cells[2] !== cells[2] ||
      row.cells[3] !== cells[3] || !row.cells[4].startsWith(cells[4]) || row.cells[5] !== cells[5];
    if (bad) problems.push(`buffer row ${i + 1} says ${JSON.stringify(row.cells)}, not ${JSON.stringify(cells)}`);
    if (b.name && b.recorded && b.blocked && !row.titles[3].includes(`blocked by ${b.blockedBy.map(([k, n]) => `${k || 'not named'} ${count(n)}`).join(', ')}`)) {
      problems.push(`${b.name}'s blocks say ${JSON.stringify(row.titles[3])} on hover`);
    }
  });
  r.blocks = { buffers: want.finished.filter((b) => b.name && b.recorded).length, notRecorded: want.finished.filter((b) => b.name && !b.recorded).length,
    blocked: want.finished.reduce((n, b) => n + b.blocked, 0),
    top: want.finished.filter((b) => b.blocked).sort((x, y) => y.blocked - x.blocked).slice(0, 5)
      .map((b) => `${b.name} ${b.blocked}: ${b.blockedBy.slice(0, 3).map(([k, n]) => `${k || 'not named'} ${n}`).join(', ')}`),
    others: want.finished.filter((b) => b.others.length).map((b) => `${b.name}: ${othersText(b.others)}`) };
  // A buffer's other buffs that didn't take hold: a line under their row, open or not, the top three, every one on hover; and
  // the Blocked heading says it counts the group buffs listed.
  const lines = await page.locator(`${VIEW} tr.sp-buffer`).evaluateAll((list) => list.map((row) => {
    const next = row.nextElementSibling;
    return next?.classList.contains('sp-others') && next.dataset.buffer === row.dataset.buffer
      ? { text: next.innerText.trim(), title: next.cells[0]?.title ?? '' } : null;
  }));
  lines.forEach((line, i) => {
    const b = want.finished[i];
    if (!b) return;
    const text = b.others.length ? othersText(b.others) : null;
    if ((line?.text ?? null) !== text) problems.push(`the line under ${b.name || 'Not known'} says ${JSON.stringify(line?.text ?? null)}, not ${JSON.stringify(text)}`);
    else if (line && !b.others.every((o) => line.title.includes(`\n${o.spell} ×${count(o.count)}: `) &&
      line.title.includes(`on ${o.on.map(([k, n]) => `${k || 'no one named'} ×${count(n)}`).join(', ')}`))) {
      problems.push(`the line under ${b.name} says ${JSON.stringify(line.title)} on hover`);
    }
  });
  const heading = want.finished.length ? await page.locator(`${VIEW} table.sp-buffers thead th`).nth(3).getAttribute('title', { timeout: 5000 })
    .catch(() => null) : '';
  if (want.finished.length && !heading?.startsWith('Applications of the group buffs listed')) {
    problems.push(`the Blocked heading says ${JSON.stringify(heading)} on hover, not that it counts the group buffs listed`);
  }
  r.covered = { spells: want.finished.reduce((n, b) => n + b.spells.filter((s) => s.coverage.length).length, 0),
    whole: want.finished.flatMap((b) => b.spells.filter((s) => s.covered).map((s) => `${b.name || UNKNOWN} / ${s.key} ${s.covered}` +
      `${s.estimated ? '' : ' (no estimate)'}: ${coveredText(s.coveredBy, s.likely)}`)).slice(0, 12) };

  // The top named buffer opened, and their top buff: whom it helped, its casts, what it does on hover.
  const top = want.finished.find((b) => b.name && b.spells.length);
  if (top) {
    await page.locator(`${VIEW} tr.sp-buffer[data-buffer="${top.key}"] button.sp-toggle`).click();
    await page.waitForFunction(({ sel, key, n }) => document.querySelectorAll(`${sel} tr.sp-spell-row[data-buffer="${key}"]`).length === n,
      { sel: VIEW, key: top.key, n: top.spells.length }, { timeout: 30000 }).catch(() => problems.push(`${top.name}'s buffs didn't open`));
    const spells = await page.locator(`${VIEW} tr.sp-spell-row[data-buffer="${top.key}"]`).evaluateAll((list) => list.map((row) => ({
      key: row.dataset.spellKey, spell: row.querySelector('span.sp-spell')?.dataset.spell ?? '', shown: row.querySelector('span.sp-spell')?.textContent ?? '',
      cells: [...row.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim())
    })));
    const estimateOf = (x) => x.estimated ? estimateText(x.gain, x.range ?? range(x.variance)) : x.covered ? coveredText(x.coveredBy, x.likely)
      : x.procsOnly ? PROCS_ONLY : x.few ? 'too few swings' : '—';
    spells.forEach((row, i) => {
      const s = top.spells[i];
      if (!s) return;
      const cells = [s.key, count(s.casts.length), count(s.reached.size), blockedOf(s, true), s.proc ? count(s.proc) : '—', estimateOf(s)];
      if (row.key !== s.key || row.spell !== s.cast || row.shown !== s.key || row.cells[1] !== cells[1] || row.cells[2] !== cells[2] ||
        row.cells[3] !== cells[3] || !row.cells[4].startsWith(cells[4]) || !row.cells[5].startsWith(cells[5])) {
        problems.push(`${top.name}'s buff row ${i + 1} says ${JSON.stringify(row)}, not ${JSON.stringify(cells)} (${s.cast})`);
      }
    });
    const s = top.spells[0];
    r.opened = { buffer: top.name, spell: s.key, cast: s.cast, casts: s.casts.length, receivers: s.receivers.length, exact: s.proc,
      gain: s.estimated ? Math.round(s.gain) : null, range: s.estimated ? Math.round(s.range) : null };
    await page.locator(`${VIEW} tr.sp-spell-row[data-buffer="${top.key}"][data-spell-key="${s.key}"] button.ac-link`).click();
    const detail = page.locator(`${VIEW} tr.sp-detail-row`);
    await detail.waitFor({ timeout: 30000 }).catch(() => problems.push(`${top.name}'s ${s.key} didn't open`));
    const now = await page.evaluate(() => window.ForgeViews.support.current());
    if (now.buffer !== top.key || now.spell !== s.key) problems.push(`opening ${s.key} left the tab on ${now.buffer} / ${now.spell}`);
    const receivers = await rowsOf(page, `${VIEW} tr.sp-detail-row table.sp-receivers tbody tr`);
    const names = receivers.map((x) => x.data.receiver);
    if (names.join('\n') !== s.receivers.map((x) => x.name).join('\n')) {
      problems.push(`${s.key}'s receivers are ${names.join(', ')}, not ${s.receivers.map((x) => x.name).join(', ')}`);
    }
    receivers.forEach((row, i) => {
      const x = s.receivers[i];
      const estimate = x && estimateOf(x);
      const covered = x && coverCellText(x.coverage, x.held);
      if (x && (row.cells[1] !== (x.procs ? count(x.procs) : '—') || row.cells[2] !== (x.proc ? count(x.proc) : '—') ||
        row.cells[3] !== estimate || row.cells.at(-1) !== covered)) {
        problems.push(`${s.key}'s receiver ${x.name} says ${JSON.stringify(row.cells)}`);
      }
    });
    // Its detail says whether its blocks are recorded, how many and what blocked them, and what covered it.
    const said = await detail.innerText().catch(() => '');
    if (!s.recorded && !said.includes('Blocked: not recorded.')) problems.push(`${s.key}'s blocks aren't recorded, and its detail doesn't say so`);
    if (s.recorded && s.blocked && !said.includes(`Blocked: ${s.blocked === 1 ? '1 application' : `${count(s.blocked)} applications`} didn't take hold`)) {
      problems.push(`${s.key} was blocked ${s.blocked} times, and its detail doesn't say so`);
    }
    const covers = s.coverage.slice(0, 8).map((c) => coverText(c, s.held)).join(', ') + (s.coverage.length > 8
      ? `, and ${s.coverage.length - 8} more, at most ${percentText(s.coverage[8].seconds, s.held) || '0%'} each` : '');
    if (s.coverage.length && !said.includes(`Covered: ${covers}, of the ${lasted(s.held)}`)) {
      problems.push(`${s.key}'s coverage isn't ${covers} in its detail`);
    }
    if (s.reached.size > s.seen.size && !said.includes(`seen ${count(s.seen.size)}, likely (same group) ${count(s.reached.size - s.seen.size)}`)) {
      problems.push(`${s.key}'s detail doesn't split whom it reached into seen ${s.seen.size} and likely ${s.reached.size - s.seen.size}`);
    }
    const casts = await rowsOf(page, `${VIEW} tr.sp-detail-row table.sp-casts tbody tr`);
    const gos = await page.locator(`${VIEW} tr.sp-detail-row table.sp-casts tbody tr`).evaluateAll((rows) => rows.map((row) => {
      const go = row.querySelector('button.sp-go');
      return go ? { fight: Number(go.dataset.fight), moment: go.dataset.moment } : null;
    }));
    if (casts.length !== Math.min(CAST_ROWS, s.casts.length)) problems.push(`${s.key} lists ${casts.length} casts of ${s.casts.length}`);
    casts.forEach((row, i) => {
      const c = s.casts[i];
      const reached = c && (c.reached.length ? c.reached.join(', ') : 'no one else');
      if (c && (!row.cells.includes(c.spell) || row.cells.at(-2) !== reached)) problems.push(`${s.key}'s cast ${i + 1} says ${JSON.stringify(row.cells)}`);
      // An Events link for each cast from the pull on (a fight's events start there).
      const go = c && c.at >= 0 ? { fight: c.fight.number, moment: stampOf(c.fight.start / 1000 + c.at) } : null;
      if (c && !same(gos[i], go)) problems.push(`${s.key}'s cast ${i + 1} links to Events ${JSON.stringify(gos[i])}, not ${JSON.stringify(go)}`);
    });
    const more = await detail.locator('button.more').count();
    if ((s.casts.length > CAST_ROWS) !== (more > 0)) problems.push(`${s.key} has ${s.casts.length} casts and ${more ? 'a' : 'no'} Show all button`);
    // What it does, on hover (actions.js).
    const name = page.locator(`${VIEW} tr.sp-spell-row.on span.sp-spell`).first();
    await name.hover();
    r.hover = await page.waitForFunction((sel) => {
      const x = document.querySelector(`${sel} tr.sp-spell-row.on span.sp-spell`);
      return x?.hasAttribute('data-described') && x.title ? x.title : false;
    }, VIEW, { timeout: 15000 }).then((h) => h.jsonValue(), () => null);
    if (!r.hover) problems.push(`hovering ${s.cast} says nothing of what it does`);
    else if (!r.hover.startsWith(s.cast)) problems.push(`hovering ${s.cast} says ${JSON.stringify(r.hover.slice(0, 80))}`);

    // The first cast's Events link: the Events tab at that moment, marking the caster's "begins casting" (or singing) line
    // of that second, else (a cast the logs show only by its landings) the second's first line; then back here.
    const first = gos.findIndex(Boolean);
    if (first >= 0) {
      const go = gos[first];
      await detail.locator('table.sp-casts tbody tr').nth(first).locator('button.sp-go').click();
      r.events = await page.waitForFunction(([n, t]) => {
        const focus = window.ForgeViews.events?.current?.()?.focus;
        return window.ForgeViews.tabs?.current?.() === 'events' && focus?.fight === n && focus.at === t && focus.row >= 0;
      }, [go.fight, seconds(go.moment) * 1000], { timeout: 60000 }).then(() => `fight ${go.fight} at ${go.moment}`, () => null);
      if (!r.events) problems.push(`${s.key}'s cast at ${go.moment} didn't open the Events tab there`);
      else {
        const got = await page.evaluate(async ([n, t]) => {
          const focus = window.ForgeViews.events.current().focus;
          const lines = await window.ForgeViews.events.lines(n);
          const same = [];
          lines.forEach((line, i) => { if (line.startsWith(`${t} `)) same.push({ i, text: line.slice(t.length + 1) }); });
          const drawn = document.querySelector('#events-view .ev-row.focus');
          return { row: focus.row, same, drawn: drawn ? Number(drawn.dataset.row) : null };
        }, [go.fight, go.moment]);
        const begun = `${lower(top.name)} begins `;
        const want = Math.max(0, got.same.findIndex((x) => lower(x.text).startsWith(begun) && /^(casting|singing) /.test(x.text.slice(begun.length))));
        const marked = got.same.findIndex((x) => x.i === got.row);
        r.eventsLink = { moment: go.moment, marked, of: got.same.length, line: got.same[marked]?.text ?? null };
        if (!got.same.length) problems.push(`the Events tab has no line at ${go.moment}, when ${top.name}'s ${s.key} was cast`);
        else if (marked !== want) {
          problems.push(`${s.key}'s cast at ${go.moment} marks line ${marked + 1} of that second's ${got.same.length}, ` +
            `"${got.same[marked]?.text}", not line ${want + 1}, "${got.same[want].text}"`);
        }
        if (got.drawn !== got.row) problems.push(`${s.key}'s cast at ${go.moment} marks row ${got.row}, but row ${got.drawn} is drawn marked`);
      }
      await showView(page, 'support');
      await page.locator(`${VIEW} tr.sp-detail-row table.sp-casts`).waitFor({ timeout: 30000 })
        .catch(() => problems.push(`back on the Support tab, ${top.name}'s ${s.key} isn't open`));
    }
  }
  problems.push(...await checkAuras(page, want, r));
  // The caveat says estimates skip a receiver's swings after they die (the engine's rule), in plain words.
  const caveats = await page.locator(`${VIEW} p.sp-caveat`).allInnerTexts();
  if (want.finished.length && !caveats.some((c) => c.includes('Dying takes off every buff'))) {
    problems.push('the buffers\' caveat doesn\'t say that dying takes off every buff');
  }
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(300);
    const t = await tidy(page);
    r[`scrolling${width}`] = t.scrolling;
    if (t.junk.length) problems.push(`the Buffers view shows ${t.junk.join(', ')}`);
    if (t.wide || t.page) problems.push(`the Buffers view is wider than the page at ${width}`);
    // An opened buff's wide tables may scroll sideways on their own, never the buffers' table with its estimates.
    if (t.scrolling.some((c) => c.includes('sp-buffers') || c.includes('sp-auras'))) problems.push(`the buffers' or auras' table scrolls sideways at ${width}`);
    if (t.errors.length) problems.push(`the Buffers view says ${t.errors.join(' ')}`);
    await page.locator(VIEW).screenshot({ path: path.join(folder, `support-${width}.png`) });
  }
  await page.setViewportSize(size);

  // The Groups view: a row for each group, then the first known one opened.
  await page.locator(`${VIEW} button[data-sp-view="groups"]`).click();
  await drawn(page, numbers, 'groups');
  const groups = await rowsOf(page, `${VIEW} tr.sp-group`);
  if (groups.length !== want.grouped.length) problems.push(`${groups.length} group rows for ${want.grouped.length} groups`);
  groups.forEach((row, i) => {
    const g = want.grouped[i];
    if (!g) return;
    const cells = [`▸ ${g.name}`, g.members.map((m) => m.name).join(', '), count(g.damage), count(want.seconds ? g.damage / want.seconds : 0),
      count(g.healing), count(g.deaths), g.given ? count(g.given) : '—', g.received ? count(g.received) : '—',
      g.id ? SOURCE_LABEL[g.source] : '—'];
    if (row.data.group !== String(g.id) || differ(row.cells, cells)) problems.push(`group row ${i + 1} says ${JSON.stringify(row.cells)}, not ${JSON.stringify(cells)}`);
  });
  r.sources = Object.fromEntries(SOURCES.map((s) => [s, want.grouped.filter((g) => g.id && g.source === s).length]));
  const known = want.grouped.find((g) => g.id);
  if (known) {
    // Its members' classes: a raid dump's, else the spells' guesses (classes.js), once worked out.
    const guessed = await classesOf(page);
    await page.locator(`${VIEW} tr.sp-group[data-group="${known.id}"] button.ac-link`).click();
    const members = page.locator(`${VIEW} tr.sp-detail-row table.sp-members tbody tr`);
    await members.first().waitFor({ timeout: 30000 }).catch(() => problems.push(`${known.name} didn't open`));
    const listed = await rowsOf(page, `${VIEW} tr.sp-detail-row table.sp-members tbody tr`);
    if (listed.map((x) => x.data.member).join('\n') !== known.members.map((m) => m.name).join('\n')) {
      problems.push(`${known.name}'s members are ${listed.map((x) => x.data.member).join(', ')}, not ${known.members.map((m) => m.name).join(', ')}`);
    }
    const wrong = listed.filter((x) => x.cells[1] !== (guessed[lower(x.data.member)] ?? '—'));
    if (wrong.length) {
      problems.push(`${known.name}'s classes ${JSON.stringify(wrong.slice(0, 3).map((x) => [x.data.member, x.cells[1]]))} aren't classes.js's`);
    }
    r.openedGroup = { name: known.name, members: listed.length, classes: listed.map((x) => x.titles[1]).filter(Boolean).length };
  } else {
    const empty = await page.locator(`${VIEW} p.ac-loading`).allInnerTexts();
    if (!empty.some((t) => t.startsWith('No groups could be told'))) problems.push(`with no groups the tab says ${JSON.stringify(empty)}`);
  }
  const caveat = await page.locator(`${VIEW} p.sp-caveat`).innerText().catch(() => '');
  if (want.grouped.some((g) => g.id && g.source === SOURCES[2]) && !caveat.includes('are estimates')) problems.push('inferred groups aren\'t called estimates');
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(300);
    const t = await tidy(page);
    if (t.junk.length) problems.push(`the Groups view shows ${t.junk.join(', ')}`);
    if (t.wide || t.page) problems.push(`the Groups view is wider than the page at ${width}`);
    await page.locator(VIEW).screenshot({ path: path.join(folder, `support-groups-${width}.png`) });
  }
  await page.setViewportSize(size);
  await showView(page, 'support', { view: 'buffers' });
  return { r, problems };
}

// The engine's support checked, the tab against it, and (log: { text, reference }, the master log) the procs against the
// master log; the data and proc families for a later countLog.
async function checkCase(page, folder, log = null) {
  const data = await gather(page);
  const checked = check(data);
  const families = await procFamilies(page, data.fights);
  const views = await checkViews(page, folder, data);
  // A size watch, not a rule: each fight's support JSON (support-N.json on a raid page), in bytes.
  const sizes = data.fights.map((f) => (f.s ? Buffer.byteLength(JSON.stringify(f.s)) : 0));
  const json = { fights: sizes.length, total: sizes.reduce((a, b) => a + b, 0), largest: Math.max(0, ...sizes), sizes };
  const r = { ...checked.r, json, views: views.r };
  const problems = [...checked.problems, ...views.problems];
  if (log?.text) {
    const counted = countLog(log.text, data, log.reference, families);
    Object.assign(r, counted.r);
    problems.push(...counted.problems);
  }
  return { r, data, families, problems };
}

// ---------- Raid dumps ----------

// The classes the page's spells tell (classes.js), lower-cased name -> class.
async function classesOf(page) {
  return page.evaluate(async () => {
    const known = window.ForgeClasses?.of?.(window.ForgeViews.segments.breakdown());
    if (!known) return {};
    await Promise.resolve(known.promise).catch(() => {});
    const out = {};
    for (const [name, guess] of known.result ?? []) if (guess?.name) out[name] = guess.name;
    return out;
  });
}

// A made-up raid dump of the raid's own groups at the middle fight's start: each group then (numbered 1… in the groups'
// order, six at most) and the fights' other players ungrouped; its file (the game's name on the raid's clock), rows and
// the id the engine gives it.
function roster({ raid, fights }, server, classes = {}) {
  const sorted = fights.filter((f) => f.s).sort((a, b) => seconds(a.s.start) - seconds(b.s.start));
  const middle = sorted[Math.floor(sorted.length / 2)];
  const moment = seconds(middle.s.start) - seconds(raid.start);
  const fit = (name) => /^[A-Za-z]{1,24}$/.test(name ?? '');
  const spelled = (name) => name[0].toUpperCase() + name.slice(1).toLowerCase();
  const classOf = (name) => CLASSES.includes(classes[lower(name)]) ? classes[lower(name)] : 'Warrior';
  const then = new Map();
  for (const [p, g, from, to] of raid.stints) if (from <= moment && to > moment && fit(raid.names[p])) entry(then, g, () => []).push(raid.names[p]);
  const rows = [], listed = new Set();
  let number = 0;
  for (const [, members] of [...then].sort((a, b) => a[0] - b[0])) {
    const take = members.filter((n) => !listed.has(lower(n))).slice(0, 6);
    if (!take.length || number === 12) continue;
    number++;
    take.forEach((n, i) => {
      listed.add(lower(n));
      rows.push({ group: number, name: spelled(n), level: 125, class: classOf(n), rank: i === 0 ? 'Group Leader' : '' });
    });
  }
  for (const f of sorted) {
    for (const p of f.s.players) {
      const n = f.s.names[p.name];
      if (rows.length >= 72 || !fit(n) || listed.has(lower(n))) continue;
      listed.add(lower(n));
      rows.push({ group: 0, name: spelled(n), level: 125, class: classOf(n), rank: '' });
    }
  }
  if (rows.length) rows[0].rank = 'Raid Leader';
  const made = stampOf(seconds(raid.start) + moment);
  const compact = made.replace(/[-: ]/g, '');
  const fileName = `RaidRoster_${server}-${compact.slice(0, 8)}-${compact.slice(8)}.txt`;
  const text = rows.map((x) => `${x.group}\t${x.name}\t${x.level}\t${x.class}\t${x.rank}\t\t\tYes\t\r\n`).join('');
  const id = crypto.createHash('sha256').update(`${compact}\n${rows.map((x) => `${x.group}\t${x.name}\t${x.level}\t${x.class}\t${x.rank}\n`).join('')}`, 'utf8')
    .digest('base64').replace(/\+/g, '-').replace(/\//g, '_').slice(0, 22);
  return { moment, made, fileName, text, rows, id, fight: middle.number, groups: number };
}

// The raid's groups with the dump placed at `at`: each of its groups one of the raid's then, numbered as it numbers them,
// surely from then; its ungrouped raiders and everyone it doesn't list in no group; its classes known.
function checkPlaced(raid, dump, at) {
  const problems = [];
  const names = raid.names;
  const then = new Map();
  for (const s of raid.stints) if (s[2] <= at && s[3] > at) then.set(lower(names[s[0]]), s);
  const label = new Map();
  const grouped = new Set(dump.rows.filter((x) => x.group > 0).map((x) => lower(x.name)));
  for (const row of dump.rows) {
    const s = then.get(lower(row.name));
    if (row.group === 0) {
      if (s) problems.push(`${row.name}, in no group in the dump, is in group ${s[1]} when it was made`);
      continue;
    }
    if (!s) {
      problems.push(`${row.name}, in the dump's group ${row.group}, is in no group when it was made`);
      continue;
    }
    if (s[2] === at ? s[4] !== 0 : s[4] === 2) problems.push(`${row.name}'s group when the dump was made is known from ${SOURCES[s[4]]}`);
    if (label.has(row.group) ? label.get(row.group) !== s[1] : [...label.values()].includes(s[1])) {
      problems.push(`the dump's group ${row.group} isn't one of the raid's groups when it was made (${row.name} is in group ${s[1]})`);
    }
    if (!label.has(row.group)) label.set(row.group, s[1]);
  }
  for (const [name, s] of then) if (!grouped.has(name)) problems.push(`${names[s[0]]}, not in the dump's groups, is in group ${s[1]} when it was made`);
  for (const [number, group] of label) {
    if (!raid.numbers.some(([g, t, n]) => g === group && t === at && n === number)) problems.push(`group ${group} isn't numbered ${number} when the dump was made`);
  }
  const classes = new Map(Object.entries(raid.classes ?? {}).map(([n, c]) => [lower(n), c]));
  const wrong = dump.rows.filter((x) => classes.get(lower(x.name)) !== x.class);
  if (wrong.length) problems.push(`the classes of ${wrong.slice(0, 5).map((x) => `${x.name} (${classes.get(lower(x.name)) ?? 'none'}, not ${x.class})`).join(', ')} aren't the dump's`);
  return problems;
}

// The merge page (forge.cjs's first case, built): a broken raid dump and a made-up one dropped beside the logs.
async function checkDumpDrop(page, folder, data) {
  const problems = [];
  const r = {};
  const server = (await page.locator('#sources .source .title .tag').allInnerTexts()).map((t) => t.trim()).find(Boolean);
  if (!server) return { r, problems: ['the logs name no server'] };
  const dump = roster(data, server, await classesOf(page));
  r.dump = { fileName: dump.fileName, rows: dump.rows.length, groups: dump.groups, fight: dump.fight, moment: dump.moment };
  if (!dump.groups) problems.push('the raid has no groups to make a raid dump of');

  // Broken: refused, the report kept.
  const broken = path.join(folder, dump.fileName.replace('.txt', ' (1).txt'));
  fs.writeFileSync(broken, 'This is not a raid dump\r\n');
  await page.setInputFiles('#pick-files', broken);
  await idle(page);
  r.broken = await page.locator('#dumps li.dump-error').first().waitFor({ timeout: 30000 }).then(() => page.locator('#dumps li.dump-error').first().innerText(), () => null);
  if (!/isn't a raid dump/.test(r.broken ?? '')) problems.push(`a broken raid dump says ${JSON.stringify(r.broken)}`);
  if (!await page.locator('#report').isVisible()) problems.push('dropping a raid dump put the report away');

  // A good one: placed on the raid's clock (the merge page knows no time zone), its groups exact from then.
  const file = path.join(folder, dump.fileName);
  fs.writeFileSync(file, dump.text);
  await mark(page);
  await page.setInputFiles('#pick-files', file);
  await idle(page);
  const item = page.locator(`#dumps li.source.dump[data-dump="${dump.id}"]`);
  r.placed = await item.locator('.dump-placed').waitFor({ timeout: 120000 }).then(() => item.locator('.dump-placed').innerText(),
    async () => (await item.innerText().catch(() => null)));
  if (!/^On the raid's clock at /.test(r.placed ?? '')) problems.push(`the dropped raid dump says ${JSON.stringify(r.placed)}`);
  if (await page.locator('#dumps li.dump-error').count()) problems.push('the broken raid dump\'s error stayed');
  const listed = await page.evaluate(() => window.ForgeDumps.list());
  if (listed.length !== 1 || listed[0].id !== dump.id) problems.push(`the page has the raid dumps ${JSON.stringify(listed.map((d) => d.id))}, not ${dump.id}`);
  const withDump = await gather(page);
  const placed = withDump.raid?.dumps ?? [];
  r.overview = placed[0];
  if (placed.length !== 1 || placed[0].id !== dump.id) problems.push(`the raid has the dumps ${JSON.stringify(placed)}`);
  else {
    const d = placed[0];
    if (d.how !== 'clock' || d.at !== dump.moment || d.problem || d.raiders !== dump.rows.length || d.groups !== dump.groups ||
      d.fileName !== dump.fileName || d.made !== dump.made || d.source !== 'name' || !(d.matched * 2 >= d.raiders)) {
      problems.push(`the dump is placed as ${JSON.stringify(d)}, not at ${dump.moment} s by the raid's clock`);
    }
    problems.push(...checkPlaced(withDump.raid, dump, d.at));
  }
  const checked = check(withDump);
  r.check = checked.r;
  problems.push(...checked.problems.map((p) => `with the dump: ${p}`));
  const middle = withDump.fights.find((f) => f.number === dump.fight)?.s;
  r.numbered = (middle?.groups ?? []).filter((g) => g.number).map((g) => `${g.number}: ${g.source}`);
  if (!r.numbered.length) problems.push(`fight ${dump.fight}, when the dump was made, has no group the dump numbers`);

  // The Groups view of that fight: the dump's numbers, its classes.
  await pick(page, String(dump.fight));
  await showView(page, 'support', { view: 'groups' });
  const got = await drawn(page, [dump.fight], 'groups', true);
  const fromDump = (got.groups ?? []).filter((g) => g.source === SOURCES[0] && g.number);
  r.groupsView = (got.groups ?? []).map((g) => `${g.name}: ${g.source}`);
  if (!got.groups?.some((g) => g.number)) problems.push(`the Groups view of fight ${dump.fight} numbers no group`);
  const open = fromDump[0] ?? got.groups?.find((g) => g.number);
  if (open) {
    await page.locator(`${VIEW} tr.sp-group[data-group="${open.id}"] button.ac-link`).click();
    const members = await page.locator(`${VIEW} tr.sp-detail-row table.sp-members tbody tr`).evaluateAll((list) => list.map((row) => ({
      name: row.dataset.member, cls: row.cells[1].innerText.trim(), title: row.cells[1].title })));
    const rows = new Map(dump.rows.map((x) => [lower(x.name), x]));
    const inDump = members.filter((m) => rows.has(lower(m.name)));
    const wrong = inDump.filter((m) => m.cls !== rows.get(lower(m.name)).class || m.title !== `${m.cls}, from raid dump`);
    if (!inDump.length) problems.push(`${open.name} has none of the dump's raiders`);
    if (wrong.length) problems.push(`${open.name}'s classes aren't the dump's: ${JSON.stringify(wrong.slice(0, 3))}`);
    r.openedGroup = { name: open.name, members: members.length, fromDump: inDump.length };
  }
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.waitForTimeout(300);
  await page.locator(VIEW).screenshot({ path: path.join(folder, 'support-dump-groups.png') });
  await page.locator('#dumps').scrollIntoViewIfNeeded();
  await page.locator('#dumps').screenshot({ path: path.join(folder, 'dumps.png') });

  // Removed: the raid's groups as before it.
  await mark(page);
  await item.locator('button.remove').click();
  await page.waitForFunction(() => !document.querySelector('#dumps li.source.dump'), null, { timeout: 30000 })
    .catch(() => problems.push('removing the raid dump left it listed'));
  const after = await gather(page);
  if (!same(after.raid, data.raid)) problems.push(`without the dump the raid's groups aren't as before it: ${differ(after.raid, data.raid)}`);
  const changed = after.fights.filter((f, i) => !same(f.s, data.fights[i]?.s)).map((f) => f.number);
  if (changed.length) problems.push(`without the dump fights ${changed.join(', ')} aren't as before it`);
  await pick(page, '');
  await showView(page, 'support', { view: 'buffers' });
  await drawn(page, data.fights.map((f) => f.number), 'buffers', true);
  return { r, problems };
}

// ---------- A raid page ----------

// The stored support-N.json and support.json against the engine's (raidpages.cjs's engine answers, its breakdowns among
// them), and checked.
async function checkStored({ read, engine, manifest }) {
  const problems = [];
  const r = { files: 0, bytes: 0, largest: 0 };
  if (!manifest.support) problems.push('the manifest doesn\'t say the support is stored');
  for (const f of engine.fights.fights) {
    const raw = await read(`support-${f.number}.json`, false).catch((e) => {
      problems.push(e.message);
      return null;
    });
    if (!raw) continue;
    if (!same(JSON.parse(raw.toString('utf8')), engine[`support-${f.number}`])) problems.push(`support-${f.number}.json differs from the engine's answer`);
    Object.assign(r, { files: r.files + 1, bytes: r.bytes + raw.length, largest: Math.max(r.largest, raw.length) });
  }
  const overview = await read('support.json').catch((e) => {
    problems.push(e.message);
    return null;
  });
  if (overview && !same(overview, engine.supportRaid)) problems.push(`support.json differs from the engine's answer: ${differ(overview, engine.supportRaid)}`);
  const data = { raid: engine.supportRaid, fights: engine.fights.fights.map((f) => {
    const b = engine[`breakdown-${f.number}`];
    return { number: f.number, s: engine[`support-${f.number}`], pets: (b?.pets ?? []).map(([pet, owner]) => [b.names[pet], b.names[owner]]) };
  }) };
  const checked = check(data);
  r.data = checked.r;
  problems.push(...checked.problems);
  return { r, problems };
}

// Waits for the raid to be merged again (ready, under a new base); returns it.
async function merged(api, id, before, timeout = 900000) {
  const until = Date.now() + timeout;
  for (;;) {
    const raid = await api('GET', `raids/${id}`);
    if (raid.status === 'ready' && raid.results?.base && raid.results.base !== before) return raid;
    if (raid.status === 'failed') throw new Error(`the merge failed: ${raid.message}`);
    if (Date.now() > until) throw new Error(`no new merge in ${timeout / 1000} s (${raid.status})`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

// What the raid dumps section says about a file once it says something: a line naming it that matches pattern, or an error
// (a removal's doesn't name the file). An add or a removal clears what the last one said before it sends anything.
async function saidOf(page, name, pattern) {
  const said = await page.waitForFunction(({ name, source }) => {
    const li = [...document.querySelectorAll('#dump-list li.dump-said, #dump-list li.dump-error')]
      .find((x) => x.classList.contains('dump-error') || (x.textContent.includes(name) && new RegExp(source).test(x.textContent)));
    return li ? li.textContent.trim() : null;
  }, { name, source: pattern.source }, { timeout: 60000 });
  return said.jsonValue();
}

// raid.html, with the edit link (raidpages.cjs's first raid, merged): a dump from another server refused; a dump of the
// raid's groups added, merged in, placed and stored; removed, which merges the raid as before. api: raidpages.cjs's (no
// token); apiBase: its address, for a removal without the token; blobs(): the raid's blobs.
async function checkDumpUpload({ page, id, folder, api, apiBase, blobs, server, data }) {
  const problems = [];
  const r = {};
  const first = await api('GET', `raids/${id}`);
  if (!Array.isArray(first.dumps)) return { r, problems: ['the raid has no list of raid dumps'] };
  // checkCase leaves the Support tab open; the raid dumps section is in the Logs tab.
  await showView(page, 'logs');
  if (!await page.locator('#raid-dumps').isVisible()) problems.push('raid.html shows no Raid dumps section');
  const original = await (await fetch(`${first.results.base}support.json`)).json();
  const dump = roster(data, server, await classesOf(page));
  r.dump = { fileName: dump.fileName, rows: dump.rows.length, groups: dump.groups, moment: dump.moment };

  // Another server's: refused, nothing stored.
  const elsewhere = dump.fileName.replace(`RaidRoster_${server}-`, 'RaidRoster_elsewhere-');
  fs.writeFileSync(path.join(folder, elsewhere), dump.text);
  await page.setInputFiles('#dump-file', path.join(folder, elsewhere));
  r.elsewhere = await saidOf(page, elsewhere, /^Added /).catch(() => null);
  if (!/server/.test(r.elsewhere ?? '') || !await page.locator('#dump-list li.dump-error').count()) problems.push(`a raid dump from another server says ${JSON.stringify(r.elsewhere)}`);
  if ((await api('GET', `raids/${id}`)).dumps.length) problems.push('a raid dump from another server was kept');

  // The raid's own: added, merged in, placed by the time zones of the raid's logs and of the dump.
  fs.writeFileSync(path.join(folder, dump.fileName), dump.text);
  await page.setInputFiles('#dump-file', path.join(folder, dump.fileName));
  r.added = await saidOf(page, dump.fileName, /^Added /).catch(() => null);
  if (!/^Added /.test(r.added ?? '')) problems.push(`adding the raid dump says ${JSON.stringify(r.added)}`);
  let raid = null;
  try {
    raid = await merged(api, id, first.results.base);
  } catch (e) {
    return { r, problems: [...problems, `with the raid dump: ${e.message}`] };
  }
  const kept = raid.dumps.find((d) => d.id === dump.id);
  r.kept = kept;
  if (raid.dumps.length !== 1 || !kept || kept.raiders !== dump.rows.length || kept.groups !== dump.groups || kept.fileName !== dump.fileName ||
    kept.made !== dump.made || kept.source !== 'name') problems.push(`the raid lists the dumps ${JSON.stringify(raid.dumps)}`);
  const overview = await (await fetch(`${raid.results.base}support.json`)).json();
  const d = (overview.dumps ?? []).find((x) => x.id === dump.id);
  r.placed = d;
  if (!d) problems.push(`support.json has the dumps ${JSON.stringify(overview.dumps)}`);
  else {
    const zoned = Number.isInteger(raid.results.utcOffset) && Number.isInteger(d.utcOffset);
    const at = dump.moment + (zoned ? (raid.results.utcOffset - d.utcOffset) * 60 : 0);
    r.zones = { raid: raid.results.utcOffset ?? null, dump: d.utcOffset ?? null };
    if (d.how !== (zoned ? 'zone' : 'clock') || d.at !== at || d.problem || !(d.matched * 2 >= d.raiders)) {
      problems.push(`the dump is placed as ${JSON.stringify(d)}, not at ${at} s by ${zoned ? 'the time zones' : 'the raid\'s clock'}`);
    }
    if (at !== dump.moment) r.zoneShift = at - dump.moment;
    problems.push(...checkPlaced(overview, dump, d.at));
  }
  const checked = check({ raid: overview, fights: [] });
  problems.push(...checked.problems.map((p) => `with the dump: ${p}`));
  const item = page.locator(`#dump-list li.source.dump[data-dump="${dump.id}"]`);
  r.shown = await item.locator('.dump-placed').waitFor({ timeout: 600000 }).then(() => item.locator('.dump-placed').innerText(), () => null);
  if (!/^On the raid's clock at /.test(r.shown ?? '')) problems.push(`raid.html says of the dump ${JSON.stringify(r.shown ?? await item.innerText().catch(() => null))}`);
  await page.locator('#raid-dumps').scrollIntoViewIfNeeded();
  await page.locator('#raid-dumps').screenshot({ path: path.join(folder, 'raid-dumps.png') });
  const stored = blobs();
  if (!stored.includes(`clips/dumps/${id}/${dump.id}.json`)) problems.push(`the dump's rows aren't stored: ${stored.filter((b) => b.includes('dumps/')).join(', ')}`);

  // Only the raid's creator removes it.
  const bare = await fetch(`${apiBase}/raids/${id}/dumps/${dump.id}`, { method: 'DELETE' });
  r.withoutToken = bare.status;
  if (bare.ok) problems.push(`removing the dump without the edit link answered ${bare.status}`);
  await page.locator(`#dump-list li.source.dump[data-dump="${dump.id}"] button.remove`).click();
  r.removed = await saidOf(page, dump.fileName, /^Removed /).catch(() => null);
  if (!/^Removed /.test(r.removed ?? '')) problems.push(`removing the raid dump says ${JSON.stringify(r.removed)}`);
  try {
    raid = await merged(api, id, raid.results.base);
  } catch (e) {
    return { r, problems: [...problems, `without the raid dump: ${e.message}`] };
  }
  if (raid.dumps.length) problems.push(`the removed dump is still listed: ${JSON.stringify(raid.dumps)}`);
  const again = await (await fetch(`${raid.results.base}support.json`)).json();
  if (!same(again, original)) problems.push(`without the dump support.json isn't as before it: ${differ(again, original)}`);
  const left = blobs().filter((b) => b.includes('/dumps/'));
  if (left.length) problems.push(`the removed dump left ${left.join(', ')}`);
  await page.waitForFunction(() => !document.querySelector('#dump-list li.source.dump') &&
    document.getElementById('raid-status')?.textContent.startsWith('Merged'), null, { timeout: 600000 })
    .catch(() => problems.push('raid.html still lists the removed dump'));
  await page.waitForSelector('#report', { state: 'visible', timeout: 120000 }).catch(() => problems.push('the report didn\'t come back'));
  return { r, problems };
}

// A raid merged before the Support tab (its manifest without "support"): raid.html?tab=support says so.
async function checkOld(browser, url, stored, folder) {
  const problems = [];
  const r = {};
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.on('pageerror', (e) => problems.push(`page error ${e.message}`));
  await page.route(`${stored}manifest.json`, async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    delete json.support;
    await route.fulfill({ response, json });
  });
  const address = new URL(url);
  address.search = '?tab=support';
  await page.goto(address.href);
  const notice = page.locator(`${VIEW} p.notice`);
  r.notice = await notice.first().waitFor({ timeout: 180000 }).then(() => notice.first().innerText(), () => null);
  if (!/^This raid was merged before the Support tab existed/.test(r.notice ?? '')) {
    problems.push(`the tab says ${JSON.stringify(r.notice ?? (await page.locator(VIEW).innerText().catch(() => '')).slice(0, 200))}`);
  }
  r.old = await page.evaluate(() => window.ForgeViews?.support?.current?.()?.old ?? null);
  if (r.old !== true) problems.push(`the tab's state says old: ${r.old}`);
  if (await page.locator(`${VIEW} .ac-stats`).count()) problems.push('the tab shows stats');
  await page.locator(VIEW).screenshot({ path: path.join(folder, 'support-old.png') }).catch(() => {});
  await page.close();

  // A raid merged before auras, blocks and coverage were kept (support-N.json without "auras" or "recorded", its gifts
  // without blocks or coverage): its buffers, their blocks not recorded, and its auras not recorded.
  const before = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  before.on('pageerror', (e) => problems.push(`page error ${e.message}`));
  await before.route((u) => u.href.startsWith(stored) && /^support-\d+\.json$/.test(u.href.slice(stored.length).split('?')[0]), async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    delete json.auras;
    delete json.recorded;
    delete json.otherBlocks;
    delete json.procsOnly;
    json.gifts = json.gifts.filter((g) => g.procs || g.estimate).map(({ blocked, blockedBy, coverage, held, covered, ...g }) => g);
    await route.fulfill({ response, json });
  });
  await before.goto(address.href);
  const none = before.locator(`${VIEW} .sp-auras-none`);
  r.aurasNotRecorded = await none.first().waitFor({ timeout: 240000 }).then(() => none.first().innerText(), () => null);
  if (!/^Auras weren't recorded for /.test(r.aurasNotRecorded ?? '')) {
    problems.push(`without auras kept the tab says ${JSON.stringify(r.aurasNotRecorded ?? (await before.locator(VIEW).innerText().catch(() => '')).slice(0, 200))}`);
  }
  const state = await before.evaluate(() => window.ForgeViews?.support?.current?.() ?? null);
  if (state?.auras !== null || !state?.buffers?.length) problems.push(`without auras kept the tab's state has auras ${JSON.stringify(state?.auras)?.slice(0, 80)} and ${state?.buffers?.length} buffers`);
  if (await before.locator(`${VIEW} table.sp-auras`).count()) problems.push('without auras kept the tab shows an auras\' table');
  const kept = (state?.buffers ?? []).filter((b) => b.blocked !== null || b.others?.length ||
    b.spells.some((s) => s.blocked !== null || s.coverage.length || s.covered));
  if (kept.length) problems.push(`without blocks kept the tab has blocks or coverage for ${kept.map((b) => b.name).join(', ')}`);
  const blocked = await before.locator(`${VIEW} tr.sp-buffer`).evaluateAll((rows) => rows.map((row) => [row.dataset.buffer, row.cells[3]?.innerText.trim()]));
  const wrong = blocked.filter(([, text], i) => text !== (state?.buffers?.[i]?.name ? 'not recorded' : '—'));
  r.notRecorded = blocked.filter(([, text]) => text === 'not recorded').length;
  if (!blocked.length || wrong.length) problems.push(`without blocks kept the Blocked cells say ${JSON.stringify(wrong.slice(0, 3))}`);
  // Nor any buffer's auras line, nor "procs only" (not known then).
  const later = await before.locator(`${VIEW} tr.sp-buffer-auras, ${VIEW} .sp-procs-only`).count();
  if (later || (state?.buffers ?? []).some((b) => b.spells.some((s) => s.procsOnly))) problems.push(`without auras kept the tab shows ${later} auras lines or "procs only" cells`);
  await before.close();
  return { r, problems };
}

// ---------- A raider's own case ----------

// local-data/support.json beside the config, when there: its logs merged over its window on the merge page, checked as a
// case, its procs against its master log, and its buffers' numbers against what it expects (gain to ±1). Screenshots in
// folder.
async function checkPrivate(browser, base, configPath, folder) {
  const file = path.join(path.dirname(configPath), 'local-data', 'support.json');
  if (!fs.existsSync(file)) return { r: { skipped: `no ${file}` }, problems: [] };
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  const files = c.files.map((f) => path.resolve(path.dirname(file), f));
  fs.mkdirSync(folder, { recursive: true });
  const problems = [];
  const r = { name: c.name };
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`page error ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) problems.push(m.text()); });
  await page.goto(base);
  await page.waitForSelector('#engine', { state: 'hidden', timeout: 120000 });
  await page.setInputFiles('#pick-files', files);
  await idle(page);
  await page.selectOption('#reference', c.reference);
  await idle(page);
  // Set directly: the merge page's From field (#start) is hidden by style.css's rule for raids.html's start card (#start).
  const set = (id, value) => page.$eval(id, (x, v) => { x.value = v; }, value);
  if (c.start) await set('#start', c.start);
  if (c.end) await set('#end', c.end);
  r.window = `${await page.inputValue('#start')} – ${await page.inputValue('#end')}`;
  await page.click('#build');
  await page.waitForSelector('#report', { state: 'visible', timeout: 900000 });
  await idle(page);

  const checked = await checkCase(page, folder);
  r.support = checked.r;
  problems.push(...checked.problems);
  await showView(page, 'logs');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  const saved = path.join(folder, download.suggestedFilename());
  await download.saveAs(saved);
  await idle(page);
  const counted = countLog(fs.readFileSync(saved, 'utf8'), checked.data, c.reference, checked.families);
  r.log = counted.r;
  problems.push(...counted.problems);

  // The numbers the tab shows for the buffers asked about, whole raid, and their procs by receiver.
  await pick(page, '');
  await showView(page, 'support', { view: 'buffers' });
  const got = await drawn(page, checked.data.fights.map((f) => f.number), 'buffers');
  const who = [...new Set([...(c.report ?? []), ...Object.keys(c.expect?.buffers ?? {})])];
  r.numbers = {};
  for (const name of who) {
    const b = got.buffers?.find((x) => lower(x.name) === lower(name));
    if (!b) {
      r.numbers[name] = null;
      continue;
    }
    r.numbers[name] = { exact: b.exact, casts: b.casts, reached: b.reached, best: b.best, spells: Object.fromEntries(b.spells.map((s) => {
      const byReceiver = {};
      for (const f of checked.data.fights) {
        for (const g of f.s?.gifts ?? []) {
          if (g.buffer < 0 || lower(f.s.names[g.buffer]) !== lower(name) || f.s.names[g.spell] !== s.spell || !g.proc) continue;
          const to = f.s.names[g.receiver];
          byReceiver[to] = (byReceiver[to] ?? 0) + g.proc;
        }
      }
      return [s.spell, { cast: s.cast, casts: s.casts, reached: s.reached, exact: s.exact, procs: s.procs,
        gain: s.gain === null ? null : Math.round(s.gain), range: s.range, few: s.few, damage: s.damage, procsOnly: s.procsOnly,
        byReceiver: Object.keys(byReceiver).length ? byReceiver : undefined }];
    })) };
  }
  for (const [name, spells] of Object.entries(c.expect?.buffers ?? {})) {
    for (const [key, want] of Object.entries(spells)) {
      const s = r.numbers[name]?.spells?.[key];
      if (!s) {
        problems.push(`${name}'s ${key} isn't shown`);
        continue;
      }
      if ('exact' in want && s.exact !== want.exact) problems.push(`${name}'s ${key} shows ${s.exact} of procs, the case expects ${want.exact}`);
      if ('gain' in want && (s.gain === null) !== (want.gain === null)) problems.push(`${name}'s ${key} shows an estimate of ${s.gain}, the case expects ${want.gain}`);
      else if ('gain' in want && want.gain !== null && Math.abs(s.gain - want.gain) > 1) problems.push(`${name}'s ${key} shows ≈${s.gain}, the case expects ≈${want.gain}`);
      if ('procsOnly' in want && !!s.procsOnly !== want.procsOnly) problems.push(`${name}'s ${key} is${s.procsOnly ? '' : 'n\'t'} procs only, the case expects otherwise`);
    }
  }
  // Their auras, whole raid ({ caster: { aura: { short } } } when the case expects some): under Auras, and on the line under
  // the caster's buffer row.
  r.auraEnds = Object.fromEntries((got.auras ?? []).map((a) => [`${a.caster} / ${a.spell}${a.short ? ' (short-term)' : ''}`,
    Object.fromEntries(a.ends.map((n, i) => [AURA_END[i], n]).filter(([, n]) => n))]));
  for (const [name, list] of Object.entries(c.expect?.auras ?? {})) {
    const line = await page.locator(`${VIEW} tr.sp-buffer-auras`).evaluateAll((rows, who) =>
      rows.find((x) => x.dataset.buffer.toLowerCase() === who)?.innerText ?? '', lower(name));
    for (const [spell, want] of Object.entries(list)) {
      const a = got.auras?.find((x) => lower(x.caster) === lower(name) && x.spell === spell);
      if (!a) problems.push(`${name}'s ${spell} isn't under Auras`);
      else if ('short' in want && !!a.short !== want.short) problems.push(`${name}'s ${spell} is${a.short ? '' : 'n\'t'} short-term, the case expects otherwise`);
      if (!line.includes(spell)) problems.push(`the auras' line under ${name} says ${JSON.stringify(line)}, without ${spell}`);
    }
  }
  // Their other buffs that didn't take hold, whole raid ({ buffer: { spell as written: count } } when the case expects some).
  r.otherBlocks = Object.fromEntries((got.buffers ?? []).filter((b) => b.others?.length)
    .map((b) => [b.name, Object.fromEntries(b.others.map((o) => [o.spell, o.count]))]));
  for (const [name, spells] of Object.entries(c.expect?.otherBlocks ?? {})) {
    const shown = Object.entries(r.otherBlocks).find(([k]) => lower(k) === lower(name))?.[1] ?? {};
    for (const [spell, n] of Object.entries(spells)) {
      if (shown[spell] !== n) problems.push(`the line under ${name} shows ${spell} ×${shown[spell] ?? 0}, the case expects ×${n}`);
    }
  }
  // The first buffer asked about opened alone, on each of their two largest buffs in turn, for the screenshots: the
  // whole view, then the buffers' table cut down to its headings and that buffer's rows.
  const mine = got.buffers?.find((x) => x.name && lower(x.name) === lower(who[0] ?? ''));
  const buffs = mine ? [...mine.spells].sort((a, b) => ((b.exact ?? 0) + (b.clear ? b.gain : 0)) - ((a.exact ?? 0) + (a.clear ? a.gain : 0)))
    .slice(0, 2) : [];
  const opened = `${VIEW} tr.sp-buffer button.sp-toggle[aria-expanded="true"]`;
  for (let i = 0; i < 50 && buffs.length && await page.locator(opened).count(); i++) {
    await page.locator(opened).first().click();
    await page.waitForTimeout(100);
  }
  for (const [n, buff] of [...buffs.entries(), ...(buffs.length ? [] : [[0, null]])]) {
    if (buff) {
      await showView(page, 'support', { view: 'buffers', buffer: mine.name, spell: buff.spell });
      if (!await page.locator(`${VIEW} tr.sp-buffer[data-buffer="${mine.name}"]`).count()) {
        await page.locator(`${VIEW} .ac-table-box + button.more`).click().catch(() => {});
      }
      const shown = await page.waitForFunction(({ sel, name, spell }) => {
        const c = window.ForgeViews?.support?.current?.();
        return c?.buffer === name && c.spell === spell && !!document.querySelector(`${sel} tr.sp-detail-row table.sp-receivers`);
      }, { sel: VIEW, name: mine.name, spell: buff.spell }, { timeout: 30000 }).then(() => true, () => false);
      if (!shown) {
        problems.push(`${mine.name}'s ${buff.spell} didn't open`);
        continue;
      }
    }
    for (const width of [1280, 1920]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(300);
      if (n === 0) await pageShot(page, VIEW, path.join(folder, `support-own-${width}.png`));
      if (!buff) continue;
      // The other buffers' rows hidden (through the style object: the page's CSP refuses style sheets added to it).
      await page.evaluate(({ sel, name }) => {
        for (const row of document.querySelectorAll(`${sel} table.sp-buffers tr.sp-buffer, ${sel} table.sp-buffers tr.sp-others, ${sel} table.sp-buffers tr.sp-buffer-auras`)) {
          if (row.dataset.buffer !== name) row.style.display = 'none';
        }
      }, { sel: VIEW, name: mine.name });
      await pageShot(page, `${VIEW} table.sp-buffers`, path.join(folder, `support-own-buff${n + 1}-${width}.png`));
      await page.evaluate((sel) => {
        for (const row of document.querySelectorAll(`${sel} table.sp-buffers tr.sp-buffer, ${sel} table.sp-buffers tr.sp-others, ${sel} table.sp-buffers tr.sp-buffer-auras`)) row.style.display = '';
      }, VIEW);
    }
  }
  r.screenshots = mine ? { buffer: mine.name, buffs: buffs.map((s) => s.spell) } : undefined;

  // The auras (coverage only): the first buffer asked about's aura opened, else the one that reached the most.
  r.auras = got.auras?.map((a) => `${a.caster} / ${a.spell}: ${a.invokes} invokes, ${a.seconds} s, ${a.receivers.length} reached, ` +
    `${a.confirmed} confirmed`) ?? 'not recorded';
  const aura = got.auras?.find((a) => lower(a.caster) === lower(who[0] ?? '')) ??
    [...got.auras ?? []].sort((a, b) => b.receivers.length - a.receivers.length)[0];
  if (aura) {
    const id = `${aura.caster} / ${aura.spell}`;
    await showView(page, 'support', { view: 'buffers', aura: id });
    const open = await page.locator(`${VIEW} tr.sp-aura.on[data-aura="${id}"] + tr.sp-detail-row table.sp-aura-ups`).waitFor({ timeout: 30000 })
      .then(() => true, () => false);
    if (!open) problems.push(`${id} didn't open`);
    r.screenshots = { ...r.screenshots, aura: id };
    for (const width of [1280, 1920]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(300);
      await pageShot(page, `${VIEW} table.sp-auras`, path.join(folder, `support-own-auras-${width}.png`));
    }
  }
  await context.close();
  return { r, problems };
}

// An element as it reads from the page's top: a screenshot of an element taller than the window catches the pinned fight
// picker and tabs wherever the window was scrolled to, over its rows.
async function pageShot(page, selector, file) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  const clip = await page.evaluate((sel) => {
    const box = document.querySelector(sel)?.getBoundingClientRect();
    return box?.width && box.height ? { x: box.left + window.scrollX, y: box.top + window.scrollY, width: box.width, height: box.height } : null;
  }, selector);
  if (clip) await page.screenshot({ path: file, clip, fullPage: true });
}

module.exports = { gather, check, sums, countLog, checkViews, checkCase, checkDumpDrop, checkStored, checkDumpUpload, checkOld, checkPrivate };
