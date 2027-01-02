// The Crowd Control tab's end-to-end checks (WebForge/wwwroot/cc.js), run by forge.cjs (the merge page) and raidpages.cjs
// (a shared raid page, from the stored cc-N.json, which raidpages.cjs compares with the engine's answers). With every
// fight picked:
// - the mez breaks listed are the master log's "… has been awakened …" lines on mobs (a raider a mob mezzed isn't one),
//   one for one: each in the fight it belongs to (inside it, else up to 60 seconds before its pull or 30 after its end, as
//   CrowdControl.Place has it), at its second, with the mob and the breaker the line names;
// - the AE breaks (a breaker's breaks within 2 seconds of their first, when there are two or more) and each breaker's
//   breaks, AE breaks and mobs woken are what those lines give;
// - every mez landing listed is a line of the master log (the mob, then what others saw), and every line on a mob whose
//   message is mostly a mez's (Core/MezSpells.txt's message rows; a line's message is the longest of the spell catalog's
//   it ends with, as the parser reads it) near a fight is listed; a mez woken ends at a break of its mob by whoever it
//   names, one mezzed again at another landing on its mob, only one that wore off can have its caster's own log say so
//   (seen, with its caster named), and each caster's totals are their rows';
// - the page: the stats and the alerts say the same, the breakers' table lists them, a breaker picked there, in the list's
//   menu or with 'forge:open' lists only theirs, "Only several at once" only the AE breaks, the landings unfold, and an
//   Events link opens the Events tab at that moment.
// checkPrivate: a raider's own case, local-data/mez.json beside CONFIG (never committed; skipped when it isn't there):
//   { name, files, reference, start, end, expect: { breaks, unnamed, breakers: { name: mobs woken }, ae, landings } }.
//   Its logs merged on the page (on one clock) must list exactly the mez breaks and the mez landings the logs have, one
//   seen by several logs a second apart counted once, and the "expect" totals; checkCc runs on it too.
// Screenshots: cc.png; the private case's cc-1280.png and cc-1920.png.
const fs = require('fs');
const path = require('path');
const { showView } = require('./views.cjs');

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
// CrowdControl.AeSeconds, Before and After; cc.js's LIST_ROWS and ALERT_ROWS.
const AE_SECONDS = 2, BEFORE = 60, AFTER = 30, LIST_ROWS = 50, ALERT_ROWS = 12;
const AWAKENED = /^(.+?) has been awakened(?: by (.+))?\.$/;
const root = path.join(__dirname, '..', '..');
// The landing messages most of whose spells are a mez (Core/MezSpells.txt's message rows), lower case.
const MEZ = new Set(fs.readFileSync(path.join(root, 'Core', 'MezSpells.txt'), 'utf8').split(/\r?\n/)
  .map((line) => line.split('\t')).filter((f) => f.length === 3 && f[0] === 'message').map((f) => f[1].toLowerCase()));
// Every message others see when a spell lands (the spell catalog, WebForge/wwwroot/spells), lower case, read once.
let others = null;
function catalog() {
  if (others) return others;
  others = new Set(MEZ);
  const folder = path.join(root, 'WebForge', 'wwwroot', 'spells');
  for (const name of fs.readdirSync(folder).filter((f) => f.endsWith('.js'))) {
    const text = fs.readFileSync(path.join(folder, name), 'utf8');
    const piece = JSON.parse(text.slice(text.indexOf(',') + 1, text.lastIndexOf(')')));
    for (const spell of Object.values(piece)) if (spell.other) others.add(spell.other.trimEnd().toLowerCase());
  }
  return others;
}
// A spell landing on someone, as SpellTable.Others reads it: the longest message others see that the line ends with, after
// a subject that reads as a name (so "a gnoll's skin freezes." is "'s skin freezes.", not " freezes."); null for none.
const CHAT = new Set(['you', 'your', 'yourself', 'says', 'say', 'tells', 'told', 'shouts', 'auctions', 'whispers', 'emotes', 'ooc',
  'guildsay']);
