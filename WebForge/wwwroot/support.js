// EQ Log Forge page: the Support tab. What raiders' group buffs and songs added to the others' damage, and how each group
// did. Two views of the fights picked in the segment picker (segments.js; a mob picked alone shows its whole fight):
// - Buffers: each raider who gave group buffs or songs, each buff with its casts, the players it reached, the exact damage
//   of the procs it added to the others' hits ("Orlen hit a gnoll for 1100 points of magic damage by Tiger Maw III."), and
//   an estimate of what its crit and damage effects added, with a 95% range ("no clear uplift" when that range reaches zero),
//   each as a share of the damage of those it reached. Buffers are ordered by their exact procs, never by estimates, which
//   are associations, not proof. A buff opens to its receivers (the estimate's parts, their crits with and without it) and
//   its casts, each cast from the pull on with a button to its own line in the Events tab (events.js 'forge:open' with a
//   mark). Whom it reached is seen (its landings, its procs) or likely (same group: a song's or a buff's whose landings the
//   logs don't show). Blocked: its applications that didn't take hold ("… did not take hold on X. (Blocked by Y.)" in the
//   caster's own log), with what blocked them, apart from its reach; "not recorded" when the caster's log doesn't keep
//   those lines (not merged in, or a raid merged before they were read), never 0. Under a buffer whose log keeps them, a
//   line for their other buffs that didn't take hold (single-target buffs and any not listed here: "Other buffs blocked:
//   Exigent Focusing Rk. III ×25 (by Armor of the Earnest Rk. II)"), the top three, every one with whom on hover; Blocked
//   counts only the group buffs listed. Covered: what else a receiver held covered its effect (the same best-only effect, at
//   least as high) for part of the time, which the estimate leaves out on both sides; covered in every effect the whole
//   time, it has no estimate but "covered by" (or "likely covered by") what covered it.
// - Below it, auras as coverage only: who had each aura up, how long, how it came down and whom it likely reached (the
//   caster's group while neither was dead or elsewhere), with the receivers' own proc lines of it as confirmation, and what
//   else each receiver held that covered its effects. Never an estimate: receivers log nothing of most auras. Support
//   built before auras were read says they weren't recorded.
// - Groups: each group's members and classes, damage, DPS, healing and deaths, and the support its members gave and got.
//   Groups come from raid dumps (exact), the uploader's own group messages (exact) or the group buffs and heals that landed
//   on several players at once (an estimate), and each group says which.
// Every fight's support comes from the engine once (Core/RaidSupport.cs through Bridge.Support.cs, or a shared raid's
// support-N.json), and the raid's groups over the night from RaidSupport.Overview (support.json). On the merge page the raid
// dumps added (dumps.js, window.ForgeDumps) go with each call. Spell names say what they do on hover (actions.js).
//
//   ForgeViews.support.show(call) / clear(); current() is what's drawn, for the end-to-end checks (Tools/web-e2e/support.cjs).
//   'forge:open' { tab: 'support', view: 'buffers' | 'groups', buffer, spell, group, aura } opens the tab on that view, a buffer's
//   buff (spell, as shown; buffer '(not known)' for procs no one can be named for), a group (its id) or an aura ('caster / aura').
//   'forge:dumps' (dumps.js) says the raid dumps changed.
(function () {
  'use strict';

  const TITLE = 'Support';
  const UNKNOWN = '(not known)';
  // RaidSupport.MinSwings and AroundSeconds; how a cast's reach is known (RaidSupport.ByLandings, ByGroup, ByMass).
  const MIN_SWINGS = 30;
  const AROUND = 'the two minutes around it in the same fight';
  const REACH = ['seen (its landings)', 'likely (same group)', 'everyone nearby'];
  const REACH_TITLE = [
    'The logs show it landing on each of them.',
    "The logs show none of its landings (most songs), so it reached the caster's group as the Groups view has it.",
    'Cast after Tranquil Blessings or Mass Group Buff, or it landed on more than a group: it reached everyone nearby.'
  ];
  // How an aura came down (RaidSupport.AuraEndNotSeen, AuraDied, AuraFaded, AuraInvokedAgain, AuraZoned, AuraRaidMoved).
  const AURA_END = ['not seen', 'caster died', 'faded', 'invoked again', 'caster zoned', 'raid moved'];
  const AURA_END_TITLE = [
    'The logs don\'t show it come down, so it counts as up to the end of each fight after it went up. Most auras last ' +
      'through zoning.',
    'Its caster died.',
    'It faded in its caster\'s own log.',
    'Its caster invoked it again.',
    'A short-term aura drops when its caster zones, and its caster\'s own log shows them zoning.',
    'A short-term aura drops when its caster zones. The logs have none of its caster\'s zoning, and the raid moved to another ' +
      'zone: either they went too and it dropped, or they stayed and it was out of the raid\'s reach.'
  ];
  const SHORT_TITLE = 'Short-term: it drops when its caster zones, and it also runs out after a while the logs don\'t show, so ' +
    'its time up may be too long.';
  // A buff whose only damage effect is a proc (Talisman of the Tiger's Tiger Maw, a song's).
  const PROCS_ONLY = 'procs only';
  const PROCS_ONLY_TITLE = 'Its only damage effect is its proc, counted exactly under Procs (exact): nothing else to estimate.';
  // RaidGroups' sources, surest first.
  const SOURCES = ['raid dump', 'group messages', 'inferred from group buffs'];
  const SOURCE_LABEL = { 'raid dump': 'raid dump', 'group messages': 'group messages', 'inferred from group buffs': 'inferred (estimate)' };
  const SOURCE_TITLE = {
    'raid dump': 'Exact: from a raid dump (/outputfile raid) made during the raid.',
    'group messages': 'Exact: from the group\'s own messages in a log ("X has joined the group.").',
    'inferred from group buffs': 'An estimate: from group buffs and group heals that landed on several players at once. A missing ' +
      'landing never moves anyone (out of range, dead or zoned players get none); only a raid dump, a group message or ' +
      'landings with another group do.'
  };
  // What a buff's effect covered by another is (SupportCover.Component).
  const COMPONENT = { critChance: 'crit chance', critDamage: 'crit damage', meleeDamage: 'melee damage', spellDamage: 'spell damage',
    haste: 'haste', doubleAttack: 'double attack' };
  const NOT_RECORDED = 'Whether its applications took hold isn\'t recorded: its caster\'s own log, which says when one didn\'t, ' +
    'isn\'t merged in, only an older clip of theirs (which leaves those lines out) covers part of these fights, or the raid was ' +
    'merged before those lines were read.';
  const BUFFER_ROWS = 40, CAST_ROWS = 12, LIST_ROWS = 8, CHANGE_ROWS = 16;
  const OLD = `This raid was merged before the ${TITLE} tab existed. It will appear after the next merge, for example when ` +
    'someone adds a log.';

  // ---------- Formatting (times are 'yyyy-MM-dd HH:mm:ss' on the reference clock) ----------

  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => Math.round(n).toLocaleString('en-US').replace('-', '−');
  const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
  const parse = (text) => {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(text ?? '');
    return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
  };
  const clock = (ms) => {
    const d = new Date(ms);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  };
  const stamp = (ms) => `${new Date(ms).toISOString().slice(0, 10)} ${clock(ms)}`;
  const into = (s) => `${s < 0 ? '−' : ''}${Math.floor(Math.abs(s) / 60)}:${pad(Math.abs(s) % 60)}`;
  // A stretch of seconds as "1:05:09" or "5:09".
  const lasted = (s) => s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : into(s);
  const percent = (part, whole) => {
    if (!whole || !Number.isFinite(part / whole)) return '';
    const p = (100 * part) / whole, a = Math.abs(p), sign = p < 0 ? '−' : '';
    if (a === 0) return '0%';
    return a < 0.05 ? `${sign}<0.1%` : `${sign}${a.toFixed(a < 10 ? 1 : 0)}%`;
  };
  const byName = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' });
  const entry = (map, key, make) => map.get(key) ?? map.set(key, make()).get(key);
  const lower = (s) => (s ?? '').toLowerCase();
  const range = (variance) => 1.96 * Math.sqrt(variance);
  // An estimate is a clear uplift only when its whole 95% range is above zero (gain − 1.96 × SE > 0); otherwise the page
  // says "no clear uplift" and keeps the numbers for the hover text: never a 0 or a negative gain as a number.
  const clearGain = (gain, spread) => gain - spread > 0;
  const UNCLEAR = 'no clear uplift';
  const estimateText = (gain, spread) => clearGain(gain, spread) ? `≈${count(gain)} ± ${count(spread)}` : UNCLEAR;
  const rawEstimate = (gain, spread) => `Estimate ${count(gain)} ± ${count(spread)} (95% range ${count(gain - spread)} to ` +
    `${count(gain + spread)})`;
  // What covered a buff the whole time ("likely covered by Eagle Eye"; at most three named, "… and 4 more", every one on
  // hover); one effect of it covered part of the time, "crit chance covered by Eagle Eye (49%)" of the time it was held
  // where anything covered it (or an aura reached them).
  const coveredText = (by, likely) => {
    const all = [...by].sort(byName);
    return `${likely ? 'likely ' : ''}covered by ${all.length > 4 ? `${all.slice(0, 3).join(', ')} and ${all.length - 3} more` : all.join(', ')}`;
  };
  const coverText = (c, whole) => `${COMPONENT[c.component] ?? c.component} ${c.confidence === 'likely' ? 'likely ' : ''}covered by ` +
    `${c.by} (${percent(c.seconds, whole) || '0%'})`;
  const COVERS_SHOWN = 8;
  const coverTitle = (c) => `${c.confidence === 'likely' ? 'Likely: ' : ''}${c.source || 'spell data'}` +
    (c.receivers?.size ? `, on ${c.receivers.size === 1 ? [...c.receivers][0] : `${c.receivers.size} players`}` : '');
  // Covers summed by what covered which effect how surely.
  const addCover = (map, c, names, receiver) => {
    const by = names[c.by];
    const x = entry(map, `${by}\n${c.component}\n${c.confidence}`, () => ({ by, component: c.component, confidence: c.confidence,
      seconds: 0, source: names[c.source] ?? '', receivers: new Set() }));
    x.seconds += c.seconds;
    if (receiver) x.receivers.add(receiver);
  };
  const coverList = (map) => [...map.values()].sort((a, b) => b.seconds - a.seconds || byName(a.by, b.by) ||
    byName(a.component, b.component) || byName(a.confidence, b.confidence));
  // What blocked a buff, most first: "Arcane Distillect Effect 2, not named 1".
  const blockedList = (by) => [...by].sort((a, b) => b[1] - a[1] || byName(a[0], b[0]));
  const blockedText = (by) => blockedList(by).map(([k, n]) => `${k || 'not named'} ${count(n)}`).join(', ');
  // A buffer's other buffs that didn't take hold, as the line under their row says them: "Exigent Focusing Rk. III ×25 (by
  // Armor of the Earnest Rk. II)", "… ×3 (by A ×2, not named ×1)", or no "by" when the game named nothing; the top three,
  // "and 2 more"; on hover every one, with whom it was on.
  const OTHERS_SHOWN = 3;
  const times = (list) => list.map(([k, n]) => `${k || 'not named'} ×${count(n)}`).join(', ');
  const otherOne = (o) => `${o.spell} ×${count(o.count)}` + (!o.by.some(([k]) => k) ? '' :
    o.by.length === 1 ? ` (by ${o.by[0][0]})` : ` (by ${times(o.by)})`);
  const othersText = (list) => `Other buffs blocked: ${list.slice(0, OTHERS_SHOWN).map(otherOne).join('; ')}` +
    (list.length > OTHERS_SHOWN ? `; and ${list.length - OTHERS_SHOWN} more` : '');
  const othersTitle = (name, list, partial) => `${name}'s buffs other than the group buffs listed here that didn't take hold, ` +
    `from their own log:\n${list.map((o) => `${o.spell} ×${count(o.count)}: ` +
      `${o.by.some(([k]) => k) ? `blocked by ${times(o.by)}` : 'the game named nothing that blocked it'}; on ` +
      `${o.on.map(([k, n]) => `${k || 'no one named'} ×${count(n)}`).join(', ')}`).join('\n')}` +
    (partial ? '\nNot every one of these fights has their log with those lines, so it may be more.' : '');
  // A group's label when no raid dump numbered it: A, B, … Z, AA…
  const letters = (id) => {
    let s = '';
    for (let n = id; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  };

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }
  const th = (text, cls, title) => el('th', { scope: 'col', class: cls ?? null, title: title ?? null }, text);
  const td = (text, cls, title) => el('td', { class: cls ?? null, title: title ?? null }, text);
  // A spell name that says what it does on hover (actions.js gives every [data-spell] in an .ac-card its description).
  const spell = (shown, cast) => el('span', { class: 'sp-spell', 'data-spell': cast || shown }, shown);
  const share = (part, whole, estimate) => {
    const text = percent(part, whole);
    return text ? el('span', { class: 'sp-share', title: 'Of the damage of those it reached, in the fights it reached them' },
      ` · ${estimate ? '≈' : ''}${text}`) : null;
  };

  // ---------- State ----------

  let call = null;
  let root = null;
  let watch = null;
  let visible = false;
  let dirty = true;
  let drawing = 0;
  let loaded = new Map();   // fight number -> Promise of its SupportFight, or null for a raid built before the tab
  let raid = null;          // Promise of the raid's SupportRaid (null for a raid built before the tab)
  let shown = null;         // the pick's support, as drawn
  let last = null;          // what's drawn, for the end-to-end checks
  const waited = new WeakSet();   // the class guesses (classes.js) a redraw waits for
  const fresh = () => ({ view: 'buffers', buffer: '', spell: '', group: 0, aura: '', open: new Set(), all: false, casts: false });
  let view = fresh();

  const dumps = () => window.ForgeDumps?.list?.() ?? [];

  function load(number) {
    if (!loaded.has(number)) {
      loaded.set(number, Promise.resolve(call('support', { number, dumps: dumps() })).catch((error) => {
        loaded.delete(number);
        throw error;
      }));
    }
    return loaded.get(number);
  }

  function overview() {
    if (!raid) {
      raid = Promise.resolve(call('supportRaid', { dumps: dumps() })).catch((error) => {
        raid = null;
        throw error;
      });
    }
    return raid;
  }

  const header = () => el('div', { class: 'sp-head' },
    el('p', { class: 'hint' }, 'What group buffs and songs added to the others\' damage, and how each group did. ',
      el('b', {}, 'Exact'), ': the damage of the procs a buff adds to the others\' hits (Tiger Maw, song procs), which the ' +
      'logs name. ', el('b', {}, 'Estimated'), ': what crit and damage buffs added, from each receiver\'s same attacks with ' +
      'and without the buff, with a 95% range.'));
  const say = (text, kind = 'ac-loading') => root.replaceChildren(header(), el('p', { class: kind }, text));

  function show(engineCall) {
    clear();
    call = engineCall;
    root = document.getElementById('support-view');
    if (!root) return;
    root.hidden = false;
    watch = new IntersectionObserver((entries) => {
      visible = entries.some((e) => e.isIntersecting);
      if (visible && dirty) draw();
    });
    watch.observe(root);
    say('Loading when shown…');
  }

  function clear() {
    watch?.disconnect();
    watch = null;
    call = shown = last = raid = null;
    visible = false;
    dirty = true;
    loaded = new Map();
    drawing++;
    view = fresh();
    root = document.getElementById('support-view');
    if (root) {
      root.hidden = true;
      root.replaceChildren();
    }
  }

  function again() {
    dirty = true;
    if (visible) draw();
  }

  // Every pick, the first (whole raid) one included; and a picker with nothing to pick (a raid page built before it).
  document.addEventListener('forge:segments-pick', () => {
    Object.assign(view, { all: false, casts: false });
    again();
  });
  document.addEventListener('forge:segments-ready', (event) => { if (!event.detail?.ok) again(); });
  // The raid dumps changed (dumps.js): every fight's support again, with them.
  document.addEventListener('forge:dumps', () => {
    if (!call) return;
    loaded = new Map();
    raid = null;
    again();
  });
  // A raid dump's classes, in or out.
  document.addEventListener('forge:classes', () => { if (shown && !dirty && view.view === 'groups') render(shown); });
  // A tab click (no params) keeps what's open; the address's params, or a link's, say all of it.
  document.addEventListener('forge:open', (event) => {
    const d = event.detail ?? {};
    if (d.tab !== 'support' || !call || !root) return;
    visible = true;
    if (['view', 'buffer', 'spell', 'group', 'aura'].some((k) => k in d)) {
      const buffer = typeof d.buffer === 'string' ? d.buffer : '';
      Object.assign(view, { view: d.view === 'groups' ? 'groups' : 'buffers', buffer,
        spell: buffer && typeof d.spell === 'string' ? d.spell : '', group: Number(d.group) || 0,
        aura: 'aura' in d ? (typeof d.aura === 'string' ? d.aura : '') : view.aura, casts: false });
      if (buffer) view.open.add(buffer);
    }
    if (shown && !dirty) render(shown);
    else draw();
  });
  const go = (params) => document.dispatchEvent(new CustomEvent('forge:open', { detail: { tab: 'support', ...params } }));

  async function draw() {
    if (!root || !call) return;
    if (!visible) {
      dirty = true;
      return;
    }
    dirty = false;
    const mine = ++drawing;
    const segments = window.ForgeViews?.segments;
    const pick = segments?.breakdown?.();
    if (!pick && segments?.ready && !segments.ready()) {
      dirty = true;
      say('Waiting for the fight picker…');
      return;
    }
    if (!pick || !pick.fights.length) {
      const stored = await Promise.resolve(call('support', { number: 1, dumps: dumps() })).then((d) => d !== null, () => true);
      if (mine !== drawing) return;
      shown = null;
      last = { old: !stored, fights: [] };
      say(stored ? 'Pick one or more fights in the fight picker above to see them here.' : OLD, 'notice');
      return;
    }
    if (!shown) say('Working out who buffed whom…');
    let fights, groups;
    try {
      [fights, groups] = await Promise.all([
        Promise.all(pick.fights.map(async (f) => ({ number: f.number, mobs: f.mobs, data: await load(f.number) }))),
        overview().catch((error) => {
          console.error(error);
          return null;
        })
      ]);
    } catch (error) {
      if (mine !== drawing) return;
      say(`${TITLE} couldn't be loaded: ${error.message || error}`, 'notice error');
      return;
    }
    if (mine !== drawing) return;
    if (fights.some((f) => !f.data)) {
      shown = null;
      last = { old: true, fights: fights.map((f) => f.number) };
      say(OLD, 'notice');
      return;
    }
    try {
      render(gather(pick, fights, groups));
    } catch (error) {
      console.error(error);
      say(`${TITLE} couldn't be drawn: ${error.message || error}`, 'notice error');
    }
  }

  // ---------- The pick's support ----------

  // Every buffer's buffs and every group over the picked fights, whole fights each.
  function gather(pick, list, overviewData) {
    const fights = list.map((f) => ({
      number: f.number, partial: !!f.mobs, data: f.data, start: parse(f.data.start),
      rows: new Map(f.data.players.map((p) => [f.data.names[p.name], p])),
      label: pick.labels?.[f.number] ?? `Fight ${f.number}`
    })).sort((a, b) => a.start - b.start || a.number - b.number);
    const byNumber = new Map(fights.map((f) => [f.number, f]));
    const buffers = new Map();   // the buffer's name (UNKNOWN when no one can be named) -> its buffs
    const players = new Map();   // name -> { name, cls, damage, healing, deaths }
    const groups = new Map();    // group id (0: none known) -> its members and support over the pick
    const auras = new Map();     // caster and aura -> its invokes, time up and whom it likely reached over the pick
    const others = new Map();    // a buffer's name, lower case -> their other buffs' blocks, by the spell as written
    let recorded = true;         // every picked fight's support has its auras (support built before them has none)
    let seconds = 0;
    const spellOf = (buffer, key) => entry(entry(buffers, buffer || UNKNOWN, () => ({ key: buffer || UNKNOWN, name: buffer,
      spells: new Map() })).spells, key, () => ({ key, spellings: new Map(), giftCast: '', proc: 0, procs: 0, receivers: new Map(),
      casts: [], reached: new Set(), seen: new Set(), touched: new Set(), fights: new Set(), kept: new Set(), blocked: 0,
      blockedBy: new Map(), blockedOn: new Map(), coverage: new Map(), held: 0, covered: 0, coveredBy: new Set(), likely: false,
      procsOnly: false }));
    const groupOf = (id) => entry(groups, id, () => ({ id, numbers: new Map(), sources: new Set(), members: new Map(),
      given: new Map(), received: new Map() }));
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

    for (const f of fights) {
      const d = f.data, names = d.names;
      seconds += d.seconds;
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
      // Whose logs keep block lines here (none in support built before they were read).
      const keeps = new Set((d.recorded ?? []).map((i) => lower(names[i])));
      // The buffs whose only damage effect is a proc (none in support built before they were marked).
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
          s.blockedOn.set(receiver, (s.blockedOn.get(receiver) ?? 0) + gift.blocked);
        }
        // Blocked and nothing else: it never reached them.
        if (!gift.procs && !gift.estimate && !gift.coverage) continue;
        s.proc += gift.proc;
        s.procs += gift.procs;
        if (gift.procs) s.seen.add(receiver);
        s.touched.add(`${f.number}\n${receiver}`);
        const r = entry(s.receivers, receiver, () => ({ name: receiver, proc: 0, procs: 0, estimates: [], few: 0, coverage: new Map(),
          held: 0, covered: 0, coveredBy: new Set(), likely: false }));
        r.proc += gift.proc;
        r.procs += gift.procs;
        const estimate = gift.estimate && gift.estimate.swings >= MIN_SWINGS ? gift.estimate : null;
        if (estimate) r.estimates.push(estimate);
        else if (gift.estimate) r.few++;
        for (const c of gift.coverage ?? []) {
          addCover(s.coverage, c, names, receiver);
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
      for (const [caster, spell, by, on, n] of d.otherBlocks ?? []) {
        const o = entry(entry(others, lower(names[caster]), () => new Map()), names[spell], () => ({ spell: names[spell], count: 0,
          by: new Map(), on: new Map() }));
        const k = by >= 0 ? names[by] : '', w = on >= 0 ? names[on] : '';
        o.count += n;
        o.by.set(k, (o.by.get(k) ?? 0) + n);
        o.on.set(w, (o.on.get(w) ?? 0) + n);
      }
      if (!d.auras) recorded = false;
      for (const a of d.auras ?? []) {
        const caster = names[a.caster], key = names[a.spell];
        const x = entry(auras, `${caster}\n${key}`, () => ({ id: `${caster} / ${key}`, caster, key, spellings: new Map(), ups: new Map(),
          seconds: 0, pets: false, short: false, receivers: new Map() }));
        x.spellings.set(names[a.cast], (x.spellings.get(names[a.cast]) ?? 0) + 1);
        // One invoke can be up in several picked fights: it's the same one where it went up at the same moment.
        const at = f.start + a.from * 1000;
        const up = entry(x.ups, at, () => ({ at, end: a.end, to: a.to == null ? null : f.start + a.to * 1000, seconds: 0, fights: [] }));
        up.seconds += a.seconds;
        up.fights.push(f);
        x.seconds += a.seconds;
        if (a.pets) x.pets = true;
        if (a.short) x.short = true;
        for (const r of a.reach) {
          const name = names[r.receiver];
          const t = entry(x.receivers, name, () => ({ name, seconds: 0, confirmed: 0, coverage: new Map() }));
          t.seconds += r.seconds;
          t.confirmed += r.confirmed;
          for (const c of r.coverage ?? []) addCover(t.coverage, c, names);
        }
      }
    }

    // The damage of everyone a buff reached, in each fight it reached them.
    const damageOf = (touched) => {
      let n = 0;
      for (const k of touched) {
        const cut = k.indexOf('\n');
        n += byNumber.get(+k.slice(0, cut))?.rows.get(k.slice(cut + 1))?.damage ?? 0;
      }
      return n;
    };
    const span = [fights[0].start, Math.max(...fights.map((f) => f.start + f.data.seconds * 1000))];
    return {
      fights, seconds, partial: fights.some((f) => f.partial), players, overview: overviewData,
      // By the exact procs, then casts: estimates are associations, never a ranking.
      buffers: [...buffers.values()].map((b) => finishBuffer(b, damageOf, others.get(lower(b.name)))).sort((a, b) =>
        (a.key === UNKNOWN) - (b.key === UNKNOWN) || b.exact - a.exact || b.casts - a.casts || byName(a.key, b.key)),
      // By caster and aura: coverage, never ranked.
      recorded, auras: [...auras.values()].map(finishAura).sort((a, b) => byName(a.caster, b.caster) || byName(a.key, b.key)),
      groups: finishGroups(groups, overviewData, span)
    };
  }

  function finishAura(x) {
    const ups = [...x.ups.values()].sort((a, b) => a.at - b.at);
    const ends = AURA_END.map((_, i) => ups.filter((u) => u.end === i).length);
    const receivers = [...x.receivers.values()].map((r) => ({ ...r, coverage: coverList(r.coverage) }))
      .sort((a, b) => b.seconds - a.seconds || b.confirmed - a.confirmed || byName(a.name, b.name));
    return { id: x.id, caster: x.caster, key: x.key, cast: [...x.spellings].sort((a, b) => b[1] - a[1])[0]?.[0] || x.key, ups, ends,
      seconds: x.seconds, pets: x.pets, short: x.short, receivers, confirmed: receivers.reduce((n, r) => n + r.confirmed, 0) };
  }

  function finishBuffer(b, damageOf, others) {
    const spells = [...b.spells.values()].map((s) => {
      let gain = 0, variance = 0, swings = 0, few = 0, more = 0, crits = 0, hits = 0, estimated = 0;
      for (const r of s.receivers.values()) {
        for (const e of r.estimates) {
          gain += e.gain;
          variance += e.error ** 2;
          swings += e.swings;
          more += e.moreCrits;
          crits += e.biggerCrits;
          hits += e.biggerHits;
          estimated++;
        }
        few += r.few;
      }
      const reached = new Set([...s.reached, ...s.receivers.keys()]);
      reached.delete(b.name);
      const seen = new Set([...s.seen].filter((n) => reached.has(n)));
      s.casts.sort((x, y) => (x.fight.start + x.at * 1000) - (y.fight.start + y.at * 1000));
      const cast = [...s.spellings].sort((x, y) => y[1] - x[1])[0]?.[0] || s.giftCast || s.key;
      const spread = range(variance);
      // Blocks count only where the buffer's own log kept them: in none of these fights, "not recorded".
      const recorded = s.kept.size > 0;
      return { key: s.key, cast, casts: s.casts, receivers: s.receivers, reached, seen, touched: s.touched, proc: s.proc, procs: s.procs,
        gain, range: spread, clear: estimated > 0 && clearGain(gain, spread), swings, few, more, crits, hits, estimated,
        damage: damageOf(s.touched), recorded, partial: recorded && s.kept.size < s.fights.size, blocked: s.blocked,
        blockedBy: blockedList(s.blockedBy), blockedOn: s.blockedOn, coverage: coverList(s.coverage), held: s.held, covered: s.covered,
        coveredBy: s.coveredBy, likely: s.likely, procsOnly: s.procsOnly };
    }).sort((x, y) => y.proc - x.proc || y.casts.length - x.casts.length || byName(x.key, y.key));
    // At most the largest clear estimate, labelled as one; never added to the procs.
    const best = spells.filter((s) => s.clear).sort((x, y) => y.gain - x.gain)[0] ?? null;
    const exact = spells.reduce((n, s) => n + s.proc, 0);
    const recorded = spells.some((s) => s.recorded);
    const fights = new Set([...b.spells.values()].flatMap((s) => [...s.fights]));
    const kept = new Set([...b.spells.values()].flatMap((s) => [...s.kept]));
    return {
      key: b.key, name: b.name, spells, best, exact, procs: spells.reduce((n, s) => n + s.procs, 0),
      estimated: spells.some((s) => s.estimated), casts: spells.reduce((n, s) => n + s.casts.length, 0),
      reached: new Set(spells.flatMap((s) => [...s.reached])), damage: damageOf(new Set(spells.flatMap((s) => [...s.touched]))),
      recorded, partial: recorded && kept.size < fights.size, blocked: spells.reduce((n, s) => n + s.blocked, 0),
      blockedBy: blockedList(spells.reduce((m, s) => {
        for (const [k, n] of s.blockedBy) m.set(k, (m.get(k) ?? 0) + n);
        return m;
      }, new Map())),
      // Their other buffs' blocks (none without a name), most first.
      others: b.name ? [...others?.values() ?? []].map((o) => ({ spell: o.spell, count: o.count, by: blockedList(o.by), on: blockedList(o.on) }))
        .sort((x, y) => y.count - x.count || byName(x.spell, y.spell)) : []
    };
  }

  // A group's stays: each player's stints in it ([player, group, from, to, source], in time order), those back to back (its
  // source changing, as at a raid dump) as one, with the source it began and ended with: [player, { from, to, first, last }].
  function stays(stints, id) {
    const out = [], open = new Map();
    for (const [p, group, from, to, src] of stints) {
      if (group !== id) continue;
      const s = open.get(p);
      if (s && from - s.to <= 1) {
        s.to = Math.max(s.to, to);
        s.last = src;
      } else {
        const next = { from, to, first: src, last: src };
        open.set(p, next);
        out.push([p, next]);
      }
    }
    return out;
  }

  function finishGroups(groups, overviewData, span) {
    const list = [...groups.values()].filter((g) => g.members.size).map((g) => {
      const members = [...g.members.values()].sort((a, b) => b.damage - a.damage || byName(a.name, b.name));
      const number = [...g.numbers].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
      const source = [...SOURCES].reverse().find((s) => g.sources.has(s)) ?? SOURCES[2];
      const changes = [];
      if (overviewData && g.id) {
        const start = parse(overviewData.start), names = overviewData.names;
        for (const [p, s] of stays(overviewData.stints, g.id)) {
          const joined = start + s.from * 1000, left = start + s.to * 1000;
          if (s.from > 0 && joined >= span[0] && joined <= span[1]) changes.push({ at: joined, name: names[p], joined: true, source: SOURCES[s.first] });
          if (s.to < overviewData.seconds - 1 && left >= span[0] && left <= span[1]) {
            changes.push({ at: left, name: names[p], joined: false, source: SOURCES[s.last] });
          }
        }
        changes.sort((a, b) => a.at - b.at || byName(a.name, b.name));
      }
      const order = (a, b) => b.proc - a.proc || byName(a.buffer, b.buffer) || byName(a.key, b.key);
      return {
        id: g.id, number, source, members, changes,
        damage: members.reduce((n, m) => n + m.damage, 0), healing: members.reduce((n, m) => n + m.healing, 0),
        deaths: members.reduce((n, m) => n + m.deaths, 0),
        given: [...g.given.values()].sort(order), received: [...g.received.values()].sort(order)
      };
    }).sort((a, b) => (a.id === 0) - (b.id === 0) || (a.number || 99) - (b.number || 99) || b.damage - a.damage);
    // "Group 3" as a raid dump numbered it, else a letter; the same number twice gets its letter too.
    for (const g of list) g.name = g.id === 0 ? 'No known group' : g.number ? `Group ${g.number}` : `Group ${letters(g.id)}`;
    const seen = new Map();
    for (const g of list) seen.set(g.name, (seen.get(g.name) ?? 0) + 1);
    for (const g of list) if (g.id && g.number && seen.get(g.name) > 1) g.name += ` (${letters(g.id)})`;
    return list;
  }

  // ---------- Drawing ----------

  function render(got) {
    shown = got;
    const parts = [header(), el('div', { class: 'ac-top' },
      el('p', { class: 'ac-scope' }, got.fights.length === 1 ? got.fights[0].label : `${plural(got.fights.length, 'fight')} picked`),
      el('div', { class: 'ac-modes', role: 'group', 'aria-label': 'Support view' },
        [['buffers', 'Buffers'], ['groups', 'Groups']].map(([key, name]) => el('button', { type: 'button',
          class: `ac-mode${view.view === key ? ' on' : ''}`, 'aria-pressed': view.view === key ? 'true' : 'false', 'data-sp-view': key,
          onclick: () => go({ view: key }) }, name))))];
    if (got.partial) parts.push(el('p', { class: 'hint sp-whole' }, 'Support counts whole fights: a mob picked alone shows its whole fight.'));
    parts.push(...(view.view === 'groups' ? groupsView(got) : buffersView(got)));
    root.replaceChildren(...parts);
    last = snapshot(got);
  }

  // What the end-to-end checks compare: the numbers as drawn.
  function snapshot(got) {
    return {
      old: false, view: view.view, fights: got.fights.map((f) => f.number), buffer: view.buffer, spell: view.spell, group: view.group,
      buffers: got.buffers.map((b) => ({ name: b.name || null, exact: b.exact, casts: b.casts, reached: b.reached.size,
        best: b.best ? { spell: b.best.key, gain: b.best.gain, range: Math.round(b.best.range) } : null, estimated: b.estimated,
        blocked: b.recorded ? b.blocked : null, others: b.others.map((o) => ({ spell: o.spell, count: o.count, by: o.by, on: o.on })),
        spells: b.spells.map((s) => ({ spell: s.key, cast: s.cast, casts: s.casts.length, reached: s.reached.size, exact: s.proc,
          procs: s.procs, gain: s.estimated ? s.gain : null, range: s.estimated ? Math.round(s.range) : null,
          clear: s.estimated ? s.clear : null, few: s.few,
          damage: s.damage, receivers: [...s.receivers.keys()], seen: s.seen.size,
          blocked: s.recorded ? s.blocked : null, blockedBy: s.blockedBy, covered: s.covered,
          coverage: s.coverage.map((c) => ({ by: c.by, component: c.component, confidence: c.confidence, seconds: c.seconds })),
          held: s.held, procsOnly: s.procsOnly })) })),
      groups: got.groups.map((g) => ({ id: g.id, name: g.name, number: g.number, source: g.source, members: g.members.map((m) => m.name),
        damage: g.damage, healing: g.healing, deaths: g.deaths, changes: g.changes.length })),
      aura: view.aura,
      auras: got.recorded ? got.auras.map((a) => ({ caster: a.caster, spell: a.key, cast: a.cast, invokes: a.ups.length,
        seconds: a.seconds, ends: a.ends, pets: a.pets, short: a.short, confirmed: a.confirmed,
        ups: a.ups.map((u) => ({ at: stamp(u.at), to: u.to == null ? null : stamp(u.to), end: u.end, seconds: u.seconds })),
        receivers: a.receivers.map((r) => ({ name: r.name, seconds: r.seconds, confirmed: r.confirmed,
          coverage: r.coverage.map((c) => ({ by: c.by, component: c.component, confidence: c.confidence, seconds: c.seconds })) })) })) : null
    };
  }

  function stat(key, value, sub) {
    return el('div', { class: 'ac-stat' }, el('div', { class: 'k' }, key), el('div', { class: 'v' }, value),
      el('div', { class: 's', title: sub }, sub));
  }

  // An estimate's cell: "≈2,443,059 ± 405,324", with its share; "no clear uplift" when its 95% range reaches zero, its
  // numbers on hover; "covered by Eagle Eye" (or "likely covered by") when something else covered its every effect the
  // whole time it was held, so there's nothing to estimate; "procs only" when its only damage effect is its proc (counted
  // exactly beside it); "too few swings" when every estimate had too few.
  function estimateCell(gain, spread, estimated, few, damage, cover) {
    const left = few ? `${plural(few, 'estimate')} from fewer than ${MIN_SWINGS} swings with the buff left out: too few to tell.` : '';
    if (!estimated) {
      if (cover?.covered) {
        const all = cover.coveredBy.size > 4 ? ` Covered by ${[...cover.coveredBy].sort(byName).join(', ')}.` : '';
        return td(coveredText(cover.coveredBy, cover.likely), 'num muted sp-covered', `${cover.likely ? 'Likely: s' : 'S'}omething ` +
          `else they held had each of its effects, at least as high, the whole time${cover.covered > 1 ? ` (${plural(cover.covered,
            'time')})` : ''}, so it added nothing on top there and gets no estimate.${all}${left ? ` ${left}` : ''}`);
      }
      if (cover?.procsOnly) return td(PROCS_ONLY, 'num muted sp-procs-only', PROCS_ONLY_TITLE);
      return few ? td('too few swings', 'num muted', left) : td('—', 'num muted');
    }
    if (!clearGain(gain, spread)) {
      return td(UNCLEAR, 'num muted sp-unclear', `${rawEstimate(gain, spread)}: the range reaches zero, so these fights can't ` +
        `tell that it added anything.${left ? ` ${left}` : ''}`);
    }
    return td([`≈${count(gain)}`, el('span', { class: 'sp-range' }, ` ± ${count(spread)}`), damage ? share(gain, damage, true) : null],
      'num', `95% range: ${count(gain - spread)} to ${count(gain + spread)}. An association, not proof.${left ? ` ${left}` : ''}`);
  }
  const exactCell = (proc, procs, damage) => proc
    ? td([count(proc), damage ? share(proc, damage, false) : null], 'num', `${plural(procs, 'proc')} for the others`)
    : td('—', 'num muted');
  // Whom a buff reached, on hover: those seen (its landings or procs) apart from those likely (same group).
  const reachTitle = (s) => {
    const seen = [...s.seen].sort(byName), likely = [...s.reached].filter((n) => !s.seen.has(n)).sort(byName);
    if (!likely.length) return seen.join(', ') || null;
    return `${seen.length ? `Seen: ${seen.join(', ')}. ` : ''}Likely (same group): ${likely.join(', ')}.`;
  };
  // What else a receiver held covered a buff's (or an aura's) effects, for how much of the time (whole) they had it: the
  // four longest, every one on hover.
  const coverCell = (list, whole) => list.length
    ? td(list.slice(0, 4).map((c) => coverText(c, whole)).join('; ') + (list.length > 4 ? `; and ${list.length - 4} more` : ''),
      'sp-names', list.map((c) => `${coverText(c, whole)}: ${coverTitle(c)}`).join('\n'))
    : td('—', 'muted');
  // A buff's (or buffer's) blocked cell: its applications that didn't take hold, with what blocked them on hover; "not
  // recorded" when none of these fights has the caster's own log with those lines, never 0; "—" for no one named. A
  // buffer's counts only the group buffs listed: their other buffs' blocks have their own line under them.
  function blockedCell(x, known, buffer = false) {
    if (!known) return td('—', 'num muted', 'Blocks are in the caster\'s own log, and no one is named for these procs.');
    if (!x.recorded) return td('not recorded', 'num muted sp-unrecorded', NOT_RECORDED);
    const part = x.partial ? ' Not every one of these fights has their log with those lines, so it may be more.' : '';
    const whose = buffer ? 'their applications of the group buffs listed' : 'its applications';
    const rest = buffer && x.others.length ? ' Their other buffs\' blocks are on the line below.' : '';
    if (!x.blocked) return td('0', 'num muted', `None of ${whose} was blocked.${part}${rest}`);
    return td(count(x.blocked), 'num', `${whose[0].toUpperCase()}${whose.slice(1)} didn't take hold ${plural(x.blocked, 'time')}: ` +
      `blocked by ${blockedText(x.blockedBy)}.${part}${rest}`);
  }
  // A buffer's estimate cell: their largest clear estimate, labelled as one; "no clear uplift" when they have estimates but
  // none is clear.
  function bestCell(b) {
    if (b.best) {
      return td([`≈${count(b.best.gain)}`, el('span', { class: 'sp-range' }, ` ± ${count(b.best.range)}`)], 'num',
        `The largest clear estimate: ${b.best.key}. An association, not proof; buffs held at the same time overlap, so ` +
        'estimates aren\'t added up.');
    }
    if (!b.estimated) {
      return b.spells.length && b.spells.every((s) => s.procsOnly) ? td(PROCS_ONLY, 'num muted sp-procs-only',
        'Each of their buffs here adds damage only by its proc, counted exactly under Procs (exact): nothing else to estimate.')
        : td('—', 'num muted');
    }
    const top = b.spells.filter((s) => s.estimated).sort((x, y) => y.gain - x.gain)[0];
    return td(UNCLEAR, 'num muted sp-unclear', `None of their estimates is clear: each 95% range reaches zero. The largest, ` +
      `${top.key}: ${rawEstimate(top.gain, top.range)}.`);
  }

  function buffersView(got) {
    return [...buffersTable(got), ...aurasView(got)];
  }

  function buffersTable(got) {
    const all = got.buffers;
    if (!all.length) {
      return [el('p', { class: 'ac-loading' }, 'No group buff or song that adds procs, crits or damage reached anyone in ' +
        `${got.fights.length === 1 ? 'this fight' : 'these fights'}.`)];
    }
    const parts = [];
    const reached = new Set(all.flatMap((b) => [...b.reached]));
    parts.push(el('div', { class: 'ac-stats' },
      stat('Procs for others', count(all.reduce((n, b) => n + b.exact, 0)), 'exact: the procs\' damage'),
      stat('Buffers', count(all.filter((b) => b.name).length), 'raiders who gave group buffs or songs'),
      stat('Casts', count(all.reduce((n, b) => n + b.casts, 0)), 'of group buffs and songs'),
      stat('Players reached', count(reached.size), 'by at least one')));
    parts.push(el('p', { class: 'hint sp-caveat' }, `Estimates compare each receiver's same attack with the buff and in ${AROUND} ` +
      `without it, and leave out those from fewer than ${MIN_SWINGS} swings with it. A buff held through a whole fight (long ` +
      'buffs often are) has nothing to compare with there, so it gets no estimate in that fight. ',
      el('b', {}, 'An estimate is an association, not proof'), ': burns and other buffs used at the same moment count in it ' +
      'too, so a buff that does nothing can still look good. One whose 95% range reaches zero says "no clear uplift" (its ' +
      'numbers on hover). Buffs held at the same time overlap, so a buffer\'s estimates are never added up or used to order ' +
      'buffers: their row shows the exact procs and at most their largest clear estimate. Shares are of the damage of those ' +
      'each buff reached, in the fights it reached them. Where something else a receiver held had the same effect at least as ' +
      'high, their swings then count on neither side; where it did for every effect the whole time, the buff says "covered by" ' +
      'it instead of an estimate. Dying takes off every buff, so after a receiver dies their swings count for no buff until ' +
      'one reaches them again (a song sung while they\'re dead gives them nothing). Blocked counts the applications of the ' +
      'group buffs listed that the game said didn\'t take hold, from the caster\'s own log (one on a pet counts on the pet), ' +
      'and their other buffs that didn\'t (single-target ones, say) are on a line under them; "not recorded" means that log ' +
      'isn\'t here, not that nothing was blocked.'));

    const rows = [];
    for (const b of view.all ? all : all.slice(0, BUFFER_ROWS)) {
      const open = view.open.has(b.key);
      const toggle = () => {
        if (!open) {
          view.open.add(b.key);
          render(shown);
        } else {
          view.open.delete(b.key);
          if (view.buffer === b.key) go({ view: 'buffers' });
          else render(shown);
        }
      };
      rows.push(el('tr', { class: `sp-buffer${open ? ' on' : ''}`, 'data-buffer': b.key },
        el('td', { class: 'name strong' }, el('button', { type: 'button', class: 'ac-link sp-toggle', 'aria-expanded': open ? 'true' : 'false',
          title: b.name ? `${open ? 'Hide' : 'Show'} ${b.name}'s buffs` : 'Procs of buffs the logs can\'t say who gave', onclick: toggle },
        `${open ? '▾' : '▸'} ${b.name || 'Not known'}`), classTag(got, b.name)),
        td(count(b.casts), 'num'),
        td(count(b.reached.size), 'num', [...b.reached].sort(byName).join(', ') || null),
        blockedCell(b, !!b.name, true),
        exactCell(b.exact, b.procs, b.damage),
        bestCell(b)));
      // Their other buffs that didn't take hold, open or not.
      if (b.others.length) {
        rows.push(el('tr', { class: 'sp-others', 'data-buffer': b.key }, el('td', { colspan: '6',
          title: othersTitle(b.name, b.others, b.partial) }, el('span', { class: 'sp-others-text' }, othersText(b.others)))));
      }
      // Their auras, open or not: coverage only, each a link to its row under Auras.
      const mine = b.name && got.recorded ? got.auras.filter((a) => lower(a.caster) === lower(b.name)) : [];
      if (mine.length) {
        rows.push(el('tr', { class: 'sp-buffer-auras', 'data-buffer': b.key }, el('td', { colspan: '6' },
          el('span', { class: 'sp-buffer-auras-text' }, `${mine.length === 1 ? 'Aura' : 'Auras'} (coverage only, no estimate): `,
            ...mine.flatMap((a, i) => [i ? '; ' : '', el('button', { type: 'button', class: 'ac-link sp-aura-link', 'data-aura-link': a.id,
              title: `Show ${a.caster}'s ${a.key} under Auras: whom it likely reached and its invokes`, onclick: () => openAura(a.id) }, a.key),
            ` up ${lasted(a.seconds)}, reached ${count(a.receivers.length)}${a.short ? ' (short-term)' : ''}`])))));
      }
      if (!open) continue;
      for (const s of b.spells) {
        const on = view.buffer === b.key && view.spell === s.key;
        rows.push(el('tr', { class: `sp-spell-row${on ? ' on' : ''}`, 'data-buffer': b.key, 'data-spell-key': s.key },
          el('td', { class: 'name sp-indent' }, el('button', { type: 'button', class: 'ac-link', 'aria-expanded': on ? 'true' : 'false',
            title: on ? 'Hide who it reached' : 'Show whom it helped and its casts',
            onclick: () => go(on ? { view: 'buffers', buffer: b.key } : { view: 'buffers', buffer: b.key, spell: s.key }) },
          spell(s.key, s.cast))),
          td(count(s.casts.length), 'num'),
          td(count(s.reached.size), 'num', reachTitle(s)),
          blockedCell(s, !!b.name),
          exactCell(s.proc, s.procs, s.damage),
          estimateCell(s.gain, s.range, s.estimated, s.few, s.damage, s)));
        if (on) rows.push(el('tr', { class: 'sp-detail-row' }, el('td', { colspan: '6' }, spellDetail(got, b, s))));
      }
    }
    parts.push(el('div', { class: 'ac-table-box' }, el('table', { class: 'ac-table sp-buffers' },
      el('thead', {}, el('tr', {},
        th('Buffer / buff'), th('Casts', 'num', 'Casts that buffed these fights'),
        th('Reached', 'num', 'Players its casts reached, the caster not counted: seen (its landings or procs) or likely (same group)'),
        th('Blocked', 'num', 'Applications of the group buffs listed that didn\'t take hold, from the caster\'s own log; "not ' +
          'recorded" when that log isn\'t here. A buffer\'s other buffs that didn\'t take hold are on a line under them'),
        th('Procs (exact)', 'num', 'The damage of the procs it added to the others\' hits, counted line by line from the damage ' +
          'lines naming them ("… by Tiger Maw III."), and its share of their damage. Never an estimate'),
        th('Estimated gain', 'num', 'What its crit and damage effects added on top of the procs, with a 95% range; "procs only" when ' +
          'its only damage effect is its proc; "no clear uplift" when that range reaches zero; "covered by" when something else ' +
          'they held had its effects the whole time'))),
      el('tbody', {}, rows))));
    if (!view.all && all.length > BUFFER_ROWS) {
      parts.push(el('button', { type: 'button', class: 'more', onclick: () => { view.all = true; render(shown); } },
        `Show all ${count(all.length)}`));
    }
    return parts;
  }

  // ---------- Auras: coverage only ----------

  // An aura opened under Auras (from a buffer's line), scrolled to.
  function openAura(id) {
    go({ view: 'buffers', buffer: view.buffer, spell: view.spell, aura: id });
    const row = [...root.querySelectorAll('tr.sp-aura')].find((x) => x.dataset.aura === id);
    row?.scrollIntoView({ block: 'center' });
    row?.querySelector('button.ac-link')?.focus({ preventScroll: true });
  }

  // An aura invoke's effects as the spell catalog names them ("Aura Effect: Pact of the Wolf IV (Self) - Group Pact of the
  // Wolf IV (Group) (AAIO…)" is two), each spell worked out once.
  const effectsOf = new Map();
  function auraEffects(cast) {
    if (!effectsOf.has(cast)) {
      const ask = window.ForgeSpells?.describe;
      effectsOf.set(cast, !ask ? Promise.resolve([]) : Promise.resolve().then(() => ask(cast)).then((s) => {
        const line = (s?.effects ?? []).find((e) => e.startsWith('Aura Effect: '));
        const m = line ? /^Aura Effect: (.*?)\s*\([^()]*\)\s*$/.exec(line) : null;
        return m ? m[1].split(' - ').map((p) => p.replace(/\s*\([^()]*\)$/, '').trim()).filter(Boolean) : [];
      }, () => []));
    }
    return effectsOf.get(cast);
  }

  // Who had each aura up and whom it likely reached, never an estimate: receivers log nothing of most auras.
  function aurasView(got) {
    const one = got.fights.length === 1;
    const parts = [el('h3', { class: 'sp-auras-title' }, 'Auras (coverage only)')];
    if (!got.recorded) {
      parts.push(el('p', { class: 'notice sp-auras-none' }, `Auras weren't recorded for ${one ? 'this fight' : 'some of these fights'}: ` +
        'this raid was merged before the tab read them. They will appear after the next merge, for example when someone adds a log.'));
      return parts;
    }
    if (!got.auras.length) {
      parts.push(el('p', { class: 'ac-loading sp-auras-none' }, `No aura was up in ${one ? 'this fight' : 'these fights'}.`));
      return parts;
    }
    parts.push(el('p', { class: 'hint sp-caveat' }, 'Who had an aura up and whom it likely reached, with ',
      el('b', {}, 'no damage estimate'), ': receivers log nothing of most auras. An aura is up from its caster\'s invoke until ' +
      'they die, it fades in their own log or they invoke it again. Most last through zoning (their casters seldom invoke ' +
      'them again after zoning, but nearly always after dying). ', el('b', {}, 'Short-term'), ' ones (the druid\'s Frostfell ' +
      'and Wildfire, the enchanter\'s Mana Reiteration) also drop when their caster zones, or when the raid moves where the ' +
      'logs have none of the caster\'s zoning, and run out after a while the logs don\'t show, so their time up may be too ' +
      'long. When the logs don\'t show one come down it counts as up to the end of each fight. ', el('b', {}, 'Likely'),
      ': in its caster\'s group (the Groups view) while it was up, neither of them dead or known to be elsewhere. ',
      el('b', {}, 'Confirmed'), ': a receiver\'s own lines of the procs its effect adds (Frostfell Strike, Mana Reiteration ' +
      'Strike).'));
    const rows = [];
    for (const a of got.auras) {
      const on = view.aura === a.id;
      const ended = a.ends.map((n, i) => n ? `${AURA_END[i]}${a.ends.filter(Boolean).length > 1 || n > 1 ? ` ${count(n)}` : ''}` : null)
        .filter(Boolean).join(', ');
      rows.push(el('tr', { class: `sp-aura${on ? ' on' : ''}`, 'data-aura': a.id },
        el('td', { class: 'name strong' }, el('button', { type: 'button', class: 'ac-link', 'aria-expanded': on ? 'true' : 'false',
          title: `${on ? 'Hide' : 'Show'} whom it likely reached and its invokes`,
          onclick: () => go({ view: 'buffers', buffer: view.buffer, spell: view.spell, aura: on ? '' : a.id }) },
        `${on ? '▾' : '▸'} ${a.caster}`), classTag(got, a.caster)),
        el('td', { class: 'name' }, spell(a.key, a.cast), a.pets ? el('span', { class: 'muted' }, ' (pets)') : null,
          a.short ? el('span', { class: 'muted sp-short', title: SHORT_TITLE }, ' (short-term)') : null),
        td(count(a.ups.length), 'num'),
        td(lasted(a.seconds), 'num', `Up ${lasted(a.seconds)} of these fights' ${lasted(got.seconds)}`),
        td(count(a.receivers.length), 'num', a.receivers.map((r) => r.name).sort(byName).join(', ') || null),
        td(a.confirmed ? count(a.confirmed) : '—', a.confirmed ? 'num' : 'num muted',
          a.confirmed ? 'Receivers\' own proc lines of its effect' : 'No receiver\'s proc line of it here (most auras add no procs)'),
        td(ended, 'muted', a.ends.map((n, i) => n ? `${AURA_END[i]}: ${AURA_END_TITLE[i]}` : null).filter(Boolean).join('\n') || null)));
      if (on) rows.push(el('tr', { class: 'sp-detail-row' }, el('td', { colspan: '7' }, auraDetail(got, a))));
    }
    parts.push(el('div', { class: 'ac-table-box' }, el('table', { class: 'ac-table sp-auras' },
      el('thead', {}, el('tr', {},
        th('Caster'), th('Aura'), th('Invokes', 'num', 'Invokes up in these fights (a second press within 10 seconds is the same one)'),
        th('Time up', 'num', 'How long it was up in these fights'),
        th('Reached', 'num', 'Players it likely reached or confirmed reaching, the caster not counted'),
        th('Confirmed procs', 'num', 'Receivers\' own lines of the procs its effect adds'),
        th('Came down', null, 'How its invokes came down'))),
      el('tbody', {}, rows))));
    return parts;
  }

  function auraDetail(got, a) {
    const box = el('div', { class: 'sp-detail' });
    const what = el('span', { class: 'sp-effects' }, '…');
    auraEffects(a.cast).then((list) => what.replaceChildren(...(list.length
      ? list.flatMap((name, i) => [i ? ', ' : '', spell(name, name)]) : ['not in the spell catalog'])));
    box.append(el('p', {}, el('b', {}, 'Effect: '), what, a.pets ? ', for the group\'s pets: those it reached are their owners.' : '.'));
    box.append(el('p', {}, `${plural(a.ups.length, 'invoke')}, up ${lasted(a.seconds)} of these fights' ${lasted(got.seconds)}. `,
      el('b', {}, 'No damage estimate'), ': receivers log nothing of most auras, so what it added can\'t be told apart.'));
    if (a.receivers.length) {
      box.append(el('h4', {}, `Whom ${a.caster}'s ${a.key} likely reached`),
        el('div', { class: 'ac-table-box' }, el('table', { class: 'ac-table sp-aura-receivers' },
          el('thead', {}, el('tr', {}, th('Receiver'),
            th('Likely (same group)', 'num', 'Time in the caster\'s group while it was up, neither of them dead or known to be elsewhere'),
            th('Confirmed procs', 'num', 'Their own lines of the procs its effect adds: they had it then'),
            th('Covered', null, 'What else they held had its effect, at least as high, and for how much of that time'))),
          el('tbody', {}, a.receivers.map((r) => el('tr', { 'data-receiver': r.name },
            td(r.name, 'name'),
            td(r.seconds ? lasted(r.seconds) : '—', r.seconds ? 'num' : 'num muted', r.seconds ? null : 'Not in the caster\'s group as far as the logs tell'),
            td(r.confirmed ? count(r.confirmed) : '—', r.confirmed ? 'num' : 'num muted'),
            coverCell(r.coverage, r.seconds)))))));
    } else {
      box.append(el('p', { class: 'muted' }, 'No one else was in its caster\'s group, or they were dead or elsewhere.'));
    }
    const many = got.fights.length > 1;
    const ups = view.casts ? a.ups : a.ups.slice(0, CAST_ROWS);
    box.append(el('h4', {}, `${a.caster}'s invokes`), el('div', { class: 'ac-table-box' }, el('table', { class: 'ac-table sp-aura-ups' },
      el('thead', {}, el('tr', {}, th('Invoked'), many ? th('Fights') : null, th('Up here', 'num', 'Its time up in these fights'),
        th('Came down'))),
      el('tbody', {}, ups.map((u) => el('tr', {},
        td(clock(u.at), 'muted'),
        many ? td(u.fights.map((f) => f.label).join(', '), 'muted sp-fight', u.fights.map((f) => f.label).join(', ')) : null,
        td(lasted(u.seconds), 'num'),
        td(`${AURA_END[u.end] ?? ''}${u.to == null ? '' : ` at ${clock(u.to)}`}`, null, AURA_END_TITLE[u.end] ?? null)))))));
    if (!view.casts && a.ups.length > CAST_ROWS) {
      box.append(el('button', { type: 'button', class: 'more', onclick: () => { view.casts = true; render(shown); } },
        `Show all ${count(a.ups.length)} invokes`));
    }
    return box;
  }

  // The Events tab at a cast's moment, marking the caster's "begins casting" line of that second (a busy second holds
  // hundreds of lines; a cast the logs show only by its landings marks the second's first line). A fight's events start
  // at its pull, so a cast before it has none.
  function eventsLink(c, caster) {
    const ms = c.fight.start + c.at * 1000;
    if (c.at < 0 || !Number.isFinite(ms)) return null;
    return el('button', { type: 'button', class: 'sp-go', title: `Open the Events tab at ${clock(ms)}`,
      'data-fight': c.fight.number, 'data-moment': stamp(ms),
      onclick: () => document.dispatchEvent(new CustomEvent('forge:open', { detail: { tab: 'events', fight: c.fight.number, at: stamp(ms),
        mark: { kind: 'cast', actor: caster } } })) }, 'Events');
  }

  function spellDetail(got, b, s) {
    const box = el('div', { class: 'sp-detail' });
    const reach = [0, 1, 2].map((how) => s.casts.filter((c) => c.how === how).length);
    const likely = s.reached.size - s.seen.size;
    if (s.casts.length) {
      box.append(el('p', {}, `${plural(s.casts.length, 'cast')} reached ${plural(s.reached.size, 'player')}`,
        likely ? `: seen ${count(s.seen.size)}, likely (same group) ${count(likely)}` : '',
        reach[0] === s.casts.length ? '' : ` (known by ${reach.map((n, i) => n ? `${REACH[i]}: ${count(n)}` : null).filter(Boolean).join(', ')})`,
        '.'));
    }
    if (b.name && !s.recorded) {
      box.append(el('p', { class: 'muted sp-blocked' }, el('b', {}, 'Blocked: '), `not recorded. ${NOT_RECORDED}`));
    } else if (s.blocked) {
      const on = [...s.blockedOn].sort((x, y) => y[1] - x[1] || byName(x[0], y[0]));
      box.append(el('p', { class: 'sp-blocked' }, el('b', {}, 'Blocked: '), `${plural(s.blocked, 'application')} didn't take ` +
        `hold, blocked by ${blockedText(s.blockedBy)}; on ${on.map(([n, k]) => `${n || 'no one named'} ${count(k)}`).join(', ')}.` +
        (s.partial ? ' Not every one of these fights has the caster\'s log with those lines, so it may be more.' : '')));
    }
    if (s.coverage.length) {
      // The eight longest; the rest, shorter, counted (each receiver's are in the table below).
      const top = s.coverage.slice(0, COVERS_SHOWN), rest = s.coverage.slice(COVERS_SHOWN);
      box.append(el('p', { class: 'sp-coverage' }, el('b', {}, 'Covered: '),
        ...top.flatMap((c, i) => [i ? ', ' : '', el('span', { title: coverTitle(c) }, coverText(c, s.held))]),
        rest.length ? el('span', { title: rest.map((c) => coverText(c, s.held)).join('\n') }, `, and ${rest.length} more, at most ` +
          `${percent(rest[0].seconds, s.held) || '0%'} each`) : '',
        `, of the ${lasted(s.held)} it was held where anything covered it. Something else they held had that effect, at least ` +
        'as high, so those stretches count on neither side of its estimate.'));
    }
    if (s.covered) {
      box.append(el('p', { class: 'muted' }, `${s.likely ? 'Likely covered' : 'Covered'} in every effect the whole time ` +
        `${plural(s.covered, 'time')} (a receiver in a fight), by ${[...s.coveredBy].sort(byName).join(', ')}: no estimate there.`));
    }
    if (s.proc) {
      box.append(el('p', {}, el('b', {}, 'Exact: '), `its procs hit for ${count(s.proc)} (${plural(s.procs, 'proc')}) for the others, ` +
        `${percent(s.proc, s.damage) || '0%'} of their damage in these fights.`));
    }
    if (s.estimated && s.clear) {
      box.append(el('p', {}, el('b', {}, 'Estimated: '), `its effects added about ${count(s.gain)} (95% range ` +
        `${count(s.gain - s.range)} to ${count(s.gain + s.range)}): more crits ${count(s.more)}, bigger crits ${count(s.crits)}, ` +
        `bigger hits ${count(s.hits)}, from ${plural(s.swings, 'swing')} with it, about ${percent(s.gain, s.damage) || '0%'} of ` +
        'their damage. An association, not proof: burns and other buffs used at the same moment count in it too.'));
    } else if (s.estimated) {
      box.append(el('p', { class: 'sp-unclear', title: `${rawEstimate(s.gain, s.range)}: more crits ${count(s.more)}, bigger ` +
        `crits ${count(s.crits)}, bigger hits ${count(s.hits)}, from ${plural(s.swings, 'swing')} with it.` },
      el('b', {}, 'Estimated: '), `no clear uplift. Its 95% range reaches zero, so these fights can't tell that its effects ` +
        'added anything (its numbers on hover).'));
    }
    if (s.few) {
      box.append(el('p', { class: 'muted' }, `${plural(s.few, 'estimate')} from fewer than ${MIN_SWINGS} swings with it ` +
        `${s.few === 1 ? 'is' : 'are'} left out: too few to tell.`));
    }

    const receivers = [...s.receivers.values()].map((r) => {
      const e = { gain: 0, moreCrits: 0, biggerCrits: 0, biggerHits: 0, swings: 0, crits: 0, critDamage: 0, without: 0, critsWithout: 0,
        critDamageWithout: 0, variance: 0 };
      for (const x of r.estimates) {
        for (const k of Object.keys(e)) if (k !== 'variance') e[k] += x[k] ?? 0;
        e.variance += x.error ** 2;
      }
      return { ...r, e, estimated: r.estimates.length > 0, clear: r.estimates.length > 0 && clearGain(e.gain, range(e.variance)),
        procsOnly: s.procsOnly };
    }).sort((x, y) => y.proc - x.proc || byName(x.name, y.name));
    if (receivers.length) {
      const rate = (crits, swings) => swings ? `${Math.round((100 * crits) / swings)}%` : '—';
      const avg = (damage, crits) => crits ? count(damage / crits) : '—';
      const pair = (r, text) => r.estimated ? td(text, 'num') : td('—', 'num muted');
      // An unclear estimate's parts only on hover, as its gain.
      const parts = (r) => {
        const text = `${count(r.e.moreCrits)} / ${count(r.e.biggerCrits)} / ${count(r.e.biggerHits)}`;
        return r.clear ? td(text, 'num') : r.estimated ? td('—', 'num muted', `No clear uplift: ${text}`) : td('—', 'num muted');
      };
      box.append(el('h4', {}, `Whom ${b.name ? `${b.name}'s ` : ''}${s.key} helped`),
        el('div', { class: 'ac-table-box' }, el('table', { class: 'ac-table sp-receivers' },
          el('thead', {}, el('tr', {},
            th('Receiver'), th('Procs', 'num'), th('Proc damage', 'num', 'Exact'),
            th('Estimated gain', 'num', 'With a 95% range'),
            th('More crits / bigger crits / bigger hits', 'num', 'The estimate\'s parts'),
            th('Crit rate with / without', 'num', `Over the attacks the estimate counts, with the buff and in ${AROUND} without it`),
            th('Average crit with / without', 'num'), th('Swings with / without', 'num'),
            th('Covered', null, 'What else they held had its effect, at least as high, and for how much of the time they held it'))),
          el('tbody', {}, receivers.map((r) => el('tr', { 'data-receiver': r.name },
            td(r.name, 'name'),
            td(r.procs ? count(r.procs) : '—', r.procs ? 'num' : 'num muted'),
            td(r.proc ? count(r.proc) : '—', r.proc ? 'num' : 'num muted'),
            estimateCell(r.e.gain, range(r.e.variance), r.estimated, r.few, 0, r),
            parts(r),
            pair(r, `${rate(r.e.crits, r.e.swings)} / ${rate(r.e.critsWithout, r.e.without)}`),
            pair(r, `${avg(r.e.critDamage, r.e.crits)} / ${avg(r.e.critDamageWithout, r.e.critsWithout)}`),
            pair(r, `${count(r.e.swings)} / ${count(r.e.without)}`),
            coverCell(coverList(r.coverage), r.held)))))));
    }

    if (s.casts.length) {
      const many = got.fights.length > 1;
      const casts = view.casts ? s.casts : s.casts.slice(0, CAST_ROWS);
      box.append(el('h4', {}, b.name ? `${b.name}'s casts` : 'Casts'), el('div', { class: 'ac-table-box' }, el('table', { class: 'ac-table sp-casts' },
        el('thead', {}, el('tr', {}, th('Time'), many ? th('Fight') : null, th('Into', 'num', 'Into the fight; a minus is before the pull'),
          th('Cast'), th('Reach known by', null, 'How the logs tell whom it reached'), th('Reached'), b.name ? th('', 'sp-go-col') : null)),
        el('tbody', {}, casts.map((c) => el('tr', {},
          td(clock(c.fight.start + c.at * 1000), 'muted'),
          many ? td(c.fight.label, 'muted sp-fight', c.fight.label) : null,
          td(into(c.at), 'num muted'),
          el('td', {}, spell(c.spell, c.spell)),
          td(REACH[c.how] ?? '', null, REACH_TITLE[c.how] ?? null),
          td(c.reached.length ? c.reached.join(', ') : 'no one else', `sp-names${c.reached.length ? '' : ' muted'}`,
            c.reached.join(', ') || null),
          b.name ? el('td', { class: 'sp-go-col' }, eventsLink(c, b.name)) : null))))));
      if (!view.casts && s.casts.length > CAST_ROWS) {
        box.append(el('button', { type: 'button', class: 'more', onclick: () => { view.casts = true; render(shown); } },
          `Show all ${count(s.casts.length)} casts`));
      }
    }
    return box;
  }

  // A raid dump's class next to a buffer's name.
  function classTag(got, name) {
    const cls = name ? got.players.get(name)?.cls : '';
    return cls ? el('span', { class: 'sp-class', title: `${cls}, from raid dump` }, cls) : null;
  }

  // A player's class: a raid dump's, else the spells' guess (classes.js), drawn again once worked out.
  function classOf(got, name) {
    const cls = got.players.get(name)?.cls;
    if (cls) return { name: cls, text: `${cls}, from raid dump`, dump: true };
    const pick = window.ForgeViews?.segments?.breakdown?.();
    const known = pick ? window.ForgeClasses?.of?.(pick) : null;
    if (!known) return null;
    if (known.result === undefined) {
      if (!waited.has(known)) {
        waited.add(known);
        known.promise.then(() => { if (shown === got && view.view === 'groups') render(shown); });
      }
      return null;
    }
    const guess = known.result.get(lower(name));
    return guess ? { name: guess.name, text: window.ForgeClasses.inferredText(guess), dump: !!guess.dump } : null;
  }

  function groupsView(got) {
    const parts = [];
    const groups = got.groups;
    const used = (got.overview?.dumps ?? []).filter((d) => !d.problem);
    const inferred = groups.some((g) => g.id && g.source === SOURCES[2]);
    const start = parse(got.overview?.start);
    parts.push(el('p', { class: 'hint sp-caveat' },
      'Each group\'s members (where each was longest in each fight), their damage, DPS, healing and deaths, and the exact damage ' +
      'of the procs its members\' buffs gave others and got from them. ',
      used.length ? `Groups from ${plural(used.length, 'raid dump')} (made at ${used.map((d) => clock(start + d.at * 1000)).join(', ')}) ` +
        'or from group messages are exact. ' : 'Groups from group messages are exact. ',
      inferred ? el('b', {}, 'Groups inferred from group buffs and heals are estimates. ') : null,
      used.length ? null : 'A raid dump (/outputfile raid in EverQuest) made during the raid gives every group exactly.'));
    const asks = window.ForgeDumps?.prompts?.(got.overview);
    if (asks) parts.push(el('div', { class: 'sp-asks' }, asks));
    if (!groups.some((g) => g.id)) {
      parts.push(el('p', { class: 'ac-loading' }, `No groups could be told for ${got.fights.length === 1 ? 'this fight' : 'these fights'}.`));
    }
    const rows = [];
    for (const g of groups) {
      // The players in no known group open as group -1.
      const id = g.id || -1;
      const on = view.group === id;
      const given = g.given.reduce((n, t) => n + t.proc, 0), received = g.received.reduce((n, t) => n + t.proc, 0);
      const names = g.members.map((m) => m.name).join(', ');
      rows.push(el('tr', { class: `sp-group${on ? ' on' : ''}`, 'data-group': String(g.id) },
        el('td', { class: 'name strong' }, el('button', { type: 'button', class: 'ac-link', 'aria-expanded': on ? 'true' : 'false',
          onclick: () => go({ view: 'groups', group: on ? 0 : id }) }, `${on ? '▾' : '▸'} ${g.name}`)),
        td(names, 'sp-names', names),
        td(count(g.damage), 'num'), td(count(got.seconds ? g.damage / got.seconds : 0), 'num'), td(count(g.healing), 'num'),
        td(count(g.deaths), g.deaths ? 'num' : 'num muted'),
        td(given ? count(given) : '—', given ? 'num' : 'num muted'), td(received ? count(received) : '—', received ? 'num' : 'num muted'),
        g.id ? td(SOURCE_LABEL[g.source] ?? g.source, g.source === SOURCES[2] ? 'sp-inferred' : 'sp-exact', SOURCE_TITLE[g.source])
          : td('—', 'muted', 'Players no raid dump, group message, group buff or group heal placed in a group')));
      if (on) rows.push(el('tr', { class: 'sp-detail-row' }, el('td', { colspan: '9' }, groupDetail(got, g))));
    }
    parts.push(el('div', { class: 'ac-table-box' }, el('table', { class: 'ac-table sp-groups' },
      el('thead', {}, el('tr', {}, th('Group'), th('Members'), th('Damage', 'num'), th('DPS', 'num', 'Over the picked fights\' time'),
        th('Healing', 'num'), th('Deaths', 'num'),
        th('Procs given', 'num', 'Exact: the damage of the procs its members\' buffs added to others\' hits'),
        th('Procs received', 'num', 'Exact: the damage of the procs others\' buffs added to its members\' hits'),
        th('Known from', null, 'How its members are known; an inferred group is an estimate'))),
      el('tbody', {}, rows))));
    return parts;
  }

  function groupDetail(got, g) {
    const box = el('div', { class: 'sp-detail' });
    const many = got.fights.length > 1;
    box.append(el('div', { class: 'ac-table-box' }, el('table', { class: 'ac-table sp-members' },
      el('thead', {}, el('tr', {}, th('Member'), th('Class'), th('Damage', 'num'), th('DPS', 'num'), th('Healing', 'num'),
        th('Deaths', 'num'), many ? th('Fights', 'num', 'The picked fights they were in this group for') : null)),
      el('tbody', {}, g.members.map((m) => {
        const c = classOf(got, m.name);
        return el('tr', { 'data-member': m.name },
          td(m.name, 'name'),
          c ? td(c.name, c.dump ? null : 'muted', c.text) : td('—', 'muted'),
          td(count(m.damage), 'num'), td(count(got.seconds ? m.damage / got.seconds : 0), 'num'), td(count(m.healing), 'num'),
          td(count(m.deaths), m.deaths ? 'num' : 'num muted'), many ? td(`${count(m.fights)} of ${count(got.fights.length)}`, 'num muted') : null);
      })))));
    const what = (t) => [t.proc ? `${count(t.proc)} from ${plural(t.procs, 'proc')}` : null,
      !t.estimated ? null : clearGain(t.gain, range(t.variance)) ? `${estimateText(t.gain, range(t.variance))} estimated` : UNCLEAR]
      .filter(Boolean).join(', ');
    const received = g.received.filter((t) => what(t)).slice(0, LIST_ROWS).map((t) =>
      el('li', {}, spell(t.key), t.buffer ? ` from ${t.buffer}` : ' (giver not known)', `: ${what(t)}`));
    const given = g.given.filter((t) => what(t)).slice(0, LIST_ROWS).map((t) => el('li', {}, `${t.buffer}'s `, spell(t.key), `: ${what(t)}`));
    if (received.length) box.append(el('h4', {}, 'Support its members got'), el('ul', { class: 'sp-list' }, received));
    if (given.length) box.append(el('h4', {}, 'Support its members gave'), el('ul', { class: 'sp-list' }, given));
    if (received.length || given.length) {
      box.append(el('p', { class: 'hint' }, 'Estimates of buffs held at the same time overlap, so they aren\'t added up.'));
    }
    if (g.changes.length) {
      box.append(el('h4', {}, 'Changes in these fights'), el('ul', { class: 'sp-list' }, g.changes.slice(0, CHANGE_ROWS).map((c) =>
        el('li', {}, `${clock(c.at)} `, el('b', {}, c.name), c.joined ? ' joined' : ' left',
          el('span', { class: 'muted' }, ` (${c.source === SOURCES[2] ? 'inferred, an estimate' : SOURCE_LABEL[c.source] ?? c.source})`)))));
    }
    return box;
  }

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { support: { show, clear, current: () => last,
    // The estimate rule, for the end-to-end checks.
    estimateText: (gain, variance) => estimateText(gain, range(variance)) } });
})();
