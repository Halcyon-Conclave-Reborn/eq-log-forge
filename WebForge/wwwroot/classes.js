// EQ Log Forge page: raiders' classes, inferred from the spells and abilities they used over the whole raid (the spell
// catalog, spells.js, says which classes can use each); a player whose spells don't agree on one class isn't guessed.
// The Abilities tab's Compare (abilities.js) and the roles' views (roles.js) show them, and the Damage Done, Healing and
// Damage Taken tables by player (meters.js) get a Class column that sorts by class, then amount, and a row of classes to
// show just one: "All", "Cleric · 8", "Ranger · 4"… One class narrows the table, its total line and, until lines are
// picked by hand, the graph's lines above it (graphs.js). Both are in the address (tabs.js): class=Ranger, sort=class. A
// pet, folded into its owner's row or in its own, takes its owner's class. The classes are worked out once per merge,
// the first time a table with the column is open. Classes known for certain, from a raid dump (the raid's roster as the
// game saves it), win over the spells' guesses and are marked "from raid dump" rather than "inferred".
//
//   ForgeClasses.of(pick) -> { promise, result: Map(lower name -> guess or null) once worked out }, or null without a
//     spell catalog. A guess is { code, name, votes, of }, or { code, name, dump: true } from a raid dump;
//     inferredText(guess) says how it was told, source(guesses) how a group of them was: { mark, text }.
//   ForgeClasses.known(map): the classes known for certain, name -> class (its code, CLR, or its name, Cleric), in a Map,
//     an object or [name, class] pairs; each call replaces the last, null forgets them. Returns how many it took. When
//     they change, 'forge:classes' is sent and the views showing classes draw again.
//   ForgeClasses.meter(tab, rows, redraw) -> { rows, total, columns, chips } for a meter's table by player ({ key, label,
//     amount, owner }): the rows of the class asked for, sorted as asked, their total, the Class column and the classes'
//     row; null without a catalog. redraw() draws the table again once the classes are in, if they change it.
//   ForgeClasses.params(tab) -> the class and sort to keep when a row of the table opens.
//   ForgeClasses.told(raider) -> the guess a shared raid stored for one raider (classes.json's raiders, Core/RaidClasses.cs,
//     which the server infers exactly as above): { code, source: 'dump' } or { code, votes, of, source: 'inferred' }.
//     Null for anything else. For loot.html, which reads no fights and so needs no spell catalog.
//   ForgeClasses.stored(dumped, spells) -> a promise of one raider's guess from a raid dump's class (its name), else the
//     spells they used, one per family, guessed as above: each { codes: 'CLR DRU' } as classes.json keeps them, or a
//     spell's name, which takes the spell catalog (only raids merged before the server told classes keep names alone).
//     Null when neither tells it, or for names without a catalog.
//   ForgeClasses.lines(metric, list) -> the graph's lines ({ name, pet }) of the class the meter shows, else the list.
//   'forge:meter-class' { tab, changed } tells the graph that the class shown changed (or was just worked out).
(function () {
  'use strict';

  const lower = (s) => (s ?? '').toLowerCase();
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
  const entry = (map, key, make) => {
    let a = map.get(key);
    if (!a) map.set(key, a = make());
    return a;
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

  // ---------- Classes, inferred from the spells cast ----------

  const CLASSES = { WAR: 'Warrior', CLR: 'Cleric', PAL: 'Paladin', RNG: 'Ranger', SHD: 'Shadow Knight', DRU: 'Druid', MNK: 'Monk',
    BRD: 'Bard', ROG: 'Rogue', SHM: 'Shaman', NEC: 'Necromancer', WIZ: 'Wizard', MAG: 'Magician', ENC: 'Enchanter', BST: 'Beastlord',
    BER: 'Berserker' };

  // The classes a catalog entry names as able to use it ("CLR/112 DRU/110": class/level), as evidence of a player's class:
  // none for what every class has ("ALL/…") or no class lists, and level 254 doesn't count (alternate abilities, whose
  // lists don't hold: Divine Aura says Paladin though clerics use it).
  function evidence(entry) {
    const c = entry?.classes;
    if (!c) return null;
    const list = (Array.isArray(c) ? c : String(c).split(/\s+/)).map((x) => String(x).split('/'))
      .filter(([code, level]) => code && level !== '254').map(([code]) => code);
    return list.length && !list.includes('ALL') ? new Set(list) : null;
  }

  // A player's class from the class lists of the abilities they used (one per ability): the class most of them name, if it's
  // the only one on top, at least 3 name it, they're at least 80% of them, and at least one names it alone. Utility
  // spells several classes have (Gate, Shrink, illusions) don't decide it either way. Otherwise null: no guess.
  function guess(sets) {
    const tally = new Map();
    for (const s of sets) for (const c of s) tally.set(c, (tally.get(c) ?? 0) + 1);
    const [best, next] = [...tally].sort((a, b) => b[1] - a[1]);
    if (!best || best[1] < 3 || next?.[1] === best[1] || best[1] < 0.8 * sets.length) return null;
    if (!sets.some((s) => s.size === 1 && s.has(best[0]))) return null;
    return { code: best[0], name: CLASSES[best[0]] ?? best[0], votes: best[1], of: sets.length };
  }
  const inferredText = (c) => c.dump ? `${c.name}, from raid dump` : `${c.name}, inferred: ${c.votes} of the ` +
    `${plural(c.of, 'class spell')} they used in this raid ${c.of === 1 ? 'is' : 'are'} ${c.name} spells`;
  // How a group's classes were told, for its marks and titles.
  function source(guesses) {
    const told = guesses.filter(Boolean);
    const dumped = told.filter((c) => c.dump).length;
    if (!dumped) return { mark: 'inferred', text: 'inferred from the spells they cast' };
    if (dumped === told.length) return { mark: 'from raid dump', text: 'from raid dump' };
    return { mark: 'from raid dump, else inferred', text: 'from raid dump, else inferred from the spells they cast' };
  }

  // ---------- Classes known for certain ----------

  let dump = new Map();   // lower name -> { code, name, dump: true }, from a raid dump
  let version = 0;        // bumped when they change
  const squeeze = (s) => lower(s).replace(/[^a-z]/g, '');
  const CODES = new Map(Object.entries(CLASSES).flatMap(([code, name]) => [[squeeze(code), code], [squeeze(name), code]]));

  function knownClasses(map) {
    const pairs = map instanceof Map ? [...map] : Array.isArray(map) ? map : Object.entries(map ?? {});
    const next = new Map();
    for (const [name, c] of pairs) {
      const code = CODES.get(squeeze(typeof c === 'string' ? c : c?.code ?? c?.name));
      if (typeof name === 'string' && name.trim() && code) next.set(lower(name.trim()), { code, name: CLASSES[code], dump: true });
    }
    if (next.size === dump.size && [...next].every(([k, c]) => dump.get(k)?.code === c.code)) return next.size;
    dump = next;
    version++;
    document.dispatchEvent(new CustomEvent('forge:classes', { detail: { known: next.size } }));
    for (const [tab, redraw] of Object.entries(redraws)) {
      redraw();
      if (shownClass[tab]) tell(tab, false);
    }
    return next.size;
  }

  // Every raider's class over the whole raid (all its fights: a character's class can change between raids, with Personas,
  // not within one), once per merge and catalog: { promise, result: Map(lower name -> guess or null) once worked out },
  // a raid dump's classes over the spells'. Null when the page has no spell catalog.
  const inferred = new WeakMap();   // the merge's segment data -> that
  function classes(pick) {
    const catalog = window.ForgeSpells;
    if (!catalog?.describe || !pick?.key) return null;
    let known = inferred.get(pick.key);
    if (!known || known.catalog !== catalog) {
      known = { catalog, spells: undefined, version: -1, merged: undefined,
        get result() {
          if (this.spells === undefined) return undefined;
          if (this.version !== version) {
            this.merged = dump.size ? new Map([...this.spells, ...dump]) : this.spells;
            this.version = version;
          }
          return this.merged;
        } };
      known.promise = infer(pick, catalog).then((spells) => { known.spells = spells; }, (error) => {
        console.error(error);
        known.spells = new Map();
      });
      inferred.set(pick.key, known);
    }
    return known;
  }
  // The same, only if it's already being worked out.
  function begun(pick) {
    const known = pick?.key ? inferred.get(pick.key) : null;
    return known && known.catalog === window.ForgeSpells ? known : null;
  }
  async function infer(pick, catalog) {
    const all = window.ForgeViews?.segments?.data?.()?.fights ?? pick.fights;
    const got = await window.ForgeActions.load({ call: pick.call, key: pick.key, fights: all.map((f) => ({ number: f.number, mobs: null })) });
    if (!got) return new Map();
    const used = new Map();   // lower name -> Map(lower family -> the name to ask the catalog)
    for (const f of got.fights) {
      const d = f.data;
      const ours = new Set(d.raid);
      const family = new Map(d.spells.map((s) => [s[0], s[1]]));
      for (const [, a, s] of d.uses) {
        if (s < 0 || !ours.has(a) || !d.names[a]) continue;
        const mine = entry(used, lower(d.names[a]), () => new Map());
        const key = lower(d.names[family.get(s) ?? s]);
        if (!mine.has(key)) mine.set(key, d.names[s]);
      }
    }
    const names = [...new Set([...used.values()].flatMap((m) => [...m.values()]))];
    const told = await Promise.all(names.map((n) => Promise.resolve().then(() => catalog.describe(n)).then(evidence, () => null)));
    const lists = new Map(names.map((n, i) => [n, told[i]]));
    return new Map([...used].map(([who, mine]) => [who, guess([...mine.values()].map((n) => lists.get(n)).filter(Boolean))]));
  }

  // ---------- A class from what a shared raid stored (loot.html) ----------

  function told(raider) {
    const code = typeof raider?.code === 'string' && CLASSES[raider.code] ? raider.code : null;
    if (!code) return null;
    if (raider.source === 'dump') return { code, name: CLASSES[code], dump: true };
    const { votes, of } = raider;
    return raider.source === 'inferred' && Number.isInteger(votes) && Number.isInteger(of) && votes > 0 && of >= votes
      ? { code, name: CLASSES[code], votes, of } : null;
  }

  const codes = (text) => {
    const list = String(text ?? '').split(/\s+/).filter(Boolean);
    return list.length ? new Set(list) : null;
  };
  const described = new WeakMap();   // the catalog -> Map(spell name -> a promise of its evidence)
  async function stored(dumped, spells) {
    const code = typeof dumped === 'string' ? CODES.get(squeeze(dumped)) : null;
    if (code) return { code, name: CLASSES[code], dump: true };
    if (!Array.isArray(spells) || !spells.length) return null;
    const catalog = window.ForgeSpells;
    const named = spells.some((s) => typeof s === 'string');
    if (named && !catalog?.describe) return null;
    let known = named ? described.get(catalog) : null;
    if (named && !known) described.set(catalog, known = new Map());
    const sets = await Promise.all(spells.map((s) => {
      if (typeof s !== 'string') return codes(s?.codes);
      if (!known.has(s)) known.set(s, Promise.resolve().then(() => catalog.describe(s)).then(evidence, () => null));
      return known.get(s);
    }));
    return guess(sets.filter(Boolean));
  }

  // ---------- The meters' Class column and classes ----------

  const METRICS = { dealt: 'damageDone', healing: 'healing', taken: 'damageTaken' };   // graphs.js's measures' tabs
  const HOW = 'a player\'s class is the one that the class-specific spells and abilities they used in this raid agree on (the ' +
    'game\'s spell catalog lists who can use each). Where they don\'t agree, there\'s no guess (—). A pet takes its owner\'s class.';
  const NOTE = `Classes are inferred, not read from the game: ${HOW}`;
  const DUMP_NOTE = `Classes from raid dump are the game's own, from the raid's roster it saved. The others are inferred: ${HOW}`;

  const segments = () => window.ForgeViews?.segments;
  const tabs = () => window.ForgeViews?.tabs;
  const open = (tab) => !tabs()?.current || tabs().current() === tab;

  // The class and sort the address asks of a meter's table (class=Ranger, sort=class): while its tab is open and the table
  // lists players (Damage Taken by source or by ability doesn't).
  function asked(tab) {
    const p = tabs()?.current?.() === tab ? tabs().params() : {};
    if (p.by && p.by !== 'player') return { only: null, sort: false };
    return { only: typeof p.class === 'string' && p.class.trim() ? p.class.trim() : null, sort: p.sort === 'class' };
  }

  function params(tab) {
    const { only, sort } = asked(tab);
    return { ...(only ? { class: only } : {}), ...(sort ? { sort: 'class' } : {}) };
  }

  // The tab again with its address's params changed (null drops one).
  function go(tab, changes) {
    const detail = { ...tabs()?.params?.(), ...changes };
    for (const key of Object.keys(detail)) if (detail[key] === null || detail[key] === undefined) delete detail[key];
    document.dispatchEvent(new CustomEvent('forge:open', { detail: { ...detail, tab } }));
  }

  // What the pets' rows need besides the guesses: each pet's owner, from pets.js when the raid names them, else from the
  // pick's breakdowns. Once per merge and pick; ready once the guesses are in too.
  let looked = null;
  const pickId = (pick) => (pick.fights ?? []).map((f) => f.number).join();
  const same = (pick, known) => looked && looked.key === pick.key && looked.id === pickId(pick) && looked.known === known;
  function lookups(pick, known) {
    if (same(pick, known)) return looked;
    const mine = looked = { key: pick.key, id: pickId(pick), known, ready: false, owners: new Map() };
    const sums = window.ForgeViews?.pets?.known?.() ? null
      : Promise.resolve().then(() => window.ForgeViews?.breakdown?.totals?.(pick)).catch(() => null);
    mine.promise = Promise.all([known.promise, sums]).then(([, got]) => {
      if (got?.owners instanceof Map) mine.owners = got.owners;
      mine.ready = true;
    });
    return mine;
  }

  // Who a row is, as far as classes go: a mob; a pet, with its owner (the raider at the end of the chain); or a player,
  // with their guess (a pet has its owner's). Each asked once per table.
  function reader(look) {
    const mobs = segments()?.mobs?.() ?? new Set();
    const pets = window.ForgeViews?.pets;
    const up = (name) => pets?.ownerOf?.(name) ?? look.owners.get(lower(name)) ?? null;
    const seen = new Map();
    return (name, owner) => {
      let w = seen.get(lower(name));
      if (w) return w;
      if (mobs.has(lower(name)) || !name) w = { mob: true, owner: null, guess: null };
      else {
        let top = owner ?? up(name);
        for (let hops = 0; top && hops < 4; hops++) {
          const next = up(top);
          if (!next || lower(next) === lower(top) || lower(next) === lower(name)) break;
          top = next;
        }
        w = { mob: false, owner: top, guess: look.known.result?.get(lower(top ?? name)) ?? null };
      }
      seen.set(lower(name), w);
      return w;
    };
  }

  function cell(row, who) {
    if (!who) return el('span', { class: 'meter-class working', title: 'Working out classes from the spells cast…' }, '…');
    const { mob, owner, guess: c } = who(row.key, row.owner);
    if (mob) return el('span', { class: 'meter-class none', title: 'A mob' }, '—');
    const text = owner ? (c ? `${owner}'s pet, so ${owner}'s class: ${c.name}, ${c.dump ? 'from raid dump' : `inferred from ${c.votes} ` +
      `of the ${plural(c.of, 'class spell')} ${owner} used in this raid`}` : `${owner}'s pet: no class could be told from the spells ` +
      `${owner} cast in this raid`) : c ? inferredText(c) : 'No class could be told from the spells they cast in this raid';
    return el('span', { class: `meter-class${c ? '' : ' none'}`, 'data-class': c?.name, 'data-owner': owner, title: text },
      c ? c.name : '—');
  }

  // The column's heading: a button that sorts by class, then by amount (or back).
  function heading(tab, sort) {
    return el('button', { type: 'button', class: `meter-sort${sort ? ' on' : ''}`, 'aria-pressed': sort ? 'true' : 'false',
      title: sort ? 'Sorted by class, then by amount. Click to sort by amount.' : `Sort by class, then by amount (classes are ${dump.size
        ? 'from raid dump, else inferred' : 'inferred'} from the spells cast)`,
      onclick: () => {
        go(tab, { sort: sort ? null : 'class' });
        document.getElementById(`${tab}-view`)?.querySelector('button.meter-sort')?.focus();
      } }, 'Class', el('span', { class: 'meter-sort-mark', 'aria-hidden': 'true' }, sort ? '▾' : '↕'));
  }

  // The row of classes: All, then each class with its players in the table (pets and mobs aside), most first.
  function fillChips(node, tab, rows, who, only) {
    node.dataset.state = who ? 'done' : 'working';
    const k = el('span', { class: 'meter-classes-k' }, 'Class');
    if (!who) {
      node.replaceChildren(k, el('span', { class: 'muted' }, 'Working out classes from the spells cast…'));
      return node;
    }
    const by = new Map();
    for (const r of rows) {
      const w = who(r.key, r.owner);
      if (!w.mob && !w.owner && w.guess) entry(by, w.guess.name, () => []).push({ label: r.label, guess: w.guess });
    }
    const list = [...by].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    if (only && !list.some(([name]) => lower(name) === lower(only))) list.push([only, []]);
    const on = (name) => only !== null && lower(name) === lower(only);
    const pick = (name) => () => {
      go(tab, { class: name, actor: null });
      document.getElementById(`${tab}-view`)?.querySelector(`.meter-classes button[data-class="${CSS.escape(name ?? '')}"]`)?.focus();
    };
    const all = source(list.flatMap(([, players]) => players.map((p) => p.guess)));
    node.replaceChildren(k,
      el('button', { type: 'button', class: `meter-chip${only ? '' : ' on'}`, 'aria-pressed': only ? 'false' : 'true', 'data-class': '',
        onclick: pick(null) }, 'All'),
      ...list.map(([name, players]) => el('button', { type: 'button', class: `meter-chip${on(name) ? ' on' : ''}`,
        'aria-pressed': on(name) ? 'true' : 'false', 'data-class': name, 'data-players': players.length,
        title: players.length ? `${players.map((p) => p.label).join(', ')}\n(classes ${source(players.map((p) => p.guess)).text})`
          : `No ${name} in this table for the pick`,
        onclick: pick(on(name) ? null : name) }, `${name} · ${players.length}`)),
      list.length ? el('span', { class: 'meter-classes-note', title: all.mark === 'inferred' ? NOTE : DUMP_NOTE }, all.mark)
        : el('span', { class: 'muted' }, 'No class could be told from the spells cast.'));
    return node;
  }

  // Sorted by class, the biggest amount needn't come first, and the table (meters.js) sets its bars against its first row:
  // against the biggest instead.
  function rescale(chips) {
    const table = chips.parentNode?.querySelector(':scope > .meter-scroll table.meter-table');
    const trs = table ? [...table.tBodies[0].rows].filter((tr) => tr.dataset.amount !== undefined) : [];
    const top = Math.max(0, ...trs.map((tr) => +tr.dataset.amount)) || 1;
    for (const tr of trs) tr.querySelector('.meter-bar')?.style.setProperty('--w', `${Math.max(0, Math.min(1, +tr.dataset.amount / top)) * 100}%`);
  }

  const shownClass = {};   // each tab -> the class it was last asked to show, for the graph
  const redraws = {};      // each tab -> its table's redraw, for when the raid dump's classes change
  const tell = (tab, changed) => document.dispatchEvent(new CustomEvent('forge:meter-class', { detail: { tab, changed } }));

  function meter(tab, rows, redraw) {
    const pick = segments()?.breakdown?.();
    if (!window.ForgeSpells?.describe || !pick?.key) return null;
    redraws[tab] = redraw;
    // Worked out only once a table with the column is open.
    const known = open(tab) ? classes(pick) : begun(pick);
    const look = known && (open(tab) || same(pick, known)) ? lookups(pick, known) : null;
    const ready = !!look?.ready;
    const want = asked(tab);
    if ((shownClass[tab] ?? null) !== want.only) {
      shownClass[tab] = want.only;
      tell(tab, true);
    }
    const who = ready ? reader(look) : null;
    let list = rows;
    if (who && want.only) list = rows.filter((r) => lower(who(r.key, r.owner).guess?.name) === lower(want.only));
    if (who && want.sort) {
      const name = (r) => who(r.key, r.owner).guess?.name ?? null;
      list = [...list].sort((a, b) => (name(a) === null) - (name(b) === null) || (name(a) ?? '').localeCompare(name(b) ?? '') ||
        b.amount - a.amount || a.label.localeCompare(b.label));
    }
    const cells = [];
    const column = { label: heading(tab, want.sort), cell: (row) => {
      const node = cell(row, who);
      if (!who) cells.push({ row, node });
      return node;
    } };
    const chips = rows.length ? fillChips(el('div', { class: 'meter-classes', role: 'group', 'aria-label': 'Show one class' }), tab, rows,
      who, want.only) : null;
    if (chips && who && want.sort) queueMicrotask(() => { if (chips.isConnected) rescale(chips); });
    if (look && !ready && chips) {
      look.promise.then(() => {
        if (!chips.isConnected) return;
        if (want.only || want.sort) {
          redraw();
          if (want.only) tell(tab, false);
          return;
        }
        const now = reader(look);
        for (const { row, node } of cells) if (node.isConnected) node.replaceWith(cell(row, now));
        fillChips(chips, tab, rows, now, null);
      });
    }
    return { rows: list, total: list.reduce((n, r) => n + r.amount, 0), columns: [column], chips };
  }

  // The graph's lines ({ name, pet: its owner }) of the class its tab's table shows, once the classes are in.
  function lines(metric, list) {
    const tab = METRICS[metric];
    const { only } = tab ? asked(tab) : { only: null };
    const pick = segments()?.breakdown?.();
    const known = only ? begun(pick) : null;
    if (!known || !same(pick, known) || !looked.ready) return list;
    const who = reader(looked);
    return list.filter((a) => lower(who(a.name, a.pet ?? null).guess?.name) === lower(only));
  }

  window.ForgeClasses = { of: classes, inferredText, source, known: knownClasses, meter, params, lines, told, stored };
})();