function subject(s) {
  if (!s.length || s.length > 64 || !/[A-Za-z]/.test(s[0]) || !/[A-Za-z]/.test(s.at(-1))) return false;
  let words = 1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === ' ') {
      if (s[i - 1] === ' ' || ++words > 6) return false;
    } else if (c === '\'' || c === '`' || c === '-') {
      if (!/[A-Za-z]/.test(s[i + 1])) return false;
    } else if (c === ',') {
      if (s[i + 1] !== ' ') return false;
    } else if (!/[A-Za-z]/.test(c)) return false;
  }
  return !s.split(' ').some((w) => CHAT.has(w.replace(/,$/, '').toLowerCase()));
}
function landing(said) {
  const text = said.trimEnd(), messages = catalog();
  if (text.length < 8 || text.length > 256) return null;
  let at = -1;
  for (let i = text.length - 1; i > 0; i--) {
    if ((text[i] === ' ' || text[i] === '\'') && messages.has(text.slice(i).toLowerCase()) && subject(text.slice(0, i))) at = i;
  }
  return at < 0 ? null : { mob: text.slice(0, at), message: text.slice(at) };
}

const pad = (n) => String(n).padStart(2, '0');
const stamp = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
};
const parse = (text) => {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(text ?? '');
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
};
const lower = (s) => (s ?? '').toLowerCase();
const count = (n) => n.toLocaleString('en-US');

// A log's lines between from and to (ms on its clock, as UTC): its mez breaks { time, mob, by ('' when it names no one) },
// its landings { time, mob, message } with a message that's mostly a mez's, and a count of every "time text" (lower case)
// asked for in want.
function read(text, from = -Infinity, to = Infinity, want = null) {
  const breaks = [], landings = [], seen = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\[\w{3} (\w{3}) (\d\d) (\d\d):(\d\d):(\d\d) (\d{4})\] (.*)$/.exec(line);
    if (!m) continue;
    const time = Date.UTC(+m[6], MONTHS[m[1]], +m[2], +m[3], +m[4], +m[5]);
    if (time < from || time > to) continue;
    const said = m[7];
    const b = AWAKENED.exec(said);
    if (b) breaks.push({ time, mob: b[1], by: b[2] ?? '' });
    const hit = landing(said);
    if (hit && MEZ.has(hit.message.toLowerCase())) landings.push({ time, ...hit });
    const key = `${time} ${lower(said)}`;
    if (want?.has(key)) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return { breaks, landings, seen };
}

// The fight a moment belongs to (CrowdControl.Place): the one it's in, else the nearest it comes up to BEFORE seconds ahead
// of or follows by up to AFTER (at a tie, the one it's ahead of); null for none.
function place(fights, time) {
  let best = null, distance = Infinity;
  for (const f of fights) {
    if (time >= f.start && time <= f.end) return f;
    const ahead = time < f.start;
    const d = (ahead ? f.start - time : time - f.end) / 1000;
    if (d > (ahead ? BEFORE : AFTER) || d > distance || (d === distance && !ahead)) continue;
    best = f;
    distance = d;
  }
  return best;
}

// What the tab should list for these lines (each { time, mob, by } or { time, mob, message }, in time order): the ones on
// mobs placed in a fight, the AE breaks and each breaker's totals, as CrowdControl.Fight counts them.
function expected(fights, breakLines, landingLines, ours) {
  const placed = (list) => list.filter((x) => !ours.has(lower(x.mob))).flatMap((x) => {
    const f = place(fights, x.time);
    return f ? [{ ...x, fight: f.number, at: Math.floor((x.time - f.start) / 1000) }] : [];
  });
  const breaks = placed(breakLines), landings = placed(landingLines);
  const groups = [], players = new Map();
  for (const f of fights) {
    const mine = breaks.filter((b) => b.fight === f.number);
    const used = new Set();
    for (let i = 0; i < mine.length; i++) {
      if (used.has(i) || !mine[i].by) continue;
      const members = [i];
      for (let j = i + 1; j < mine.length && mine[j].time - mine[i].time <= AE_SECONDS * 1000; j++) {
        if (!used.has(j) && lower(mine[j].by) === lower(mine[i].by)) members.push(j);
      }
      for (const m of members) used.add(m);
      const p = players.get(lower(mine[i].by)) ?? players.set(lower(mine[i].by), { breaks: 0, ae: 0, woken: 0 }).get(lower(mine[i].by));
      p.breaks++;
      p.woken += members.length;
      if (members.length < 2) continue;
      p.ae++;
      groups.push({ fight: f.number, at: mine[i].at, until: mine[members.at(-1)].at, by: mine[i].by, mobs: members.map((m) => mine[m].mob) });
    }
  }
  return { breaks, landings, groups, players, unnamed: breaks.filter((b) => !b.by).length };
}

