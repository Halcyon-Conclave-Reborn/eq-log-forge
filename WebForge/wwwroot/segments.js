// EQ Log Forge page: the segment picker (pinned at the top of the report, tabs.js) and its Summary (#summary-view) and
// Compare logs (#compare-view), in the manner of a Warcraft Logs
// report. The picker cuts the merged raid into raid instances (everything fought in each, in attempts ended by a kill,
// a wipe or a reset), bosses fought outside one and trash, and every fight into the mobs fought in it. Attempts are the
// engine's best guess, so any fight can be picked. Whatever is ticked is summed up below: the total time, then one bar per
// player for damage done, healing and damage taken (amount, share, per second over the picked time) and the deaths.
// The engine sends the pieces once (Core/RaidSegments.cs through Bridge.Segments.cs, or a shared raid's segments.json);
// they don't overlap, so every figure here is a sum, on the merge page and on a shared raid page alike. The Fights list
// and the timeline follow the pick through the 'forge:select-segments' event, and a single whole fight (or everything)
// is also announced as 'forge:select-range'.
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
    seg = data;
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

  // The tree: raid instances (everything fought in each, in attempts, then fights, then mobs), bosses fought outside one
  // (their attempts and pulls), and the trash fights, grouped by raid or zone. A level with a single child shows that
  // child's contents, so a one-pull kill opens straight onto its mobs.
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
      // Named after its mobs, the most damaged first.
      const named = f.mobs.map((m) => m.name).filter(Boolean);
      fight.label = named.length ? names(named) : f.mobs.some((m) => m.hits.length) ? 'Unnamed damage' : 'No damage (healing only)';
      return fight;
    });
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
      const named = fight.leaves.some((i) => leaves[i].mob.name);
      return { kind: 'fight', key: `fight/${fight.number}`, label: fight.label, fight, leaves: fight.leaves,
        start: fight.start, seconds: fight.seconds, damage: fight.damage, quiet: !named,
        mark: fight.bosses ? 'killed' : fight.wipe ? 'wipe' : null,
        markTitle: fight.bosses ? `${fight.bosses.join(', ')} died` : fight.wipe ? 'The raid wiped' : null,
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
      const sub = single ? single.label : `${plural(attempts.length, 'attempt')}` +
        (killed.length ? ` · ${names(killed)} killed` : e.instance ? '' : ' · not killed');
      return { kind: 'encounter', key: `encounter/${at}`, label: e.name, encounter: e, attempts, killed,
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
    const instances = encounters.filter((n) => n.encounter.instance);
    const bosses = encounters.filter((n) => !n.encounter.instance);
    const attempts = (list) => sum(list, (n) => n.attempts.length);
    const root = (key, label, children, sub, title) =>
      ({ kind: 'root', key, label, sub, title, ...span(children), open: true, children: () => children });
    const roots = [
      instances.length ? root('raids', 'Raids', instances,
        `${plural(instances.length, 'raid')} · ${plural(attempts(instances), 'attempt')}`,
        'Raid instances: everything fought in each, in attempts that end at a boss kill, a wipe or a reset') : null,
      bosses.length ? root('bosses', 'Bosses', groups('bosses', bosses, (n) => n.encounter.raid ?? n.encounter.zone, ['boss', 'bosses']),
        `${plural(bosses.length, 'boss', 'bosses')} · ${plural(attempts(bosses), 'attempt')}`,
        'Named mobs fought outside a raid instance, in attempts that end at a kill or a wipe') : null,
      trash.length ? root('trash', 'Trash', groups('trash', trash, (n) => n.fight.raid ?? n.fight.zone, ['fight']),
        plural(trash.length, 'fight'), 'Everything else fought outside a raid instance') : null
    ].filter(Boolean);
    const all = leaves.map((_, i) => i);
    const chips = [
      { key: 'all', label: 'Everything', leaves: all, title: 'Every fight of the night' },
      ...(roots.length > 1 ? roots.map((r) => ({ key: r.key, label: r.label, leaves: r.leaves, title: r.title })) : []),
      { key: 'kills', label: 'Kills only', leaves: fights.filter((f) => f.bosses).flatMap((f) => f.leaves),
        title: 'Only the fights a boss died in' }
    ];
    return { leaves, fights, mobs, roots, encounters, chips };
  }

  // ---------- The picker ----------

  function render() {
    drawn = [];
    const chip = (c, ...content) => el('button', { type: 'button', class: 'seg-chip', 'data-chip': c.key, title: c.title,
      disabled: c.leaves.length === 0, onclick: () => only(c.leaves) }, ...content);
    parts.tree = el('ul', { class: 'seg-tree', id: 'seg-tree', 'aria-label': 'Raids, bosses and trash' }, drawChildren(model.roots, 0));
    parts.picked = el('span', { class: 'seg-picked', 'aria-live': 'polite' });
    parts.toggle = el('button', { type: 'button', class: 'seg-tree-toggle', 'aria-controls': 'seg-tree',
      onclick: () => expand(!treeShown()) });
    // As on Warcraft Logs: the fights picked, in a line (what, how it ended, how long), and a button to choose others.
    root.replaceChildren(
      el('div', { class: 'seg-head' },
        el('h3', {}, 'Fights'),
        parts.picked,
        parts.toggle,
        el('p', { class: 'hint seg-hint' }, 'Tick raids, attempts, fights or single mobs. Every tab follows. ' +
          'Attempts are a best guess: pick whatever fights you like.')),
      el('div', { class: 'seg-chips', role: 'group', 'aria-label': 'Quick picks' },
        model.chips.map((c) => chip(c, c.label)),
        model.encounters.length ? el('span', { class: 'seg-caption' }, 'Every attempt of') : null,
        model.encounters.map((e) => chip({ key: e.key, leaves: e.leaves,
          title: `All ${plural(e.attempts.length, 'attempt')} of ${e.label}: ` +
            (e.killed.length ? `${names(e.killed)} killed` : 'nothing killed') },
        mark(e.killed.length ? 'killed' : e.attempts.at(-1).mark), e.label, el('span', { class: 'n' }, `×${e.attempts.length}`)))),
      parts.tree);
    expand(view.tree);
    update(false);
  }

  // The tree is folded to the chips until the reader opens it ("Choose fights"). When the picker pins at the top of the
  // page (tabs.js adds 'pinned' to the report) it folds again, and opened there it hangs over the page.
  const pinned = () => !!root?.closest('.pinned');
  const treeShown = () => view.tree === true;
  function expand(on) {
    view.tree = on === true;
    if (!root || !parts.tree) return;
    const shown = treeShown();
    root.classList.toggle('tree-open', shown);
    root.classList.toggle('tree-closed', !shown);
    parts.toggle.setAttribute('aria-expanded', shown ? 'true' : 'false');
    parts.toggle.textContent = shown ? 'Hide the fights ▴' : 'Choose fights ▾';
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
        node.kind === 'attempt' ? el('span', { class: 'seg-num' }, `#${node.number}`) : null,
        el('span', { class: 'seg-name', title: node.full ?? node.label }, node.label),
        node.sub ? el('span', { class: 'seg-sub' }, node.sub) : null),
      el('span', { class: 'seg-meta' }, meta),
      el('span', { class: 'seg-dmg', title: `${count(node.damage)} damage to the mobs` }, node.damage ? compact(node.damage) : '—'),
      node.leaves.length ? el('button', { type: 'button', class: 'seg-only', title: `Count only ${node.label}`,
        onclick: () => only(node.leaves) }, 'Only') : el('span'),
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
    parts.picked.replaceChildren(...pickedLine(t, chosen));
    drawReport();
    if (announce) tell(range);
    // The Deaths tab (deaths.js) lists the pick's deaths, the first pick included.
    document.dispatchEvent(new CustomEvent('forge:segments-pick'));
  }

  // The pick in a line, as Warcraft Logs names its fight ("Boss · Kill (7:31) 21:09"): one fight with how it ended, an
  // encounter with its attempts, a quick pick or any other pick with its fights and time.
  function pickedLine(t, chosen) {
    const detail = (...text) => el('span', { class: 'seg-picked-detail' }, text.filter(Boolean).join(' · '));
    if (t.none) return [el('b', {}, 'Nothing picked')];
    const kills = model.fights.filter((f) => f.bosses).length;
    if (t.all) {
      return [el('b', {}, 'Everything'),
        detail(plural(model.fights.length, 'fight'), kills ? plural(kills, 'boss kill') : null, duration(t.seconds))];
    }
    if (t.fights.length === 1) {
      const f = t.fights[0];
      const whole = f.leaves.every((i) => picked[i]);
      const outcome = f.bosses ? 'killed' : f.wipe ? 'wipe' : null;
      return [outcome ? mark(outcome, f.bosses ? `${f.bosses.join(', ')} died` : 'The raid wiped') : null,
        el('span', { class: 'seg-num' }, `#${f.number}`), el('b', {}, f.label),
        detail(`${f.bosses ? 'Kill' : f.wipe ? 'Wipe' : whole ? 'Fight' : 'Part of the fight'} (${duration(whole ? f.seconds : t.seconds)})`,
          time(f.start))].filter(Boolean);
    }
    if (chosen?.kind === 'encounter') {
      const outcome = chosen.killed.length ? 'killed' : chosen.attempts.at(-1)?.mark;
      const instance = !!chosen.encounter.instance;
      const killed = chosen.killed.length ? instance ? `${plural(chosen.killed.length, 'boss', 'bosses')} killed` : 'killed'
        : instance ? null : 'not killed';
      return [outcome ? mark(outcome) : null, el('b', {}, chosen.label),
        detail(plural(chosen.attempts.length, 'attempt'), killed, duration(t.seconds))].filter(Boolean);
    }
    return [el('b', {}, chosen ? chosen.label : 'Your pick'),
      detail(`${count(t.fights.length)} of ${plural(model.fights.length, 'fight')}`, duration(t.seconds))];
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
    const empty = () => el('p', { class: 'seg-empty' }, 'Nothing picked. Tick a raid, an attempt, a fight or a mob, or click Everything.');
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
    // expand(true/false) opens or folds the fight tree; expand() after the picker pins or unpins (tabs.js) folds it.
    expand: (on) => expand(on === undefined ? false : on)
  } });
})();
