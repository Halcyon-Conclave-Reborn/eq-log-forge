// EQ Log Forge page: pets with their owners. The engine names each pet's owner (Core/RaidSegments.cs Pets: by the pet's
// "My leader is" lines, its reports to its owner ("Fennix told you, 'Attacking a gnoll Master.'") or the owner its name
// holds, "Orlen`s pet"), and the report folds each pet into its owner, as Warcraft Logs does: the Summary's bars and the
// Damage Done, Healing and Damage Taken tables and graphs count a pet's amounts in its owner's row, which opens onto the
// pet's own, and an owner's breakdown lists their pets' abilities, labelled as the pet's. Totals don't change, only how
// they're grouped. "Show pets separately" gives each pet its own row again. Pets' deaths are left out of the deaths (the
// Summary's, the Deaths tab and its badge, the graphs' marks) unless "Show pet deaths" is ticked. Both settings are in
// the address (tabs.js): pets=separate, petDeaths=shown. A raid page built before the engine named the owners (no pets in
// its segments) shows every pet apart and every death, as it always did, and no switches.
//   ForgeViews.pets.separate() / deaths()      the settings: pets apart, pets' deaths shown
//   ForgeViews.pets.known()                    whether the raid names its pets' owners
//   ForgeViews.pets.owner(name)                the owner a pet is folded into now (null when apart, or not a pet)
//   ForgeViews.pets.ownerOf(name) / petsOf(owner)   the pet's owner (the raider), the owner's pets, whatever the setting
//   ForgeViews.pets.deadPet(name) / hideDeath(name) a pet that died in the raid; one whose death is left out now
//   ForgeViews.pets.fold(rows)                 rows ({ name, amount }) with each pet's in its owner's; every pet's row,
//                                              folded in or apart, keeps its owner (owner; data-owner on the pages' rows)
//   ForgeViews.pets.set({ separate, deaths })  changes them ('forge:pets' when either changes)
//   ForgeViews.pets.restore(search) / query()  from and to the address
//   ForgeViews.pets.checkbox(which)            the switch for 'separate' or 'deaths'
(function () {
  'use strict';

  const PARAMS = { separate: ['pets', 'separate'], deaths: ['petDeaths', 'shown'] };
  const SWITCHES = {
    separate: { label: 'Show pets separately', title: 'Give each pet its own row, instead of counting it in its owner\'s' },
    deaths: { label: 'Show pet deaths', title: 'Count and list the pets\' deaths with the raiders\'' }
  };
  const state = { separate: false, deaths: false };
  const tables = new WeakMap();   // the segment data -> its pets
  const lower = (name) => (name ?? '').toLowerCase();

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

  // The raid's pets by lower-case name: owners (pet -> its raider, at the end of the chain should a pet's owner be a pet
  // too), pets (raider -> their pets) and dead (the pets that died). A name the picker fought as a mob is no one's pet or
  // owner here.
  function table() {
    const segments = window.ForgeViews?.segments;
    const seg = segments?.data?.();
    if (!seg || !Array.isArray(seg.pets)) return null;
    let t = tables.get(seg);
    if (!t) {
      const mobs = segments.mobs();
      const direct = new Map(), owners = new Map(), pets = new Map(), dead = new Set();
      for (const [pet, owner] of seg.pets) {
        const p = seg.actors[pet], o = seg.actors[owner];
        if (!p || !o || lower(p) === lower(o) || mobs.has(lower(p)) || mobs.has(lower(o))) continue;
        direct.set(lower(p), { pet: p, owner: o });
      }
      for (const [key, { pet, owner }] of direct) {
        let at = owner;
        for (let hops = 0; direct.has(lower(at)) && hops < 4; hops++) at = direct.get(lower(at)).owner;
        // A chain that goes round (or on too long) ends at no raider: no owner.
        if (lower(at) === key || direct.has(lower(at))) continue;
        owners.set(key, at);
        if (!pets.has(lower(at))) pets.set(lower(at), []);
        pets.get(lower(at)).push(pet);
      }
      for (const fight of seg.fights) for (const d of fight.deaths) if (d[5] === 1) dead.add(lower(seg.actors[d[1]]));
      t = { owners, pets, dead };
      tables.set(seg, t);
    }
    return t;
  }

  const known = () => table() !== null;
  const ownerOf = (name) => table()?.owners.get(lower(name)) ?? null;
  const owner = (name) => state.separate ? null : ownerOf(name);
  const petsOf = (name) => [...(table()?.pets.get(lower(name)) ?? [])];
  const deadPet = (name) => table()?.dead.has(lower(name)) ?? false;
  const hideDeath = (name) => !state.deaths && deadPet(name);

  // Rows ({ name, amount, ... }) with each pet's added to its owner's row, which is made (with no amount of its own) when
  // the owner has none. Every row comes back with own (its own amount), pets (the pets' rows in it, the largest first) and
  // owner (a pet's owner, whether it's folded in or shown apart; else null); pets shown apart, they're the rows as given.
  // The caller sorts.
  function fold(rows) {
    const out = [], held = [], byName = new Map();
    for (const row of rows) {
      const copy = { ...row, own: row.amount, pets: [], owner: ownerOf(row.name) };
      if (owner(row.name)) held.push(copy);
      else {
        out.push(copy);
        if (!byName.has(lower(row.name))) byName.set(lower(row.name), copy);
      }
    }
    for (const pet of held) {
      let into = byName.get(lower(pet.owner));
      if (!into) {
        into = { name: pet.owner, amount: 0, own: 0, pets: [], owner: null };
        out.push(into);
        byName.set(lower(pet.owner), into);
      }
      into.amount += pet.amount;
      into.pets.push(pet);
    }
    for (const row of out) row.pets.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
    return out;
  }

  function set(next = {}) {
    let changed = false;
    for (const key of Object.keys(state)) {
      if (typeof next[key] === 'boolean' && next[key] !== state[key]) {
        state[key] = next[key];
        changed = true;
      }
    }
    for (const box of document.querySelectorAll('input[data-pets]')) box.checked = state[box.dataset.pets] ?? false;
    if (changed) document.dispatchEvent(new CustomEvent('forge:pets', { detail: { ...state } }));
    return changed;
  }

  const restore = (search = location.search) => {
    const q = new URLSearchParams(search);
    return set(Object.fromEntries(Object.entries(PARAMS).map(([key, [param, value]]) => [key, q.get(param) === value])));
  };
  const query = () => Object.entries(PARAMS).filter(([key]) => state[key]).map(([, pair]) => pair);

  // A switch: ticking it changes the setting everywhere, and the redrawn view keeps the focus on its own switch.
  function checkbox(which, extra) {
    const s = SWITCHES[which];
    const box = el('input', { type: 'checkbox', 'data-pets': which });
    box.checked = state[which];
    box.addEventListener('change', () => {
      const where = box.closest('[data-view], [data-views]');
      set({ [which]: box.checked });
      where?.querySelector(`input[data-pets="${which}"]`)?.focus();
    });
    return el('label', { class: `seg-check pets-check ${which}`, title: s.title, hidden: !known() }, box, s.label, extra ?? null);
  }

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { pets: {
    separate: () => state.separate, deaths: () => state.deaths, known, owner, ownerOf, petsOf, deadPet, hideDeath, fold,
    set, restore, query, checkbox, keys: Object.values(PARAMS).map(([param]) => param)
  } });
})();