// What's in a and not in b, as multisets of keys.
function missing(a, b) {
  const left = new Map();
  for (const k of b) left.set(k, (left.get(k) ?? 0) + 1);
  return a.filter((k) => {
    const n = left.get(k) ?? 0;
    if (n) left.set(k, n - 1);
    return !n;
  });
}

// Pairs a's and b's items with the same key (key(x) without the time) a second apart at most, the same second first;
// returns the ones left over on each side.
function pair(a, b, key) {
  const pool = new Map();
  for (const x of b) {
    const k = key(x);
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(x);
  }
  const onlyA = [];
  for (const x of a) {
    const list = pool.get(key(x)) ?? [];
    let i = list.findIndex((y) => y.time === x.time);
    if (i < 0) i = list.findIndex((y) => Math.abs(y.time - x.time) <= 1000);
    if (i < 0) onlyA.push(x);
    else list.splice(i, 1);
  }
  return { onlyA, onlyB: [...pool.values()].flat().sort((x, y) => x.time - y.time) };
}

// The logs' lines as one, the way the merge writes an event several logs saw once: each log's, less what an earlier log
// saw a second apart at most.
function union(lists, key) {
  let out = [];
  for (const list of lists) out = [...out, ...pair(list, out, key).onlyA];
  return out.sort((a, b) => a.time - b.time);
}

const breakKey = (b) => `${lower(b.mob)} by ${lower(b.by)}`;
const landingKey = (l) => `${lower(l.mob)}${lower(l.message)}`;
const saysBreak = (b) => `${stamp(b.time)} ${b.mob} by ${b.by || 'no one'}`;
const saysLanding = (l) => `${stamp(l.time)} ${l.mob}${l.message}`;

// Every fight's crowd control and the raid's players and pets (the actions' Raid, and the logs' owners), everything picked.
async function gather(page) {
  await page.evaluate(() => window.ForgeViews.segments.set(''));
  return page.evaluate(async () => {
    const segments = window.ForgeViews.segments;
    const seg = segments.data();
    const { call } = segments.breakdown();
    const fights = [];
    const raid = new Set(seg.logs ?? []);
    for (const f of seg.fights) {
      fights.push(await call('cc', { number: f.number }));
      const a = await Promise.resolve(call('actions', { number: f.number })).catch(() => null);
      for (const i of a?.raid ?? []) raid.add(a.names[i]);
    }
    return { fights, raid: [...raid] };
  });
}

// Waits for the tab to draw every fight; what it drew.
async function drawn(page, n) {
  await showView(page, 'cc', { player: '' });
  await page.waitForFunction((x) => {
    const c = window.ForgeViews.cc.current();
    return c && (c.old || (c.fights.length === x && !c.player && !c.aeOnly));
  }, n, { timeout: 60000 }).catch(() => {});
  return page.evaluate(() => window.ForgeViews.cc.current());
}

