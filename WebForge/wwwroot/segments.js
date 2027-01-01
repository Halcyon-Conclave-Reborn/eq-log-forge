// EQ Log Forge page: the segment picker (pinned at the top of the report, tabs.js) and its Summary (#summary-view) and
// Compare logs (#compare-view), in the manner of a Warcraft Logs
// report. The picker cuts the merged raid into the game's raids (everything fought in each raid instance, in attempts
// ended by a kill, a wipe or a reset; a raid known by its boss, in that boss's attempts) and trash, named mobs outside
// the game's raids included, and every fight into the mobs fought in it. Attempts are the engine's best guess, so any
// fight can be picked. Whatever is ticked is summed up below: the total time, then one bar per
// player for damage done, healing and damage taken (amount, share, per second over the picked time) and the deaths.
// The engine sends the pieces once (Core/RaidSegments.cs through Bridge.Segments.cs, or a shared raid's segments.json);
// they don't overlap, so every figure here is a sum, on the merge page and on a shared raid page alike. The Fights list
// and the timeline follow the pick through the 'forge:select-segments' event, and a single whole fight (or everything)
// is also announced as 'forge:select-range'.
// The bar says what's picked in words, with Previous, Next (or ← and →) and Whole raid, over a strip of the night's
// fights in order: each boss fight by name, the trash between them as a dot per fight. A click shows just that fight,
// Ctrl-click adds it; the quick picks and the tick-box list open below the strip.
// Each pet is counted in its owner's bar, which opens onto the pet's, unless "Show pets separately" is ticked, and pets'
// deaths are left out unless "Show pet deaths" is (pets.js); Compare logs keeps every actor's own row.
(function () {
  'use strict';

  // The Windows app's log colors, as in fights.js.
  const PALETTE = ['#62e8c2', '#87cefa', '#e69f00', '#cc79a7', '#f0e442', '#d55e00', '#56b4e9'];
  const PANEL_ROWS = 15;
  const TABLE_ROWS = 40;
  // Where the amounts start in a row (RaidSegments): hits are [actor, target, union, uncertain, lag, doubt, seen...],
  // healing rows [healer, union, uncertain, lag, doubt, seen...]; deaths [seconds into the fight, who, killer, mob].
  const HIT = 2, HEAL = 1;
  const PANELS = [
    { key: 'dealt', name: 'Damage Done', rate: 'DPS', who: 'Actor' },
    { key: 'healing', name: 'Healing', rate: 'HPS', who: 'Healer' },
    { key: 'taken', name: 'Damage Taken', rate: 'DTPS', who: 'Target' }
  ];

  // ---------- Formatting (times are 'yyyy-MM-dd HH:mm:ss' on the reference clock) ----------

  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const plus = (n) => n > 0 ? `+${count(n)}` : count(n);
  const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
  const compact = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M`
    : n >= 1e4 ? `${(n / 1e3).toFixed(1)}K` : count(n);
  const share = (part, whole) => whole > 0 ? `${(part / whole * 100).toFixed(1)}%` : '—';
  const time = (stamp) => stamp.slice(11);
  const hm = (stamp) => stamp.slice(11, 16);
  const clock = (from, to) => `${hm(from)}–${hm(to)}`;
  const duration = (s) => s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${pad(s % 60)}s`
    : `${Math.floor(s / 3600)}h ${pad(Math.floor(s / 60) % 60)}m`;
  const parse = (stamp) => {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(stamp);
    return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  };
  const stamp = (ms) => {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
      `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  };

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  // A bar's length, as a share of its track (CSSOM, which the page's Content-Security-Policy allows).
  function bar(className, part, tint) {
    const node = el('span', { class: className, 'aria-hidden': 'true' }, el('i'));
    node.style.setProperty('--w', `${Math.max(0, Math.min(1, part || 0)) * 100}%`);
    if (tint) node.style.setProperty('--c', tint);
    return node;
  }

  function dot(index) {
    const node = el('span', { class: 'dot', 'aria-hidden': 'true' });
    node.style.setProperty('--c', PALETTE[index % PALETTE.length]);
    return node;
  }

  // ---------- State ----------

  let call = null;
  let token = 0;       // bumps with every show and clear, so an older raid's answer is dropped
  let root = null;
  let seg = null;      // the engine's SegmentView
  let model = null;    // its leaves (a fight's mob), fights and tree
  let picked = null;   // Uint8Array, 1 for each picked leaf
  let latest = null;   // the pick's sums
  let drawn = [];      // the tree rows drawn so far
  let announced = false;
  let ready = false;   // the picker has loaded, or found nothing to load ('forge:segments-ready')
  let pending = null;  // a pick asked for (set()) before the picker loaded
  let reports = [];    // #summary-view and #compare-view
  const parts = {};
  // open: the owners' rows opened onto their pets, by panel and lower-case name.
  const view = { metric: 'dealt', sorts: {}, mobs: false, more: {}, tree: null, open: new Set() };
  const pets = () => window.ForgeViews.pets;

  async function show(engineCall, container) {
    clear();
    call = engineCall;
    root = container;
    reports = ['summary-view', 'compare-view'].map((id) => document.getElementById(id));
    const mine = ++token;
    let data;
    try {
      data = await call('segments', {});
    } catch (error) {
      if (mine !== token || error?.cancelled) return;
      root.hidden = false;
      root.replaceChildren(el('p', { class: 'notice error' }, `The fight picker couldn't be loaded: ${error.message || error}`));
      signal(false);
      return;
    }
    if (mine !== token) return;
    // A raid page built before the picker has no segments; the Fights list works as before.
    if (!data?.fights?.length) {
      signal(false);
      return;
    }
    seg = normalize(data);
    model = build(seg);
    picked = new Uint8Array(model.leaves.length).fill(1);
    if (pending !== null) apply(pending);
    pending = null;
    root.hidden = false;
    render();
    if (!latest.all) tell();
    signal(true);
  }

  function signal(ok) {
    ready = true;
    document.dispatchEvent(new CustomEvent('forge:segments-ready', { detail: { ok } }));
  }

  function clear() {
    token++;
    ready = false;
    if (announced) {
      announced = false;
      document.dispatchEvent(new CustomEvent('forge:select-segments', { detail: { ranges: [], fights: [], all: true, source: 'segments' } }));
    }
    seg = model = picked = latest = null;
    drawn = [];
    Object.assign(view, { metric: 'dealt', sorts: {}, mobs: false, more: {}, tree: null, open: new Set() });
    for (const node of [root, ...reports]) {
      if (!node) continue;
      node.hidden = true;
      node.replaceChildren();
    }
    root = null;
    reports = [];
  }

  // ---------- The pick in the address (tabs.js) ----------

  // The pick as text: fight numbers joined by '_', runs as 'a-b', part of a fight as 'fight.mob.mob' (its mobs counted
  // from 0); '' for everything and 'none' for nothing.
  function get() {
    if (!model) return pending ?? '';
    if (picked.every(Boolean)) return '';
    const parts = [];
    let run = null;
    const close = () => { if (run) parts.push(run.from === run.to ? `${run.from}` : `${run.from}-${run.to}`); run = null; };
    for (const fight of model.fights) {
      const on = fight.leaves.filter((i) => picked[i]);
      if (on.length && on.length === fight.leaves.length) {
        if (run && run.to === fight.number - 1) run.to = fight.number;
        else { close(); run = { from: fight.number, to: fight.number }; }
        continue;
      }
      if (on.length === 0 && fight.leaves.length === 0) continue;
      close();
      if (on.length) parts.push([fight.number, ...fight.leaves.flatMap((leaf, m) => picked[leaf] ? [m] : [])].join('.'));
    }
    close();
    return parts.length ? parts.join('_') : 'none';
  }

  function apply(text) {
    const all = !text;
    picked.fill(all ? 1 : 0);
    if (all || text === 'none') return;
    const byNumber = new Map(model.fights.map((f) => [f.number, f]));
    for (const part of String(text).split('_')) {
      const range = /^(\d+)-(\d+)$/.exec(part);
      if (range) {
        for (let n = +range[1]; n <= +range[2]; n++) for (const leaf of byNumber.get(n)?.leaves ?? []) picked[leaf] = 1;
        continue;
      }
      const [number, ...mobs] = part.split('.').map(Number);
      const fight = byNumber.get(number);
      if (!fight) continue;
      if (mobs.length === 0) for (const leaf of fight.leaves) picked[leaf] = 1;
      else for (const m of mobs) if (fight.leaves[m] !== undefined) picked[fight.leaves[m]] = 1;
    }
  }

  // Picks what the text names (as get() writes it). Before the picker has loaded, the pick waits for it.
  function set(text) {
    if (!model) {
      pending = text ?? '';
      return;
    }
    if ((text ?? '') === get()) return;
    apply(text ?? '');
    update(true);
  }

  // Encounters chose a boss: pick the fights its stretch touches.
  document.addEventListener('forge:select-range', (event) => {
    const { start, end, source } = event.detail ?? {};
    if (!model || source !== 'encounters' || typeof start !== 'string' || typeof end !== 'string') return;
    const leaves = model.fights.filter((f) => f.start <= end && f.end >= start).flatMap((f) => f.leaves);
    if (leaves.length === 0) return;
    picked.fill(0);
    for (const i of leaves) picked[i] = 1;
    update(true, false);
  });

  // ---------- The pieces ----------

  const OUTCOMES = {
    killed: { mark: '✓', name: 'Killed' },
    wipe: { mark: '✕', name: 'Wipe' },
    reset: { mark: '↺', name: 'Reset' },
    stopped: { mark: '–', name: 'Stopped' }
  };
  const names = (list) => list.length <= 2 ? list.join(', ') : `${list[0]}, ${list[1]} + ${list.length - 2} more`;
  // How a fight ended, as the bar says it ("Al`Kabor — kill"), and a mark's tooltip.
  const WORDS = { killed: 'kill', wipe: 'wipe', reset: 'reset', stopped: 'not killed' };
  const ended = (f) => f.outcome === 'killed' ? `${(f.bosses?.length ? f.bosses : [f.label]).join(', ')} died`
    : f.outcome === 'wipe' ? 'The raid wiped' : f.outcome === 'stopped' ? `${f.label} lived` : f.outcome === 'reset' ? 'Reset' : null;

  // A named mob fought outside the game's raids is trash (RaidEncounters). Raid pages built before that have it as an
  // encounter of its own (no raid instance, no raid): its fights go back to trash and its deaths stop being boss kills, as a
  // rebuild would have them. Nothing fought or counted changes, so every figure and address stays the same.
  function normalize(data) {
    const named = new Set(data.encounters.flatMap((e, i) => !e.instance && !e.raid ? [i] : []));
    if (!named.size) return data;
    const lower = (name) => name.toLowerCase();
    const at = [];
    let kept = 0;
    data.encounters.forEach((_, i) => at.push(named.has(i) ? -1 : kept++));
    const encounters = data.encounters.filter((_, i) => !named.has(i));
    // A name a raid's encounter also has, or killed in one, stays a boss everywhere, as Core counts it.
    const bosses = new Set([...encounters.map((e) => e.name), ...encounters.flatMap((e) => e.attempts.flatMap((a) => a.killed ?? [])),
      ...data.fights.filter((f) => f.encounter >= 0 && !named.has(f.encounter)).flatMap((f) => f.bosses ?? [])].map(lower));
    const trash = new Set([...named].map((i) => lower(data.encounters[i].name)).filter((n) => !bosses.has(n)));
    const fights = data.fights.map((f) => {
      const fight = { ...f, encounter: f.encounter < 0 ? f.encounter : at[f.encounter], attempt: named.has(f.encounter) ? 0 : f.attempt };
      const left = f.bosses?.filter((b) => !trash.has(lower(b)));
      if (left?.length) fight.bosses = left;
      else delete fight.bosses;
      return fight;
    });
    return { ...data, encounters, fights };
  }

  // The tree: the game's raids (everything fought in each raid instance, in attempts, then fights, then mobs; a raid known
  // by its boss, in that boss's attempts and pulls), and the trash fights, named mobs outside raids included, grouped by
  // raid or zone. A level with a single child shows that child's contents, so a one-pull kill opens straight onto its mobs.
  function build(seg) {
    const index = new Map();
    seg.actors.forEach((name, i) => { if (!index.has(name.toLowerCase())) index.set(name.toLowerCase(), i); });
    const sum = (list, f) => list.reduce((total, x) => total + f(x), 0);
    const leaves = [];
    const fights = seg.fights.map((f) => {
      const fight = { ...f, from: parse(f.start), to: parse(f.end), leaves: [], damage: 0 };
      for (const mob of f.mobs) {
        const actor = mob.name == null ? -1 : index.get(mob.name.toLowerCase()) ?? -1;
        let taken = 0;
        for (const h of mob.hits) if (h[1] === actor) taken += h[HIT];
        fight.leaves.push(leaves.length);
        fight.damage += taken;
        leaves.push({ fight, mob, actor, taken, from: parse(mob.start), to: parse(mob.end) });
      }
      // Its mobs, the most damaged first.
      const named = f.mobs.map((m) => m.name).filter(Boolean);
      fight.quiet = named.length === 0;
      fight.mobList = named.length ? names(named) : f.mobs.some((m) => m.hits.length) ? 'Unnamed damage' : 'No damage (healing only)';
      return fight;
    });
    // One name per fight, the same in the bar, the graphs and the deaths: the bosses that died in it, else the boss of a
    // raid known by its boss (an encounter outside a raid instance), else a boss killed that night that was fought here and
    // lived (a pull of it), else the most damaged mob. Those are the boss fights; the rest is trash.
    const slain = new Set(fights.flatMap((f) => f.bosses ?? []).map((b) => b.toLowerCase()));
    for (const fight of fights) {
      const encounter = seg.encounters[fight.encounter];
      const open = encounter && !encounter.instance ? encounter : null;
      const attempt = open?.attempts[fight.attempt - 1];
      const pulled = fight.bosses?.length ? [] : [...new Set(fight.mobs.map((m) => m.name).filter((n) => n && slain.has(n.toLowerCase())))];
      fight.label = fight.bosses?.length ? names(fight.bosses) : open ? open.name : pulled.length ? names(pulled)
        : fight.quiet ? fight.mobList : fight.mobs.find((m) => m.name).name;
      fight.boss = !!(fight.bosses?.length || fight.wipe || open || pulled.length);
      fight.outcome = fight.bosses?.length ? 'killed' : fight.wipe ? 'wipe'
        : open ? (attempt?.fights.at(-1) === fight.number ? attempt.outcome : null) : pulled.length ? 'stopped' : null;
    }
    // The names the Summary leaves out unless asked: every mob, and the blank caster of an unnamed tick.
    const mobs = new Set(leaves.map((l) => l.actor).filter((i) => i >= 0));
    if (index.has('')) mobs.add(index.get(''));
    const span = (list) => ({ leaves: list.flatMap((n) => n.leaves), seconds: sum(list, (n) => n.seconds), damage: sum(list, (n) => n.damage) });

    const mobNode = (i) => {
      const leaf = leaves[i];
      const died = leaf.mob.name && leaf.fight.kills?.some((k) => k.toLowerCase() === leaf.mob.name.toLowerCase());
      return { kind: 'mob', key: `mob/${i}`, label: leaf.mob.name ?? 'Other damage', quiet: !leaf.mob.name,
        mark: died ? 'killed' : null, markTitle: died ? `Died in this fight` : null,
        title: leaf.mob.name ? null : 'Damage with no mob on either side, such as a damage over time whose caster the log didn\'t name',
        leaves: [i], start: leaf.mob.start, seconds: leaf.mob.seconds, damage: leaf.taken };
    };
    const fightNode = (fight) => {
      const named = !fight.quiet;
      return { kind: 'fight', key: `fight/${fight.number}`, label: fight.mobList, number: fight.number, fight, leaves: fight.leaves,
        start: fight.start, seconds: fight.seconds, damage: fight.damage, quiet: !named,
        mark: fight.outcome, markTitle: ended(fight),
        sub: fight.died ? `${fight.died}/${fight.players} died` : null,
        title: named ? null : 'Nothing was damaged in this fight; picking it counts its healing',
        children: named ? () => fight.leaves.map(mobNode) : null };
    };
    // Fights where no named mob was hurt (healing between pulls, a stray tick) go last, folded together, when there are
    // others to pick from.
    const fold = (nodes, key) => {
      const quiet = nodes.filter((n) => n.quiet);
      if (quiet.length < 2 || quiet.length === nodes.length) return nodes;
      return [...nodes.filter((n) => !n.quiet), { kind: 'quiet', key: `${key}/quiet`, label: plural(quiet.length, 'quiet fight'),
        quiet: true, title: 'Fights where no named mob was damaged, such as healing between pulls', ...span(quiet),
        children: () => quiet }];
    };
    const attemptNode = (at, attempt, n) => {
      const list = attempt.fights.map((number) => fights[number - 1]);
      const only = list.length === 1 ? fightNode(list[0]) : null;
      const key = `encounter/${at}/${n}`;
      return { kind: 'attempt', key, label: attempt.label, number: n, start: list[0].start,
        mark: attempt.outcome, markTitle: OUTCOMES[attempt.outcome]?.name, ...span(list),
        sub: only ? only.sub : plural(list.length, 'fight'),
        children: only ? only.children : () => fold(list.map(fightNode), key) };
    };
    const encounters = seg.encounters.map((e, at) => {
      const attempts = e.attempts.map((a, n) => attemptNode(at, a, n + 1));
      const single = attempts.length === 1 ? attempts[0] : null;
      const killed = [...new Set(e.attempts.flatMap((a) => a.killed ?? []))];
      const many = sum(e.attempts, (a) => a.fights.length);
      // A raid instance's attempts end at each of its boss kills, so it's counted in fights; a raid's boss outside one in
      // attempts.
      const sub = single ? single.label : e.instance ? plural(many, 'fight') + (killed.length ? ` · ${names(killed)} killed` : '')
        : `${plural(attempts.length, 'attempt')}` + (killed.length ? ` · ${names(killed)} killed` : ' · not killed');
      return { kind: 'encounter', key: `encounter/${at}`, label: e.name, encounter: e, attempts, killed, fights: many,
        start: attempts[0].start, sub, mark: single?.mark, markTitle: single?.markTitle, ...span(attempts),
        open: seg.encounters.length <= 3, children: single ? single.children : () => attempts };
    });
    const trash = fights.filter((f) => f.encounter < 0).map(fightNode);
    // Grouped by the game's raid, else the zone, in order of first appearance; open when there are only a few.
    const groups = (rootKey, nodes, place, what) => {
      const map = new Map();
      for (const node of nodes) {
        const key = place(node) ?? '';
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(node);
      }
      return [...map].map(([name, list], i) => ({ kind: 'group', key: `${rootKey}/${i}`,
        label: name ? window.ForgeZones?.short(name) ?? name : 'Zone not recorded', full: name || null,
        sub: plural(list.length, ...what), ...span(list), open: map.size <= 4, children: () => fold(list, `${rootKey}/${i}`) }));
    };
    const root = (key, label, children, sub, title) =>
      ({ kind: 'root', key, label, sub, title, ...span(children), open: true, children: () => children });
    // A raid known by its boss (an old raid with no instance of its own) goes with the rest, by when it was first fought.
    const raids = [...encounters].sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
    const roots = [
      raids.length ? root('raids', 'Raids', raids, `${plural(raids.length, 'raid')} · ${plural(sum(raids, (n) => n.fights), 'fight')}`,
        'The game\'s raids: everything fought in each raid instance, in attempts that end at a boss kill, a wipe or a reset, ' +
        'and the pulls of a raid\'s boss outside one') : null,
      trash.length ? root('trash', 'Trash outside raids', groups('trash', trash, (n) => n.fight.raid ?? n.fight.zone, ['fight']),
        plural(trash.length, 'fight'), 'Everything else fought outside a raid instance, named mobs outside the game\'s raids included') : null
    ].filter(Boolean);
    const all = leaves.map((_, i) => i);
    const chips = [
      { key: 'all', label: 'Whole raid', leaves: all, title: 'Every fight of the night' },
      ...(roots.length > 1 ? roots.map((r) => ({ key: r.key, label: r.label, leaves: r.leaves, title: r.title })) : []),
      { key: 'kills', label: 'Boss kills', leaves: fights.filter((f) => f.bosses).flatMap((f) => f.leaves),
        title: 'Only the fights a boss died in' }
    ];
    // The night in order, for the strip under the bar: each boss fight on its own, the fights between them as trash.
    const strip = [];
    for (const fight of fights) {
      if (fight.boss) strip.push({ kind: 'boss', fight, leaves: fight.leaves });
      else if (strip.at(-1)?.kind === 'trash') strip.at(-1).fights.push(fight);
      else strip.push({ kind: 'trash', fights: [fight] });
    }
    strip.forEach((item, i) => {
      if (item.kind !== 'trash') return;
      const before = strip[i - 1]?.fight.label, after = strip[i + 1]?.fight.label;
      item.key = `trash/${item.fights[0].number}`;
      item.leaves = item.fights.flatMap((f) => f.leaves);
      item.name = before && after ? (before === after ? `Trash between two ${before} fights` : `Trash between ${before} and ${after}`)
        : after ? `Trash before ${after}` : before ? `Trash after ${before}` : 'Trash';
    });
    // What Previous and Next step through: the boss fights and every fight a named mob was hurt in.
    const worth = fights.filter((f) => f.leaves.length && (f.boss || !f.quiet));
    const steps = worth.length ? worth : fights.filter((f) => f.leaves.length);
    return { leaves, fights, mobs, roots, encounters, chips, all, strip, steps };
  }

  // ---------- The picker ----------

  function render() {
    drawn = [];
    const chip = (c, ...content) => el('button', { type: 'button', class: 'seg-chip', 'data-chip': c.key, title: c.title,
      disabled: c.leaves.length === 0, onclick: () => choose(c.leaves) }, ...content);
    parts.tree = el('ul', { class: 'seg-tree', id: 'seg-tree', 'aria-label': 'Fights by raid and trash' }, drawChildren(model.roots, 0));
    parts.picked = el('div', { class: 'seg-picked', 'aria-live': 'polite' });
    parts.prev = el('button', { type: 'button', class: 'nav-prev', onclick: () => step(-1) }, '‹ Previous');
    parts.next = el('button', { type: 'button', class: 'nav-next', onclick: () => step(1) }, 'Next ›');
    parts.whole = el('button', { type: 'button', class: 'nav-whole', title: 'Show every fight of the night',
      onclick: () => { if (parts.whole.getAttribute('aria-disabled') !== 'true') choose(model.all); } }, 'Whole raid');
    parts.toggle = el('button', { type: 'button', class: 'seg-tree-toggle', 'aria-controls': 'seg-choose',
      onclick: () => expand(!treeShown()) });
    parts.groups = new Map();
    parts.strip = el('div', { class: 'nav-strip', role: 'group', 'aria-label': 'The fights in order' }, model.strip.map(stripItem));
    // As on Warcraft Logs: what's picked in words, the way to the fights either side and back to the whole raid, the night's
    // fights in order to click, and the quick picks and the whole list when asked for.
    parts.panel = el('div', { class: 'nav-panel', id: 'seg-choose' },
      el('p', { class: 'hint seg-hint' }, 'Click a fight in the strip to show just it, or Ctrl-click to add it. Here, tick raids, ' +
        'attempts, fights or single mobs, or press Only. Every tab follows. Attempts are a best guess: pick whatever fights you like.'),
      el('div', { class: 'seg-chips', role: 'group', 'aria-label': 'Quick picks' },
        model.chips.map((c) => chip(c, c.label)),
        model.encounters.length ? el('span', { class: 'seg-caption' }, 'By raid') : null,
        model.encounters.map((e) => chip({ key: e.key, leaves: e.leaves,
          title: `All ${plural(e.fights, 'fight')} of ${e.label}: ` + (e.killed.length ? `${names(e.killed)} killed` : 'nothing killed') },
        mark(e.killed.length ? 'killed' : e.attempts.at(-1).mark), e.label, el('span', { class: 'n' }, plural(e.fights, 'fight'))))),
      parts.tree);
    parts.head = el('div', { class: 'seg-head' },
      el('h3', {}, 'Showing'),
      parts.picked,
      el('div', { class: 'nav-buttons' }, parts.prev, parts.next, parts.whole, parts.toggle));
    root.replaceChildren(parts.head, parts.strip, parts.panel);
    expand(view.tree);
    update(false);
  }

  // A boss fight is a button with its name, how it ended and how long it took; the trash between two is a button for the
  // lot and a dot per fight, as wide as the fight was long.
  function stripItem(item) {
    const click = (leaves) => (event) => {
      if ((event.ctrlKey || event.metaKey || event.shiftKey) && latest && !latest.all && !latest.none) also(leaves);
      else choose(leaves);
    };
    if (item.kind === 'boss') {
      const f = item.fight;
      return el('button', { type: 'button', class: `nav-boss ${f.outcome ?? 'fought'}`, 'data-fight': f.number, 'aria-pressed': 'false',
        title: tip(f), disabled: f.leaves.length === 0, onclick: click(f.leaves) },
      f.outcome ? mark(f.outcome, ended(f)) : null,
      el('span', { class: 'nav-boss-name' }, f.label),
      el('span', { class: 'nav-boss-time' }, duration(f.seconds)));
    }
    const lot = el('button', { type: 'button', class: 'nav-trash-pick', 'aria-pressed': 'false', onclick: click(item.leaves),
      title: `${item.name}: ${plural(item.fights.length, 'fight')} (${item.fights.length === 1 ? 'fight' : 'fights'} ` +
        `${runs(item.fights.map((f) => f.number))})\nClick to show them, or Ctrl-click to add them to the pick` }, 'Trash');
    parts.groups.set(item, lot);
    return el('span', { class: 'nav-trash', 'data-group': item.key }, lot, item.fights.map((f) => {
      const pip = el('button', { type: 'button', class: `nav-dot${f.quiet ? ' quiet' : ''}`, 'data-fight': f.number,
        'aria-pressed': 'false', 'aria-label': `Fight ${f.number}: ${f.label}`, title: tip(f), disabled: f.leaves.length === 0,
        onclick: click(f.leaves) });
      pip.style.setProperty('--w', `${Math.round(Math.max(6, Math.min(24, 3 + Math.sqrt(f.seconds) * 0.75)))}px`);
      return pip;
    }));
  }

  // A fight's tooltip: its name and how it ended, its mobs, length, time, players and place.
  function tip(f) {
    return [`Fight ${f.number}: ${f.label}${f.outcome ? ` — ${WORDS[f.outcome]}` : ''}`,
      f.mobList !== f.label ? `Mobs: ${f.mobList}` : null,
      [duration(f.seconds), clock(f.start, f.end), f.players ? plural(f.players, 'player') + (f.died ? `, ${count(f.died)} died` : '') : null,
        f.raid ?? f.zone].filter(Boolean).join(' · '),
      'Click to show just this fight, or Ctrl-click to add it to the pick'].filter(Boolean).join('\n');
  }

  // Fight numbers in short: '2, 16, 27' or '7–20'.
  function runs(numbers) {
    const list = [];
    for (const n of numbers) {
      const last = list.at(-1);
      if (last && n === last[1] + 1) last[1] = n;
      else list.push([n, n]);
    }
    const text = list.map(([a, b]) => a === b ? `${a}` : `${a}–${b}`);
    return text.length <= 6 ? text.join(', ') : `${text.slice(0, 5).join(', ')} + ${text.length - 5} more`;
  }

  // The list is folded until the reader opens it ("Fight list"). Folded, the bar sticks to the top of the page; when the
  // picker pins there (tabs.js adds 'pinned' to the report) the list folds again, and opened there it hangs over the page,
  // taking its place in the page again if the page scrolls back up until the picker unpins.
  const pinned = () => !!root?.closest('.pinned');
  const treeShown = () => view.tree === true;
  function expand(on) {
    view.tree = on === true;
    if (!root || !parts.panel) return;
    const shown = treeShown();
    // Folded with something in it focused (Only or a quick pick from the keyboard, or the bar pinning), the list would take
    // the focus with it: it goes to the button that opens the list again.
    const refocus = !shown && parts.panel.contains(document.activeElement);
    root.classList.toggle('tree-open', shown);
    root.classList.toggle('tree-closed', !shown);
    parts.toggle.setAttribute('aria-expanded', shown ? 'true' : 'false');
    parts.toggle.textContent = shown ? 'Hide the list ▴' : 'Fight list ▾';
    if (refocus) parts.toggle.focus({ preventScroll: true });
    // Opened while the bar sticks to the top unpinned, the list opens where the bar belongs, up the page: scroll up to it.
    if (shown && !pinned()) {
      const top = (root.closest('.report-top') ?? root).getBoundingClientRect().top;
      if (top < 0) window.scrollBy(0, top);
    }
    reveal();
  }

  // The first picked fight in sight in the strip, when the strip scrolls sideways (pinned).
  function reveal() {
    const strip = parts.strip;
    const item = strip?.querySelector('[aria-pressed="true"], [aria-pressed="mixed"]');
    if (!item || strip.scrollWidth <= strip.clientWidth) return;
    const box = strip.getBoundingClientRect(), at = item.getBoundingClientRect();
    if (at.left < box.left || at.right > box.right) strip.scrollLeft += at.left - box.left - Math.min(box.width / 3, 160);
  }

  function mark(outcome, title) {
    const known = OUTCOMES[outcome];
    return el('span', { class: `seg-mark ${outcome}`, title: title ?? known?.name, 'aria-label': title ?? known?.name },
      known?.mark ?? '');
  }

  function drawChildren(nodes, depth) {
    const top = Math.max(1, ...nodes.map((n) => n.damage));
    return nodes.map((node) => drawNode(node, depth, top));
  }

  function drawNode(node, depth, top) {
    const box = el('input', { type: 'checkbox', disabled: node.leaves.length === 0, 'aria-label': node.label });
    box.addEventListener('change', () => pick(node.leaves, box.checked));
    const li = el('li', { class: `seg-node seg-${node.kind}`, 'data-key': node.key });
    let kids = null;
    let toggle;
    if (node.children) {
      kids = el('ul', { class: 'seg-kids', hidden: !node.open });
      toggle = el('button', { type: 'button', class: 'seg-toggle', 'aria-expanded': node.open ? 'true' : 'false',
        'aria-label': `What's in ${node.label}` });
      toggle.addEventListener('click', () => {
        node.open = !node.open;
        if (node.open && !kids.childElementCount) {
          kids.append(...drawChildren(node.children(), depth + 1));
          update(false);
        }
        kids.hidden = !node.open;
        toggle.setAttribute('aria-expanded', node.open ? 'true' : 'false');
      });
      if (node.open) kids.append(...drawChildren(node.children(), depth + 1));
    } else {
      toggle = el('span', { class: 'seg-toggle', 'aria-hidden': 'true' });
    }
    const meta = node.kind === 'root' || node.kind === 'group' || node.kind === 'quiet' ? duration(node.seconds)
      : `${time(node.start)} · ${duration(node.seconds)}`;
    const row = el('div', { class: `seg-row${node.quiet ? ' quiet' : ''}` },
      toggle,
      el('label', { class: 'seg-label', title: node.title },
        box,
        node.mark ? mark(node.mark, node.markTitle) : null,
        node.kind === 'attempt' ? el('span', { class: 'seg-num' }, `#${node.number}`)
          : node.kind === 'fight' ? el('span', { class: 'seg-num' }, `Fight ${node.number}`) : null,
        el('span', { class: 'seg-name', title: node.full ?? node.label }, node.label),
        node.sub ? el('span', { class: 'seg-sub' }, node.sub) : null),
      el('span', { class: 'seg-meta' }, meta),
      el('span', { class: 'seg-dmg', title: `${count(node.damage)} damage to the mobs` }, node.damage ? compact(node.damage) : '—'),
      node.leaves.length ? el('button', { type: 'button', class: 'seg-only', title: `Count only ${node.label}`,
        onclick: () => choose(node.leaves) }, 'Only') : el('span'),
      node.kind === 'root' ? null : bar('seg-share', node.damage / top));
    row.style.setProperty('--depth', depth);
    li.append(row);
    if (kids) li.append(kids);
    drawn.push({ node, box, row });
    return li;
  }

  // ---------- Picking ----------

  function pick(leaves, on) {
    for (const i of leaves) picked[i] = on ? 1 : 0;
    update(true);
  }

  function only(leaves) {
    picked.fill(0);
    for (const i of leaves) picked[i] = 1;
    update(true);
  }

  // A pick from the strip, a quick pick, Only, Previous or Next shows just it, and the list folds out of the way. Folded
  // in the page, the list takes its length with it: back up to the top of the report, where the pick shows, if it's gone.
  function choose(leaves) {
    only(leaves);
    if (!treeShown()) return;
    const inPage = !pinned();
    expand(false);
    const top = root.closest('.report')?.getBoundingClientRect().top ?? 0;
    if (inPage && top < 0) window.scrollBy(0, top);
  }

  // Ctrl-click: the fight joins the pick, or leaves it when it was in it whole.
  function also(leaves) {
    const on = leaves.every((i) => picked[i]);
    for (const i of leaves) picked[i] = on ? 0 : 1;
    update(true);
  }

  // The fight either side of the pick, for Previous and Next: from the whole raid (or nothing), the first or the last.
  function neighbour(offset) {
    const steps = model?.steps ?? [];
    if (!latest || latest.all || latest.none) return (offset > 0 ? steps[0] : steps.at(-1)) ?? null;
    const first = latest.fights[0].number, last = latest.fights.at(-1).number;
    return (offset > 0 ? steps.find((f) => f.number > last) : steps.findLast((f) => f.number < first)) ?? null;
  }

  function step(offset) {
    const f = neighbour(offset);
    if (f) choose(f.leaves);
  }

  // ← and → step through the fights while the reader is on the bar (its line, its buttons and the strip): something in it
  // focused (Tab, or a click on one of its buttons) or, with nothing focused, the last click in it. Anywhere else they do
  // what they always do: scroll a table, move between the report's tabs, type. On the bar too where they already scroll
  // something: the strip when, pinned, it's a row wider than the screen, or the page when it's wider than the window.
  // The element that counts is the one the browser scrolls from: the focused one, else the last one pressed (the line itself
  // for a press on its words, which every pick redraws).
  let pressed = null;
  document.addEventListener('pointerdown', (event) => {
    pressed = parts.picked?.contains(event.target) ? parts.picked : event.target;
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (!model || !root || root.hidden || !root.offsetParent || !parts.head) return;
    if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (document.querySelector('dialog[open]')) return;
    const page = event.target === document.body || event.target === document.documentElement || !(event.target instanceof Element);
    const at = page ? (pressed?.isConnected ? pressed : null) : event.target;
    if (!at || !(parts.head.contains(at) || parts.strip.contains(at)) || sideways(at)) return;
    const f = neighbour(event.key === 'ArrowRight' ? 1 : -1);
    if (!f) return;
    event.preventDefault();
    choose(f.leaves);
  });

  // Whether ← and → already scroll something from here: a box around it that scrolls sideways, or the page.
  function sideways(node) {
    for (let n = node; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const x = getComputedStyle(n).overflowX;
      if ((x === 'auto' || x === 'scroll') && n.scrollWidth > n.clientWidth + 1) return true;
    }
    const x = [document.documentElement, document.body].map((n) => getComputedStyle(n).overflowX).find((v) => v !== 'visible');
    const page = document.scrollingElement ?? document.documentElement;
    return x !== 'hidden' && x !== 'clip' && page.scrollWidth > page.clientWidth + 1;
  }

  function update(announce, range = true) {
    for (const { node, box, row } of drawn) {
      let on = 0;
      for (const i of node.leaves) on += picked[i];
      box.checked = on > 0 && on === node.leaves.length;
      box.indeterminate = on > 0 && on < node.leaves.length;
      row.classList.toggle('off', on === 0);
    }
    const total = picked.reduce((n, p) => n + p, 0);
    for (const button of root.querySelectorAll('.seg-chip')) {
      const chip = model.chips.find((c) => c.key === button.dataset.chip) ?? model.encounters.find((e) => e.key === button.dataset.chip);
      const exact = chip.leaves.length > 0 && chip.leaves.length === total && chip.leaves.every((i) => picked[i]);
      button.setAttribute('aria-pressed', exact ? 'true' : 'false');
    }
    if (!announce && latest) return;
    latest = totals();
    view.more = {};
    const t = latest;
    const pressed = root.querySelector('.seg-chip[aria-pressed="true"]')?.dataset.chip;
    const chosen = pressed && pressed !== 'all' ? [...model.chips, ...model.encounters].find((c) => c.key === pressed) : null;
    parts.picked.replaceChildren(...describe(t, chosen, total));
    drawNav(t);
    drawReport();
    if (announce) tell(range);
    // The Deaths tab (deaths.js) lists the pick's deaths, the first pick included.
    document.dispatchEvent(new CustomEvent('forge:segments-pick'));
  }

  // What's picked, in words, as Warcraft Logs names its fight: one fight as "Al`Kabor — kill · 4m 32s · 18 players" over
  // "Fight 16 of 30 · Plane of Mischief · 17:01–17:05 · 2 died"; the whole raid, part of a fight, a stretch of trash, a
  // quick pick or any other fights with their numbers, boss kills and time.
  function describe(t, chosen, total) {
    const all = model.fights.length;
    const line = ({ outcome = null, markTitle, name, facts = [], sub, tip: tipText = null, full = null }) => [
      outcome ? mark(outcome, markTitle) : null,
      el('div', { class: 'nav-text', title: tipText },
        el('div', { class: 'nav-title' }, el('b', { class: 'nav-name' }, name), facts),
        el('div', { class: 'nav-sub', title: full }, sub.filter(Boolean).join(' · ')))].filter(Boolean);
    // Where a fight was: its raid, else its zone as shown (a guild hall's address as "Guild Hall", zones.js), whose full
    // name the line shows on hover.
    const place = (f) => f.raid ?? (f.zone ? window.ForgeZones?.short(f.zone) ?? f.zone : null);
    const full = (f) => !f.raid && f.zone && place(f) !== f.zone ? f.zone : null;
    if (t.none) return line({ name: 'Nothing picked', sub: ['Pick a fight below, or Whole raid to see everything'] });
    const kills = (list) => list.filter((f) => f.bosses?.length).length;
    if (t.all) {
      const k = kills(model.fights), w = model.fights.filter((f) => f.wipe).length;
      return line({ name: 'Whole raid', sub: [plural(all, 'fight'), k ? plural(k, 'boss kill') : null, w ? plural(w, 'wipe') : null,
        `${duration(t.seconds)} of fighting`, clock(model.fights[0].start, model.fights.at(-1).end)] });
    }
    if (t.fights.length === 1) {
      const f = t.fights[0];
      const on = f.leaves.filter((i) => picked[i]);
      if (on.length === f.leaves.length) {
        return line({ outcome: f.outcome, markTitle: ended(f), name: f.label,
          facts: [f.outcome ? ' — ' : null, f.outcome ? el('span', { class: `nav-word ${f.outcome}` }, WORDS[f.outcome]) : null,
            ` · ${duration(f.seconds)}`, f.players ? ` · ${plural(f.players, 'player')}` : null],
          sub: [`Fight ${f.number} of ${all}`, place(f), clock(f.start, f.end), f.died ? `${count(f.died)} died` : null],
          tip: f.mobList !== f.label ? `Mobs: ${f.mobList}` : null, full: full(f) });
      }
      return line({ name: names(on.map((i) => model.leaves[i].mob.name ?? 'Other damage')), facts: [` · ${duration(t.seconds)}`],
        sub: [`${count(on.length)} of ${plural(f.leaves.length, 'mob')} in fight ${f.number} of ${all}: ${f.label}`, place(f),
          clock(t.ranges[0].start, t.ranges.at(-1).end)], full: full(f) });
    }
    const numbers = t.fights.map((f) => f.number);
    const k = kills(t.fights);
    const sub = [`fights ${runs(numbers)}`, k ? plural(k, 'boss kill') : null, `${duration(t.seconds)} of fighting`,
      clock(t.ranges[0].start, t.ranges.at(-1).end)];
    const tipText = t.fights.slice(0, 12).map((f) => `Fight ${f.number}: ${f.label}`).join('\n') +
      (t.fights.length > 12 ? `\n… and ${t.fights.length - 12} more` : '');
    const stretch = model.strip.find((s) => s.kind === 'trash' && s.leaves.length === total && s.leaves.every((i) => picked[i]));
    if (stretch) return line({ name: stretch.name, sub, tip: tipText });
    if (chosen) {
      const outcome = chosen.kind === 'encounter' ? (chosen.killed.length ? 'killed' : chosen.attempts.at(-1).mark) : null;
      return line({ outcome, name: chosen.label, sub, tip: tipText });
    }
    return line({ name: `${plural(t.fights.length, 'fight')}: ${names([...new Set(t.fights.map((f) => f.label))])}`, sub, tip: tipText });
  }

  // The strip and the buttons follow the pick: the fights in it pressed (dashed when only some of its mobs are), Previous
  // and Next naming the fight they go to, Whole raid off when that's what's shown. Off, a button keeps the focus (a
  // disabled one would drop it to the page) and a click on it does nothing.
  function drawNav(t) {
    const before = neighbour(-1), after = neighbour(1);
    const say = (f, word, key) => f ? `${word}: fight ${f.number}, ${f.label} (or press ${key})` : `No ${word.toLowerCase()} fight`;
    parts.prev.setAttribute('aria-disabled', String(!before));
    parts.prev.title = say(before, 'Previous', '←');
    parts.next.setAttribute('aria-disabled', String(!after));
    parts.next.title = say(after, 'Next', '→');
    parts.whole.setAttribute('aria-disabled', String(!!t.all));
    for (const item of parts.strip.querySelectorAll('[data-fight]')) {
      const f = model.fights[item.dataset.fight - 1];
      const on = f.leaves.filter((i) => picked[i]).length;
      item.setAttribute('aria-pressed', t.all || on === 0 ? 'false' : on === f.leaves.length ? 'true' : 'mixed');
    }
    for (const [group, button] of parts.groups) {
      button.setAttribute('aria-pressed', !t.all && group.leaves.length > 0 && group.leaves.every((i) => picked[i]) ? 'true' : 'false');
    }
    reveal();
  }

  // The pick's sums. A fight counts whole when all its mobs are picked, else from each picked mob's first damage to its
  // last. Healing counts for every fight with something picked; a death when its mob is, or the fight if it has none.
  function totals() {
    const logs = seg.logs.length;
    const dealt = new Map(), taken = new Map(), healing = new Map();
    const add = (map, who, row, at) => {
      let a = map.get(who);
      if (!a) map.set(who, a = { actor: who, union: 0, uncertain: 0, lag: 0, doubt: 0, seen: new Array(logs).fill(0) });
      a.union += row[at];
      a.uncertain += row[at + 1];
      a.lag += row[at + 2];
      a.doubt += row[at + 3];
      for (let i = 0; i < logs; i++) a.seen[i] += row[at + 4 + i];
    };
    const fights = [];
    const stretches = [];
    const deaths = [];
    for (const fight of model.fights) {
      const on = fight.leaves.filter((i) => picked[i]);
      if (on.length === 0) continue;
      fights.push(fight);
      for (const i of on) {
        for (const h of model.leaves[i].mob.hits) {
          add(dealt, h[0], h, HIT);
          add(taken, h[1], h, HIT);
        }
      }
      for (const row of fight.healing) add(healing, row[0], row, HEAL);
      // ours: one of the raid's players or pets (the server's mark); a raid page built before it has everyone but the mobs.
      // pet: one of the pets (a raid page built before pets were named has none).
      fight.deaths.forEach(([offset, dead, killer, mob, ours, pet], index) => {
        if (mob < 0 || picked[fight.leaves[mob]]) {
          deaths.push({ at: fight.from + offset * 1000, dead, killer, fight, index,
            ours: ours === undefined ? !model.mobs.has(dead) : ours === 1, pet: pet === 1 });
        }
      });
      if (on.length === fight.leaves.length) stretches.push({ from: fight.from, to: fight.to });
      else for (const i of on) stretches.push({ from: model.leaves[i].from, to: model.leaves[i].to });
    }
    stretches.sort((a, b) => a.from - b.from);
    const ranges = [];
    for (const s of stretches) {
      const last = ranges[ranges.length - 1];
      if (last && s.from <= last.to + 1000) last.to = Math.max(last.to, s.to);
      else ranges.push({ ...s });
    }
    const seconds = ranges.reduce((n, r) => n + (r.to - r.from) / 1000 + 1, 0);
    return { fights, ranges: ranges.map((r) => ({ start: stamp(r.from), end: stamp(r.to) })), seconds, dealt, taken, healing,
      deaths, all: picked.every(Boolean), none: fights.length === 0 };
  }

  function tell(announceRange = true) {
    announced = true;
    const t = latest;
    document.dispatchEvent(new CustomEvent('forge:select-segments', {
      detail: { ranges: t.ranges, fights: t.fights.map((f) => f.number), all: t.all, source: 'segments' }
    }));
    if (!announceRange) return;
    const whole = t.fights.length === 1 && t.fights[0].leaves.every((i) => picked[i]) ? t.fights[0] : null;
    const range = t.all ? { start: seg.start, end: seg.end } : whole ? { start: whole.start, end: whole.end } : null;
    if (range) document.dispatchEvent(new CustomEvent('forge:select-range', { detail: { ...range, source: 'segments' } }));
  }

  // ---------- The report ----------

  const name = (i) => seg.actors[i] || '(no name)';
  const shown = (who) => view.mobs || !model.mobs.has(who);
  // A death the Summary lists: a player's or pet's (a mob's too with "Show mobs too"), a pet's only with "Show pet deaths".
  const listed = (d) => (view.mobs || d.ours) && (!d.pet || pets().deaths());

  // A pets' setting changed (pets.js): the pets in or out of their owners' rows, their deaths in or out.
  document.addEventListener('forge:pets', () => { if (latest) drawReport(); });

  function drawReport() {
    const t = latest;
    const [summaryRoot, compareRoot] = reports;
    const mobs = () => {
      const box = el('input', { type: 'checkbox', class: 'seg-mobs' });
      box.checked = view.mobs;
      box.addEventListener('change', () => {
        const where = box.closest('[data-view]');
        view.mobs = box.checked;
        view.more = {};
        drawReport();
        where?.querySelector('.seg-mobs')?.focus();
      });
      return el('label', { class: 'seg-check' }, box, 'Show mobs too');
    };
    const empty = () => el('p', { class: 'seg-empty' }, 'Nothing picked. Tick a raid, an attempt, a fight or a mob, or click Whole raid.');
    if (summaryRoot) {
      summaryRoot.hidden = false;
      summaryRoot.replaceChildren(
        el('div', { class: 'seg-report-head' }, el('h2', {}, 'Summary'),
          el('div', { class: 'seg-checks' }, mobs(), pets().checkbox('separate'), pets().checkbox('deaths'))),
        t.none ? empty() : el('div', { class: 'seg-report-body' }, summary(t)));
    }
    if (compareRoot) {
      compareRoot.hidden = seg.logs.length < 2;
      compareRoot.replaceChildren(...compareRoot.hidden ? [] : [
        el('div', { class: 'seg-report-head' }, el('h2', {}, 'Compare logs'), mobs()),
        t.none ? empty() : el('div', { class: 'seg-report-body' }, compare(t))]);
    }
  }

  function summary(t) {
    const sums = Object.fromEntries(PANELS.map((p) => [p.key,
      [...t[p.key].values()].reduce((n, a) => n + (shown(a.actor) ? a.union : 0), 0)]));
    const deaths = t.deaths.filter(listed);
    const what = t.all ? `All ${plural(model.fights.length, 'fight')}` : `${count(t.fights.length)} of ${plural(model.fights.length, 'fight')}`;
    const stat = (key, label, value, sub, title) => el('div', { class: `seg-stat ${key}`, 'data-stat': key, title },
      el('div', { class: 'k' }, label), el('div', { class: 'v' }, value), el('div', { class: 's' }, sub));
    const who = view.mobs ? 'mobs counted too' : 'players and pets';
    const known = pets().known();
    const dying = !known || pets().deaths() ? (view.mobs ? 'mobs too' : 'players and pets')
      : view.mobs ? 'mobs too, no pets' : 'players, no pets';
    const grouping = !known ? 'pets have their own rows here: this raid was built before pets were matched to their owners'
      : pets().separate() ? 'pets have their own rows ("Show pets separately")'
        : 'each pet is counted in its owner\'s row, which opens onto the pet\'s';
    return [
      el('div', { class: 'seg-overview' },
        stat('time', 'Total time', duration(t.seconds), `${what} · ${plural(t.ranges.length, 'stretch', 'stretches')}`,
          'Whole fights, or each picked mob from its first damage to its last'),
        ...PANELS.map((p) => stat(p.key, p.name, compact(sums[p.key]), `${count(sums[p.key] / t.seconds)} ${p.rate} · ${who}`,
          `${count(sums[p.key])}`)),
        stat('deaths', 'Deaths', count(deaths.length), dying)),
      el('div', { class: 'seg-panels' }, PANELS.map((p) => panel(p, t, sums[p.key])), deathPanel(deaths)),
      el('p', { class: 'hint seg-note' }, `Raw amounts from the merged log, as in the Logs tab's fight list; ${grouping}. ` +
        'Per second is over the picked time: whole fights, or a mob from its first damage to its last ' +
        'when only some of a fight\'s mobs are picked. Healing counts the whole of every fight with something picked.')
    ];
  }

  // A panel's heading opens its own tab (tabs.js), where there's one.
  const TAB_OF = { dealt: 'damageDone', healing: 'healing', taken: 'damageTaken', deaths: 'deaths' };
  const tabLink = (key, text) => document.querySelector(`[role=tab][data-tab="${TAB_OF[key]}"]`)
    ? el('button', { type: 'button', class: 'seg-tab-link', title: `Open the ${text} tab`,
      onclick: () => document.dispatchEvent(new CustomEvent('forge:open', { detail: { tab: TAB_OF[key] } })) }, text, ' ›')
    : text;

  // A pet's amounts are in its owner's row (pets.js fold()), and the row's arrow opens the pet's own rows under it.
  function panel(p, t, total) {
    const rows = pets().fold([...t[p.key].values()].filter((a) => shown(a.actor) && a.union > 0)
      .map((a) => ({ name: name(a.actor), amount: a.union })))
      .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
    const top = rows[0]?.amount || 1;
    const limit = view.more[p.key] ? Infinity : PANEL_ROWS;
    const cells = (amount) => [
      el('td', { class: 'num amount' }, bar('seg-bar', amount / top), el('span', {}, count(amount))),
      el('td', { class: 'num share' }, share(amount, total)),
      el('td', { class: 'num rate' }, count(amount / t.seconds))];
    const body = rows.slice(0, limit).flatMap((r) => {
      const key = `${p.key}/${r.name.toLowerCase()}`;
      const opened = r.pets.length > 0 && view.open.has(key);
      const petNames = names(r.pets.map((x) => x.name));
      const toggle = r.pets.length ? el('button', { type: 'button', class: 'seg-pet-toggle', 'aria-expanded': opened ? 'true' : 'false',
        title: `${opened ? 'Hide' : 'Show'} ${petNames}${r.pets.length > 1 ? '\'s rows' : '\'s row'}`,
        onclick: (event) => {
          event.stopPropagation();
          if (opened) view.open.delete(key);
          else view.open.add(key);
          drawReport();
          reports[0]?.querySelector(`.seg-panel[data-metric="${p.key}"] tr[data-actor="${CSS.escape(r.name)}"] .seg-pet-toggle`)?.focus();
        } }, opened ? '▾' : '▸') : null;
      const row = el('tr', { 'data-actor': r.name, 'data-amount': r.amount, 'data-pets': r.pets.length || null,
        'data-owner': r.owner, class: 'bd-open', onclick: () => drill(r.name, p.key) },
      el('td', { class: 'who', title: r.pets.length ? `${r.name}, with ${petNames}` : r.name }, toggle,
        el('button', { type: 'button', class: 'bd-link' }, r.name)),
      ...cells(r.amount));
      if (r.pets.length) row.cells[1].title = `${count(r.own)} own + ${count(r.amount - r.own)} from ${petNames}`;
      if (!opened) return [row];
      return [row, ...r.pets.map((pet) => el('tr', { class: 'bd-open seg-pet', 'data-pet': pet.name, 'data-owner': r.name,
        'data-amount': pet.amount, onclick: () => drill(pet.name, p.key) },
      el('td', { class: 'who', title: `${pet.name}, ${r.name}'s pet` }, el('button', { type: 'button', class: 'bd-link' }, pet.name)),
      ...cells(pet.amount)))];
    });
    return el('section', { class: `seg-panel ${p.key}`, 'data-metric': p.key },
      el('header', {}, el('h4', {}, tabLink(p.key, p.name)),
        el('span', { class: 'seg-panel-total' }, `${count(total)} · ${count(total / t.seconds)} ${p.rate}`)),
      rows.length === 0 ? el('p', { class: 'seg-empty' }, 'None in the pick.') :
        el('table', { class: 'seg-bars' },
          el('thead', {}, el('tr', {},
            el('th', { scope: 'col' }, 'Name'), el('th', { scope: 'col', class: 'num' }, 'Amount'),
            el('th', { scope: 'col', class: 'num' }, '%'), el('th', { scope: 'col', class: 'num' }, p.rate))),
          el('tbody', {}, body)),
      rows.length > limit ? el('button', { type: 'button', class: 'more',
        onclick: () => { view.more[p.key] = true; drawReport(); } }, `Show all ${count(rows.length)}`) : null);
  }

  function deathPanel(deaths) {
    const limit = view.more.deaths ? Infinity : PANEL_ROWS;
    const owner = (d) => d.pet && pets().ownerOf(seg.actors[d.dead]);
    return el('section', { class: 'seg-panel deaths', 'data-metric': 'deaths' },
      el('header', {}, el('h4', {}, tabLink('deaths', 'Deaths')), el('span', { class: 'seg-panel-total' }, plural(deaths.length, 'death'))),
      deaths.length === 0 ? el('p', { class: 'seg-empty' }, 'Nobody died in the pick.') :
        el('table', { class: 'seg-bars seg-deaths' },
          el('thead', {}, el('tr', {},
            el('th', { scope: 'col' }, 'Time'), el('th', { scope: 'col' }, 'Name'), el('th', { scope: 'col' }, 'Killed by'),
            el('th', { scope: 'col' }, 'Fight'))),
          el('tbody', {}, deaths.slice(0, limit).map((d) => el('tr', { 'data-actor': name(d.dead), 'data-pet': d.pet ? '' : null,
            'data-owner': owner(d) || null, class: d.pet ? 'bd-open pet' : 'bd-open', onclick: () => open(d) },
            el('td', { class: 'when' }, time(stamp(d.at))),
            el('td', { class: 'who', title: owner(d) ? `${name(d.dead)}, ${owner(d)}'s pet` : name(d.dead) },
              el('button', { type: 'button', class: 'bd-link' }, name(d.dead))),
            el('td', { class: 'killer', title: d.killer >= 0 ? name(d.killer) : null }, d.killer >= 0 ? name(d.killer) : '—'),
            el('td', { class: 'fight', title: `Fight ${d.fight.number}: ${d.fight.label}` }, d.fight.label))))),
      deaths.length > limit ? el('button', { type: 'button', class: 'more',
        onclick: () => { view.more.deaths = true; drawReport(); } }, `Show all ${count(deaths.length)}`) : null);
  }

  // What each log saw of the pick, with the Fights view's columns.
  function compare(t) {
    const p = PANELS.find((x) => x.key === view.metric);
    const rows = [...t[p.key].values()].filter((a) => shown(a.actor));
    const columns = [
      { key: 'actor', label: p.who, className: 'who', ascending: true, value: (r) => name(r.actor).toLowerCase(), cell: (r) => name(r.actor) },
      ...seg.logs.map((log, i) => ({ key: `seen${i}`, label: [dot(i), log], text: log, num: true, title: `What ${log}'s log saw`,
        value: (r) => r.seen[i] })),
      { key: 'union', label: 'Union', num: true, title: 'Everything the merged logs saw', value: (r) => r.union },
      { key: 'missing', label: `+ vs ${seg.logs[0]}`, num: true, className: 'gain', title: `What the merge added to ${seg.logs[0]}'s log`,
        value: (r) => r.union - r.seen[0], cell: (r) => plus(r.union - r.seen[0]) },
      { key: 'uncertain', label: 'Uncertain', num: true, title: 'Uncertain one-second matches, counted once', value: (r) => r.uncertain },
      { key: 'low', label: 'Low', num: true, title: 'Union if every possible-lag pair were one event recorded late', value: (r) => r.union - r.lag },
      { key: 'high', label: 'High', num: true, title: 'Union if every uncertain one-second match were two separate events',
        value: (r) => r.union + r.doubt },
      { key: 'rate', label: p.rate, num: true, title: 'Over the picked time', value: (r) => r.union / t.seconds }
    ];
    const sort = view.sorts[p.key] ?? { key: 'union', dir: -1 };
    const column = columns.find((c) => c.key === sort.key) ?? columns[1];
    const ordered = rows.map((row, i) => ({ row, i, v: column.value(row) })).sort((a, b) =>
      (typeof a.v === 'string' ? a.v.localeCompare(b.v) : a.v - b.v) * sort.dir || a.i - b.i).map((x) => x.row);
    const limit = view.more.logs ? Infinity : TABLE_ROWS;
    const head = el('tr', {}, columns.map((c) => {
      const active = c.key === column.key;
      return el('th', { class: [c.num ? 'num' : '', c.className ?? ''].join(' ').trim() || null, scope: 'col',
        'aria-sort': active ? (sort.dir > 0 ? 'ascending' : 'descending') : null },
      el('button', { type: 'button', class: 'sort', 'data-key': c.key, title: c.title ?? `Sort by ${c.text ?? c.label}`,
        onclick: () => {
          view.sorts[p.key] = active ? { key: c.key, dir: -sort.dir } : { key: c.key, dir: c.num ? -1 : 1 };
          drawReport();
          reports[1]?.querySelector(`.seg-table th button.sort[data-key="${c.key}"]`)?.focus();
        } },
      el('span', { class: 'heading' }, c.label),
      el('span', { class: 'arrow', 'aria-hidden': 'true' }, active ? (sort.dir > 0 ? '▲' : '▼') : '')));
    }));
    return [
      el('div', { class: 'metric-tabs seg-metrics', role: 'group', 'aria-label': 'Which amounts' }, PANELS.map((x) =>
        el('button', { type: 'button', class: x.key === p.key ? 'on' : null, 'aria-pressed': x.key === p.key ? 'true' : 'false',
          'data-metric': x.key, onclick: () => { view.metric = x.key; view.more = {}; drawReport(); } }, x.name))),
      el('p', { class: 'hint' }, 'What each log saw of the pick, and what the merge added, as in the fight list\'s detail.'),
      el('div', { class: 'scroll seg-scroll' }, el('table', { class: 'grid seg-table' }, el('thead', {}, head),
        el('tbody', {}, ordered.slice(0, limit).map((row) => el('tr', { 'data-actor': name(row.actor) }, columns.map((c) =>
          el('td', { class: [c.num ? 'num' : '', c.className ?? ''].join(' ').trim() || null }, c.cell ? c.cell(row) : count(c.value(row))))))))),
      ordered.length > limit ? el('button', { type: 'button', class: 'more',
        onclick: () => { view.more.logs = true; drawReport(); } }, `Show all ${count(ordered.length)}`) : null
    ];
  }

  // What's picked, for the end-to-end checks (Tools/web-e2e/segments.cjs): every actor's sums (mobs too) by name, the
  // deaths, fights and stretches.
  function current() {
    if (!latest) return null;
    const rows = (map) => [...map.values()].map((a) => ({ actor: seg.actors[a.actor], union: a.union, seen: [...a.seen],
      missing: a.union - a.seen[0], uncertain: a.uncertain, low: a.union - a.lag, high: a.union + a.doubt }));
    return { all: latest.all, fights: latest.fights.map((f) => f.number), ranges: latest.ranges, seconds: latest.seconds,
      dealt: rows(latest.dealt), taken: rows(latest.taken), healing: rows(latest.healing),
      deaths: latest.deaths.map((d) => ({ time: stamp(d.at), dead: seg.actors[d.dead], killer: d.killer >= 0 ? seg.actors[d.killer] : null,
        ours: d.ours, pet: d.pet })),
      leaves: [...picked].flatMap((p, i) => p ? [i] : []) };
  }

  // The whole raid's Fights detail, which everything picked adds up to (also for the end-to-end checks).
  const whole = () => seg ? call('fight', { start: seg.start, end: seg.end }) : null;

  // A Summary row opens that actor's breakdown (breakdown.js) over the pick: the picked mobs of each fight; a death, its recap.
  const breakdown = () => latest && { call, key: seg, seconds: latest.seconds, labels: Object.fromEntries(latest.fights.map((f) => [f.number, f.label])),
    fights: latest.fights.map((f) => ({ number: f.number, mobs: f.leaves.every((leaf) => picked[leaf]) ? null
      : f.leaves.flatMap((leaf, m) => picked[leaf] ? [m] : []) })) };
  const drill = (who, tab, death) => window.ForgeViews.breakdown?.open({ ...breakdown(), actor: who, tab, death });
  // A death opens the Deaths tab at it (deaths.js); a raid page built before that tab still opens the breakdowns' recap.
  const open = (d) => {
    const deaths = window.ForgeViews.deaths;
    const recap = () => drill(seg.actors[d.dead], 'deaths', { fight: d.fight.number, index: d.index });
    if (!deaths) return recap();
    deaths.has(d.fight.number, d.index).then((yes) => yes ? deaths.reveal(d.fight.number, d.index) : recap(), recap);
  };
  // The pick's deaths, every one (mobs too), for the Deaths tab: its fight's number, label and start, its index there, and
  // whether it's one of the raid's (ours) and a pet's.
  const picks = () => latest && latest.deaths.map((d) => ({ fight: d.fight.number, index: d.index, label: d.fight.label,
    start: d.fight.start, ours: d.ours, pet: d.pet }));

  // Damage by who hit whom over the pick ({ source, target, amount }, by name), and the mobs' names (meters.js).
  function pairs() {
    if (!latest) return null;
    const sums = new Map();
    for (const fight of latest.fights) {
      for (const leaf of fight.leaves) {
        if (!picked[leaf]) continue;
        for (const h of model.leaves[leaf].mob.hits) {
          const key = `${h[0]},${h[1]}`;
          sums.set(key, (sums.get(key) ?? 0) + h[HIT]);
        }
      }
    }
    return [...sums].map(([key, amount]) => {
      const [source, target] = key.split(',').map(Number);
      return { source: seg.actors[source] ?? '', target: seg.actors[target] ?? '', amount };
    });
  }
  const mobNames = () => model ? new Set([...model.mobs].map((i) => seg.actors[i].toLowerCase())) : new Set();
  // The same names as written, which the Summary leaves out of its players-and-pets sums (graphs.js's Summary totals).
  const mobActors = () => model ? new Set([...model.mobs].map((i) => seg.actors[i])) : null;
  // The tab shell's counts: the players' and pets' deaths in the pick, the ones the Deaths tab lists (the pets' only with
  // "Show pet deaths").
  const stats = () => latest ? { deaths: latest.deaths.filter((d) => d.ours && (!d.pet || pets().deaths())).length,
    seconds: latest.seconds } : null;

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { segments: {
    show, clear, current, whole, breakdown, picks, data: () => seg, get, set, ready: () => ready, stats, pairs, mobs: mobNames, mobActors,
    // expand(true/false) opens or folds the fight list; expand() after the picker pins or unpins (tabs.js) folds it as it
    // pins and leaves it be as it unpins (the quick picks are in the list, so opened just before, it stays open).
    expand: (on) => expand(on !== undefined ? on : pinned() ? false : view.tree)
  } });
})();