async function checkCc(page, folder, master, label = '') {
  const problems = [];
  const problem = (p) => problems.push(`${label}${p}`);
  const r = {};
  const data = await gather(page);
  if (!data.fights.length) return { r, problems };
  if (data.fights.some((f) => !f)) return { r, problems: [`${label}no crowd control for some fights`] };
  const fights = data.fights.map((f) => ({ number: f.number, start: parse(f.start), end: parse(f.start) + (f.seconds - 1) * 1000 }));
  const ours = new Set(data.raid.map(lower));
  const shown = await drawn(page, fights.length);
  if (!shown || shown.old || shown.fights.length !== fights.length) {
    return { r, problems: [`${label}the Crowd Control tab didn't draw the ${fights.length} fights`] };
  }
  const text = master.toString('utf8');
  const want = new Set(shown.landings.map((x) => `${parse(x.time)} ${lower(x.mob + x.message)}`));
  const log = read(text, -Infinity, Infinity, want);
  const exp = expected(fights, log.breaks, log.landings, ours);
  r.fights = fights.length;
  r.breaks = shown.breaks.length;
  r.ae = shown.groups.length;
  r.unnamed = shown.unnamed;
  r.landings = shown.landings.length;
  r.breakers = Object.fromEntries(shown.players.slice(0, 6).map((p) => [p.name, `${p.woken} woken, ${p.breaks} breaks, ${p.ae} at once`]));
  r.casters = Object.fromEntries(shown.casters.slice(0, 6).map((c) => [c.name ?? 'not known', `${c.landed} landed, ${c.broken} woken`]));
  r.ends = shown.landings.reduce((o, l) => ({ ...o, [l.end]: (o[l.end] ?? 0) + 1 }), {});
  r.groups = shown.groups.slice(0, 5).map((g) => `${g.time} ${g.by} woke ${g.mobs.length}`);

  // The breaks, one for one.
  const b = (x) => `fight ${x.fight} ${x.time} ${lower(x.mob)} by ${lower(x.by) || 'no one'}`;
  const gotBreaks = shown.breaks.map(b);
  const wantBreaks = exp.breaks.map((x) => b({ ...x, time: stamp(x.time) }));
  for (const k of missing(wantBreaks, gotBreaks).slice(0, 10)) problem(`the master log's mez break ${k} isn't listed`);
  for (const k of missing(gotBreaks, wantBreaks).slice(0, 10)) problem(`a mez break ${k} is listed but isn't the master log's`);
  // The AE breaks and the breakers' totals.
  const g = (x) => `fight ${x.fight} ${x.at}–${x.until} s ${lower(x.by)}: ${x.mobs.map(lower).sort().join(', ')}`;
  const gotGroups = shown.groups.map(g), wantGroups = exp.groups.map(g);
  for (const k of missing(wantGroups, gotGroups).slice(0, 5)) problem(`the AE break ${k} isn't listed`);
  for (const k of missing(gotGroups, wantGroups).slice(0, 5)) problem(`an AE break ${k} is listed but the master log has no such`);
  const p = (name, x) => `${lower(name)}: ${x.breaks} breaks, ${x.ae} at once, ${x.woken} woken`;
  const gotPlayers = shown.players.map((x) => p(x.name, x)).sort();
  const wantPlayers = [...exp.players].map(([name, x]) => p(name, x)).sort();
  if (gotPlayers.join('; ') !== wantPlayers.join('; ')) problem(`the breakers are ${gotPlayers.join('; ')}, not ${wantPlayers.join('; ')}`);
  if (shown.unnamed !== exp.unnamed) problem(`${shown.unnamed} breaks name no one, the master log has ${exp.unnamed}`);

  // The landings: each a line of the log, and every line of a mez's message a landing.
  const l = (x) => `fight ${x.fight} ${x.time} ${lower(x.mob)}${lower(x.message)}`;
  const gotLandings = shown.landings.map(l);
  for (const k of missing(exp.landings.map((x) => l({ ...x, time: stamp(x.time) })), gotLandings).slice(0, 10)) {
    problem(`the master log's mez landing ${k} isn't listed`);
  }
  const lines = [...log.seen].flatMap(([k, n]) => Array(n).fill(k));
  for (const k of missing(shown.landings.map((x) => `${parse(x.time)} ${lower(x.mob + x.message)}`), lines).slice(0, 10)) {
    problem(`a mez landing ${stamp(Number(k.split(' ')[0]))} ${k.slice(k.indexOf(' ') + 1)} is listed but isn't a line of the master log`);
  }
  // How they ended: woken by a break of that mob, mezzed again by another landing on it, else a duration or none.
  const breakAt = new Set(log.breaks.filter((x) => !ours.has(lower(x.mob))).map((x) => `${x.time} ${lower(x.mob)} by ${lower(x.by)}`));
  const landAt = new Set([...log.landings.map((x) => `${x.time} ${lower(x.mob)}`), ...shown.landings.map((x) => `${parse(x.time)} ${lower(x.mob)}`)]);
  for (const x of shown.landings) {
    const then = parse(x.time) + x.held * 1000;
    if (x.end === 'broken' && !breakAt.has(`${then} ${lower(x.mob)} by ${lower(x.by)}`)) {
      problem(`the mez on ${x.mob} at ${x.time} was woken ${x.held} s later by ${x.by || 'no one'}, a break the master log doesn't have`);
    } else if (x.end === 'remezzed' && !landAt.has(`${then} ${lower(x.mob)}`)) {
      problem(`the mez on ${x.mob} at ${x.time} was mezzed again ${x.held} s later, with no landing then`);
    } else if (x.end === 'wore off' && !(x.held > 0)) problem(`the mez on ${x.mob} at ${x.time} wore off after ${x.held} s`);
    else if (x.end === 'open' && x.held !== -1) problem(`the mez on ${x.mob} at ${x.time} has no end but held ${x.held} s`);
    else if (!['broken', 'remezzed', 'wore off', 'open'].includes(x.end)) problem(`the mez on ${x.mob} at ${x.time} ended "${x.end}"`);
    // Only a mez whose caster's own log said it wore off is seen, and its caster is known from that line.
    if (x.seen && (x.end !== 'wore off' || !x.caster)) problem(`the mez on ${x.mob} at ${x.time} ended "${x.end}" by ${x.caster || 'no one'}, seen`);
  }
  const tally = new Map();
  for (const x of shown.landings) {
    const c = tally.get(x.caster ?? '') ??
      tally.set(x.caster ?? '', { landed: 0, broken: 0, remezzed: 0, woreOff: 0, open: 0, held: 0, seen: 0 }).get(x.caster ?? '');
    c.landed++;
    if (x.end === 'broken') {
      c.broken++;
      c.held += x.held;
    } else if (x.end === 'remezzed') c.remezzed++;
    else if (x.end === 'wore off') c.woreOff++;
    else c.open++;
    if (x.seen) c.seen++;
  }
  const c = (name, x) => `${name || 'not known'} ${x.landed}/${x.broken}/${x.remezzed}/${x.woreOff}/${x.open}/${x.held}/${x.seen}`;
  const gotCasters = shown.casters.map((x) => c(x.name, x)).sort(), wantCasters = [...tally].map(([name, x]) => c(name, x)).sort();
  if (gotCasters.join('; ') !== wantCasters.join('; ')) problem(`the casters are ${gotCasters.join('; ')}, their landings ${wantCasters.join('; ')}`);

  problems.push(...await checkPage(page, shown, new Map(fights.map((f) => [f.number, f.start])), label, r));
  await page.locator('#cc-view').screenshot({ path: path.join(folder, 'cc.png') });
  return { r, problems };
}

// The drawn tab against what it holds, then its filters and an Events link; starts: each fight's start (ms).
async function checkPage(page, shown, starts, label, r) {
  const problems = [];
  const problem = (p) => problems.push(`${label}${p}`);
  const view = page.locator('#cc-view');
  const rows = shown.breaks.filter((x) => !x.ae).length + shown.groups.length;
  if (!shown.breaks.length && !shown.landings.length) {
    if (!await view.locator('p.cc-empty').count()) problem('with no mez breaks or landings, the tab doesn\'t say so');
    return problems;
  }
  const stats = Object.fromEntries(await view.locator('.cc-stat').evaluateAll((list) =>
    list.map((s) => [s.classList[1], s.querySelector('.v').textContent])));
  const want = { breaks: count(shown.breaks.length), ae: count(shown.groups.length), landed: count(shown.landings.length) };
  for (const [k, v] of Object.entries(want)) if (stats[k] !== v) problem(`the ${k} stat says ${stats[k]}, not ${v}`);
  const alerts = await view.locator('li.cc-alert').evaluateAll((list) => list.map((a) => `${a.dataset.by} ${a.dataset.mobs}`));
  const wantAlerts = shown.groups.slice(0, ALERT_ROWS).map((x) => `${x.by} ${x.mobs.length}`);
  if (alerts.join() !== wantAlerts.join()) problem(`the alerts are ${alerts.join(', ') || 'none'}, not ${wantAlerts.join(', ') || 'none'}`);
  if (!shown.groups.length && !await view.locator('.cc-calm').count()) problem('with no AE break, the tab doesn\'t say nobody woke several at once');
  const players = await view.locator('tr.cc-player').evaluateAll((list) => list.map((x) => `${x.dataset.player} ${x.dataset.woken}/${x.dataset.breaks}/${x.dataset.ae}`));
  const wantPlayers = shown.players.map((x) => `${x.name} ${x.woken}/${x.breaks}/${x.ae}`);
  if (players.join() !== wantPlayers.join()) problem(`the breakers' table lists ${players.join(', ')}, not ${wantPlayers.join(', ')}`);
  if (!!shown.unnamed !== !!await view.locator('tr.cc-unnamed').count()) problem(`${shown.unnamed} breaks name no one, the table disagrees`);
  const casters = await view.locator('table.cc-casters tbody tr').count();
  if (casters !== shown.casters.length) problem(`the casters' table has ${casters} rows, not ${shown.casters.length}`);
  const listed = await view.locator('tr.cc-break').count();
  if (listed !== Math.min(LIST_ROWS, rows)) problem(`the list shows ${listed} rows of ${rows} breaks`);
  r.rows = rows;

  // A breaker picked in the table, the menu or with 'forge:open' lists only theirs; "Only several at once" the AE ones.
  const settled = (player, ae) => page.waitForFunction(([x, y]) => {
    const c = window.ForgeViews.cc.current();
    return c?.player === x && c.aeOnly === y;
  }, [player, ae], { timeout: 10000 }).then(() => true, () => false);
  const only = async (how, name, want, ae) => {
    const c = await page.evaluate(() => window.ForgeViews.cc.current());
    const by = await view.locator('tr.cc-break').evaluateAll((list) => list.map((x) => ({ by: x.dataset.by, ae: x.classList.contains('ae') })));
    if (c.listed !== want) problem(`${how} lists ${c.listed} breaks, not ${want}`);
    if (by.length !== Math.min(LIST_ROWS, want) || by.some((x) => (name && x.by !== name) || (ae && !x.ae))) {
      problem(`${how} shows ${by.length} rows, ${by.filter((x) => (name && x.by !== name) || (ae && !x.ae)).length} of them someone else's`);
    }
  };
  const top = shown.players[0];
  r.filters = {};
  if (top) {
    const theirs = top.breaks;
    await view.locator(`tr.cc-player[data-player="${top.name}"]`).click();
    if (!await settled(top.name, false)) problem(`clicking ${top.name} in the table didn't pick them`);
    else await only(`${top.name} picked in the table`, top.name, theirs, false);
    await view.locator(`tr.cc-player[data-player="${top.name}"]`).click();
    if (!await settled('', false)) problem(`clicking ${top.name} again didn't list everyone's`);
    await view.locator('select.cc-who').selectOption(top.name);
    if (!await settled(top.name, false)) problem(`picking ${top.name} in the menu didn't take`);
    else await only(`${top.name} picked in the menu`, top.name, theirs, false);
    await view.locator('select.cc-who').selectOption('');
    await settled('', false);
    await showView(page, 'cc', { player: top.name });
    if (!await settled(top.name, false)) problem(`'forge:open' with ${top.name} didn't pick them`);
    await showView(page, 'cc', { player: '' });
    await settled('', false);
    r.filters.player = `${top.name}: ${theirs}`;
  }
  if (shown.breaks.length) {
    await view.locator('input.cc-ae-only').check();
    if (!await settled('', true)) problem('"Only several at once" didn\'t take');
    else await only('"Only several at once"', '', shown.groups.length, true);
    await view.locator('input.cc-ae-only').uncheck();
    await settled('', false);
    r.filters.ae = shown.groups.length;
  }
  if (shown.landings.length) {
    await view.locator('details.cc-landings > summary').click();
    const landings = await view.locator('tr.cc-landing').count();
    if (landings !== Math.min(LIST_ROWS, shown.landings.length)) problem(`the landings unfold ${landings} rows of ${shown.landings.length}`);
    await view.locator('details.cc-landings > summary').click();
  }

  // An Events link: the first AE break's, else the first break's or landing's, opens the Events tab at that moment, marking
  // its own line there (a busy second holds hundreds of lines, so the first of them is often another's): a break's, the
  // first "… has been awakened by <breaker>." of that second; a landing's, the first line of that second on its mob with a
  // spell's landing message, else (a landing only its caster saw) the second's first line.
  const link = view.locator('li.cc-alert, tr.cc-break, tr.cc-landing').first();
  const go = { fight: Number(await link.getAttribute('data-fight')), at: Number(await link.getAttribute('data-at')),
    landing: await link.evaluate((x) => x.classList.contains('cc-landing')), by: (await link.getAttribute('data-by')) ?? '',
    mob: await link.evaluate((x) => x.querySelector('td.mob')?.textContent ?? '') };
  const moment = stamp(starts.get(go.fight) + go.at * 1000);
  if (await link.evaluate((x) => x.closest('details') && !x.closest('details').open)) await view.locator('details.cc-landings > summary').click();
  await link.locator('.cc-go').click();
  r.events = await page.waitForFunction(([n, t]) => {
    const focus = window.ForgeViews.events?.current?.()?.focus;
    return window.ForgeViews.tabs.current() === 'events' && focus?.fight === n && focus.at === t && focus.row >= 0;
  }, [go.fight, parse(moment)], { timeout: 60000 }).then(() => `fight ${go.fight} at ${moment}`, () => null);
  if (!r.events) problem(`the Events link of fight ${go.fight} at ${moment} didn't open the Events tab there`);
  else {
    const got = await page.evaluate(async ([n, t]) => {
      const focus = window.ForgeViews.events.current().focus;
      const lines = await window.ForgeViews.events.lines(n);
      const same = [];
      lines.forEach((line, i) => { if (line.startsWith(`${t} `)) same.push({ i, text: line.slice(t.length + 1) }); });
      const drawn = document.querySelector('#events-view .ev-row.focus');
      return { row: focus.row, same, drawn: drawn ? Number(drawn.dataset.row) : null };
    }, [go.fight, moment]);
    const lower = (s) => (s ?? '').toLowerCase();
    let want;
    if (go.landing) {
      const mob = lower(go.mob);
      want = got.same.findIndex((x) => lower(x.text).startsWith(mob) && catalog().has(lower(x.text).slice(mob.length).trimEnd()));
      if (want < 0) want = 0;
    } else {
      want = got.same.findIndex((x) => {
        const m = AWAKENED.exec(x.text);
        return m && lower(m[2]) === lower(go.by);
      });
    }
    const at = got.same.findIndex((x) => x.i === got.row);
    r.eventsLink = { landing: go.landing, marked: at, of: got.same.length, line: got.same[at]?.text ?? null };
    if (want < 0) problem(`the Events link of fight ${go.fight} at ${moment}: no line of that second is its break by "${go.by}"`);
    else if (at !== want) {
      problem(`the Events link of fight ${go.fight} at ${moment} marks line ${at + 1} of that second's ${got.same.length}, ` +
        `"${got.same[at]?.text}", not line ${want + 1}, "${got.same[want].text}"`);
    }
    if (got.drawn !== got.row) problem(`the Events link of fight ${go.fight} at ${moment} marks row ${got.row}, but row ${got.drawn} is drawn marked`);
  }
  await showView(page, 'cc');
  return problems;
}

// A raider's own case (see the top of this file); { r: { skipped } } when there's none.
async function checkPrivate(browser, base, configPath, folder) {
  const file = path.join(path.dirname(configPath), 'local-data', 'mez.json');
  if (!fs.existsSync(file)) return { r: { skipped: `no ${file}` }, problems: [] };
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.mkdirSync(folder, { recursive: true });
  const problems = [];
  const r = { name: c.name };
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`page error ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) problems.push(m.text()); });
  const idle = () => page.waitForFunction(() => !document.body.classList.contains('busy'), null, { timeout: 600000 });
  await page.goto(base);
  await page.waitForSelector('#engine', { state: 'hidden', timeout: 120000 });
  await page.setInputFiles('#pick-files', c.files);
  await idle();
  await page.selectOption('#reference', c.reference);
  await idle();
  // Set directly: the merge page's From field (#start) is hidden by style.css's rule for raids.html's start card (#start).
  const set = (id, value) => page.$eval(id, (x, v) => { x.value = v; }, value);
  if (c.start) await set('#start', c.start);
  if (c.end) await set('#end', c.end);
  const start = await page.inputValue('#start'), end = await page.inputValue('#end');
  r.window = `${start} – ${end}`;
  await page.click('#build');
  await page.waitForSelector('#report', { state: 'visible', timeout: 600000 });
  await idle();
  await showView(page, 'logs');
  r.clocks = await page.locator('#clocks tbody tr').evaluateAll((list) => list.map((x) => [x.cells[0].innerText.trim(), x.cells[1].innerText.trim()]));
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  const saved = path.join(folder, download.suggestedFilename());
  await download.saveAs(saved);
  await idle();

  const all = await checkCc(page, folder, fs.readFileSync(saved));
  r.cc = all.r;
  problems.push(...all.problems);

  // Against the logs themselves, on one clock: every break and mez landing they have, each once.
  if (r.clocks.some(([, offset]) => offset !== '0 s')) problems.push(`the logs didn't line up on one clock: ${r.clocks.map((x) => x.join(' ')).join(', ')}`);
  else {
    const data = await gather(page);
    const ours = new Set(data.raid.map(lower));
    const shown = await drawn(page, data.fights.length);
    const from = parse(start), to = parse(end);
    const logs = c.files.map((f) => read(fs.readFileSync(f, 'utf8'), from, to));
    const mobs = (list) => list.filter((x) => !ours.has(lower(x.mob)));
    const breaks = union(logs.map((x) => mobs(x.breaks)), breakKey);
    const landings = union(logs.map((x) => mobs(x.landings)), landingKey);
    r.logs = Object.fromEntries(c.files.map((f, i) => [path.basename(f), `${mobs(logs[i].breaks).length} breaks, ${mobs(logs[i].landings).length} landings`]));
    r.union = { breaks: breaks.length, landings: landings.length };
    const got = shown.breaks.map((x) => ({ time: parse(x.time), mob: x.mob, by: x.by ?? '' }));
    const b = pair(breaks, got, breakKey);
    for (const x of b.onlyA.slice(0, 10)) problems.push(`the logs' mez break ${saysBreak(x)} isn't listed`);
    for (const x of b.onlyB.slice(0, 10)) problems.push(`a mez break ${saysBreak(x)} is listed but no log has it`);
    const mez = shown.landings.filter((x) => MEZ.has(lower(x.message))).map((x) => ({ time: parse(x.time), mob: x.mob, message: x.message }));
    const l = pair(landings, mez, landingKey);
    for (const x of l.onlyA.slice(0, 10)) problems.push(`the logs' mez landing ${saysLanding(x)} isn't listed`);
    for (const x of l.onlyB.slice(0, 10)) problems.push(`a mez landing ${saysLanding(x)} is listed but no log has it`);
    // The case's totals.
    const e = c.expect ?? {};
    const woken = Object.fromEntries(shown.players.map((x) => [x.name, x.woken]));
    const totals = { breaks: shown.breaks.length, unnamed: shown.unnamed, ae: shown.groups.length, landings: shown.landings.length };
    for (const [k, v] of Object.entries(totals)) if (k in e && e[k] !== v) problems.push(`the tab shows ${v} ${k}, the case expects ${e[k]}`);
    for (const [name, v] of Object.entries(e.breakers ?? {})) if (woken[name] !== v) problems.push(`${name} woke ${woken[name] ?? 0} mobs, the case expects ${v}`);
    if (e.breakers && Object.keys(woken).sort().join() !== Object.keys(e.breakers).sort().join()) {
      problems.push(`the breakers are ${Object.keys(woken).join(', ')}, the case expects ${Object.keys(e.breakers).join(', ')}`);
    }
  }

  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    await showView(page, 'cc');
    await page.waitForTimeout(300);
    await page.locator('#cc-view').screenshot({ path: path.join(folder, `cc-${width}.png`) });
  }
  await context.close();
  return { r, problems };
}

module.exports = { checkCc, checkPrivate };
