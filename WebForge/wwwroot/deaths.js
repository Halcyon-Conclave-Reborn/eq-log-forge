// EQ Log Forge page: the Deaths tab, in the manner of a Warcraft Logs death recap. It lists the raid's deaths in the
// fights and mobs picked in the segment picker (segments.js): when, how far into the fight, who, the killing blow, the
// killer, the last three hits (newest first, a repeated one counted: "Flame Nova, Crushing Waters ×2"), and the damage
// taken and healing received over its last 10, 20, 30 or 60 seconds (the "Totals over" pick, which is also the open
// death's window; blank for a death without totals). A death opens onto what happened to them in its last 10, 20, 30 or
// 60 seconds, a second at a time with the newest at the bottom: hits taken and avoided, heals and who cast them, their
// own casts and abilities, spells landing on them, interrupts, taunts, being knocked out, mob speech and other raiders
// dying, with running totals of damage taken and healing received. EQ logs don't record hit points, so it's what the logs
// saw and nothing more. Rows marked "own log" are spells landing on them that only their own log had a message for, and
// spells wearing off them (only the target's log says so): they're never in the master log, so they're here only when
// the raider who died sent their log, and other raiders' deaths show none. Every fight's timelines come from the engine
// once (Core/DeathTimelines.cs through Bridge.Deaths.cs, or a shared raid's deaths-N.json).
// A spell or ability name says what it does on hover when the spell catalog knows it (window.ForgeSpells, spells.js).
//
//   ForgeViews.deaths.show(call) / clear()
//   ForgeViews.deaths.has(fight, index) resolves whether that death (or, without an index, that fight) has a timeline.
//   ForgeViews.deaths.reveal(fight, index) opens the tab at that death ('forge:open' with tab 'deaths').
(function () {
  'use strict';

  // Row types and their fields (DeathTimelines): [seconds before, type, actor, other, ability, amount, detail].
  const HIT = 0, HEAL = 1, AVOIDED = 2, CAST = 3, ABILITY = 4, EFFECT = 5, INTERRUPT = 6, TAUNT = 7, KO = 8, SPEECH = 9, DIED = 10,
    OWN = 11;
  const KINDS = ['Melee', 'Spell', 'DoT', 'Damage shield', 'Other'];
  const HEALS = ['Heal', 'Heal over time'];
  // DeathTimelines.Outcomes, as what happened to the attack.
  const OUTCOMES = ['missed', 'parried', 'riposted', 'blocked', 'dodged', 'absorbed', 'invulnerable'];
  // DeathTimelines.Unknown, Buff, Debuff; Line (3): the log named no spell and the row holds its line as written.
  const SPELLS = ['', 'buff', 'debuff'];
  const BUFF = 1, LINE = 3;
  const WINDOWS = [10, 20, 30, 60];
  const FIRST = [0, 1, 3, 5, 10];
  const LIST_ROWS = 50;

  // ---------- Formatting (times are 'yyyy-MM-dd HH:mm:ss' on the reference clock) ----------

  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
  const parse = (stamp) => {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(stamp);
    return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  };
  const clock = (ms) => {
    const d = new Date(ms);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  };
  const into = (s) => `${Math.floor(s / 60)}:${pad(s % 60)}`;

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

  // A spell or ability name that says what it does on hover, when the spell catalog (spells.js) knows it.
  const described = new Map();
  function spell(name) {
    const node = el('span', { class: 'dt-spell' }, name);
    let asked = false;
    const hover = () => {
      const describe = window.ForgeSpells?.describe;
      if (!describe || asked) return;
      asked = true;
      if (!described.has(name)) described.set(name, new Promise((resolve) => resolve(describe(name))).catch(() => null));
      described.get(name).then((s) => {
        if (!s?.description) return;
        const lasts = typeof s.duration === 'number' ? (s.duration ? `Lasts ${s.duration} s` : '') : s.duration ? `Lasts ${s.duration}` : '';
        const facts = [lasts, s.classes?.length ? [s.classes].flat().join(', ') : ''].filter(Boolean);
        node.title = `${s.name ?? name}: ${s.description}${facts.length ? `\n${facts.join(' · ')}` : ''}`;
        node.classList.add('known');
      });
    };
    node.addEventListener('mouseenter', hover);
    return node;
  }

  // A landing's spell names several when they share its message ("Sour Brew / Sour Mist"): each says what it does.
  const spells = (label) => label.split(' / ').map((name, i) => [i ? ' / ' : '', spell(name)]);

  // ---------- State ----------

  let call = null;
  let key = null;            // a new object with every show, so an older merge's answers are dropped
  let root = null;
  let seen = false;          // the view has been on screen: only then are the fights' timelines loaded
  let observer = null;
  let loaded = new Map();    // fight number -> Promise of its DeathFight, or null for a raid built before the tab
  let drawing = 0;
  let last = null;           // what's drawn, for the end-to-end checks
  const view = { first: 0, player: '', window: 20, selected: null, more: false };

  function load(number) {
    if (!loaded.has(number)) {
      loaded.set(number, Promise.resolve(call('deaths', { number })).catch((error) => {
        loaded.delete(number);
        throw error;
      }));
    }
    return loaded.get(number);
  }

  function show(engineCall) {
    clear();
    call = engineCall;
    key = {};
    root = document.getElementById('deaths-view');
    if (!root) return;
    root.hidden = false;
    observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen = true;
      observer?.disconnect();
      observer = null;
      draw();
    });
    observer.observe(root);
    draw();
  }

  function clear() {
    observer?.disconnect();
    observer = null;
    call = key = last = null;
    seen = false;
    loaded = new Map();
    drawing++;
    Object.assign(view, { first: 0, player: '', selected: null, more: false });
    root = document.getElementById('deaths-view');
    if (root) {
      root.hidden = true;
      root.replaceChildren();
    }
  }

  function has(number, index) {
    if (!call) return Promise.resolve(false);
    return load(number).then((fight) => !!fight && (index === undefined || !!fight.deaths[index]?.ours), () => false);
  }

  function reveal(number, index) {
    document.dispatchEvent(new CustomEvent('forge:open', { detail: { tab: 'deaths', fight: number, death: index } }));
  }

  // 'forge:open' for this tab: show it, at a death if one is given (even one outside the pick or the filters).
  document.addEventListener('forge:open', (event) => {
    const d = event.detail ?? {};
    if (d.tab !== 'deaths' || !call || !root) return;
    root.hidden = false;
    seen = true;
    if (Number.isInteger(d.fight) && Number.isInteger(d.death)) view.selected = { fight: d.fight, index: d.death };
    draw().then(() => {
      const target = root.querySelector('.dt-detail') ?? root;
      target.scrollIntoView({ block: 'start' });
    });
  });
  document.addEventListener('forge:segments-pick', () => { if (call && seen) draw(); });
  // Pets' deaths shown or left out (pets.js): a pet's death the reader had open closes with the rest of them.
  document.addEventListener('forge:pets', () => {
    if (!call) return;
    const s = last?.selected;
    if (s && view.selected && s.fight === view.selected.fight && s.index === view.selected.index && pets()?.hideDeath(s.who)) view.selected = null;
    if (seen) draw();
  });

  // ---------- The list ----------

  const pets = () => window.ForgeViews.pets;

  const header = () => el('div', { class: 'dt-head' },
    el('h2', {}, 'Deaths'),
    el('p', { class: 'hint' }, 'What happened to each raider in the seconds before they died, as the logs saw it. EQ logs ' +
      'don\'t record hit points, so this is hits, heals, casts and what was said, not how much health was left.'));

  // The deaths in the pick that have a timeline (players, and pets when their deaths are shown), with their fight's
  // data, in time order.
  async function deaths(mine) {
    const picks = window.ForgeViews.segments?.picks?.();
    if (!picks) {
      // No pick yet: the picker is still loading, or there's nothing to pick (no fights, or a raid built before either).
      let first;
      try { first = await load(1); } catch { return mine === drawing ? [] : undefined; }
      return mine !== drawing ? undefined : first === null ? 'old' : null;
    }
    const numbers = [...new Set(picks.map((p) => p.fight))];
    const fights = new Map(await Promise.all(numbers.map(async (n) => [n, await load(n)])));
    if (mine !== drawing) return undefined;
    if (numbers.some((n) => fights.get(n) === null)) return 'old';
    const list = [];
    for (const p of picks) {
      const fight = fights.get(p.fight);
      const d = fight.deaths[p.index];
      if (d?.ours && (!p.pet || pets()?.deaths() !== false)) list.push(entry(fight, p.index, p.label, !!p.pet));
    }
    return list.sort((a, b) => a.at - b.at || a.fight.number - b.fight.number || a.index - b.index);
  }

  // A death; a pet's (pet) names its owner (owner), as the Summary's rows do.
  function entry(fight, index, label, pet) {
    const d = fight.deaths[index];
    const blow = d.blow >= 0 ? d.rows[d.blow] : null;
    const who = fight.names[d.who];
    return { fight, index, label, death: d, at: parse(fight.start) + d.at * 1000, who,
      killer: d.killer >= 0 ? fight.names[d.killer] : null, blow, pet, owner: pet ? pets()?.ownerOf(who) ?? null : null };
  }

  async function draw() {
    if (!root || !call) return;
    const mine = ++drawing;
    if (!seen) {
      root.replaceChildren(header(), el('p', { class: 'dt-loading' }, 'Loading when shown…'));
      return;
    }
    let list;
    try {
      list = await deaths(mine);
    } catch (error) {
      if (mine !== drawing || error?.cancelled) return;
      root.replaceChildren(header(), el('p', { class: 'notice error' }, `The deaths couldn't be loaded: ${error.message || error}`));
      return;
    }
    if (mine !== drawing || list === undefined) return;
    if (list === null) {
      root.replaceChildren(header(), el('p', { class: 'dt-loading' }, 'Waiting for the fight picker…'));
      return;
    }
    if (list === 'old') {
      last = { old: true, listed: [], selected: null };
      root.replaceChildren(header(), el('p', { class: 'notice' }, 'This raid was merged before the Deaths tab. It will ' +
        'appear after the raid\'s next rebuild; until then, a death in the Summary opens its short recap.'));
      return;
    }
    let selected = null;
    if (view.selected) {
      const s = view.selected;
      selected = list.find((x) => x.fight.number === s.fight && x.index === s.index) ?? null;
      if (!selected) {
        try {
          const fight = await load(s.fight);
          if (mine !== drawing) return;
          if (fight?.deaths[s.index]?.ours) {
            const e = entry(fight, s.index, null, !!pets()?.deadPet(fight.names[fight.deaths[s.index].who]));
            // A pet's death while they're left out (a link to it) shows as one, in or out of the pick.
            selected = { ...e, outside: pets()?.hideDeath(e.who) ? 'pet' : 'pick' };
          }
        } catch { /* the death stays unselected */ }
      }
    }
    render(list, selected);
  }

  function render(list, selected) {
    const players = [...new Set(list.map((d) => d.who))].sort((a, b) => a.localeCompare(b));
    if (view.player && !players.includes(view.player)) view.player = '';
    const ranks = new Map();
    const shown = list.filter((d) => {
      const n = (ranks.get(d.fight.number) ?? 0) + 1;
      ranks.set(d.fight.number, n);
      return (!view.first || n <= view.first) && (!view.player || d.who === view.player);
    });
    const rows = selected?.outside ? [selected, ...shown] : shown;
    const limit = view.more ? Infinity : LIST_ROWS;
    const isSelected = (d) => selected && d.fight.number === selected.fight.number && d.index === selected.index;
    const filters = el('div', { class: 'dt-filters' },
      el('label', {}, 'Show ', el('select', { class: 'dt-first', 'aria-label': 'Which deaths of each fight',
        onchange: (e) => { view.first = +e.target.value; view.more = false; draw(); } },
      FIRST.map((n) => el('option', { value: n, selected: view.first === n }, n ? `First ${n} of each fight` : 'Every death')))),
      el('label', {}, 'Player ', el('select', { class: 'dt-player', 'aria-label': 'Whose deaths',
        onchange: (e) => { view.player = e.target.value; view.more = false; draw(); } },
      el('option', { value: '', selected: !view.player }, 'Everyone'),
      players.map((p) => el('option', { value: p, selected: view.player === p }, p)))),
      el('label', {}, 'Totals over ', el('select', { class: 'dt-totals', 'aria-label': 'Damage taken and healing received over how many seconds before each death',
        onchange: (e) => { view.window = +e.target.value; draw(); } },
      WINDOWS.map((w) => el('option', { value: w, selected: view.window === w }, `the last ${w} s`)))),
      pets()?.checkbox('deaths') ?? null,
      el('span', { class: 'dt-count' }, `${plural(shown.length, 'death')}${shown.length < list.length ? ` of ${count(list.length)}` : ''} in the pick`));
    const table = rows.length === 0 ? el('p', { class: 'dt-empty' }, list.length ? 'No death matches the filters.' : 'Nobody died in the pick.') :
      el('div', { class: 'dt-scroll' }, el('table', { class: 'dt-list' },
        el('thead', {}, el('tr', {},
          el('th', { scope: 'col' }, 'Time'), el('th', { scope: 'col', class: 'num' }, 'Into fight'),
          el('th', { scope: 'col' }, 'Name'), el('th', { scope: 'col' }, 'Killing blow'), el('th', { scope: 'col' }, 'Killed by'),
          el('th', { scope: 'col', title: 'The last three hits before the death, newest first' }, 'Last hits'),
          el('th', { scope: 'col', class: 'num', title: `All the damage taken in the last ${view.window} seconds before the death` },
            'Damage taken', el('span', { class: 'dt-over' }, `last ${view.window} s`)),
          el('th', { scope: 'col', class: 'num', title: `All the healing received in the last ${view.window} seconds before the death` },
            'Healing received', el('span', { class: 'dt-over' }, `last ${view.window} s`)),
          el('th', { scope: 'col' }, 'Fight'))),
        el('tbody', {}, rows.slice(0, limit).map((d) => {
          const names = d.fight.names;
          const blow = d.blow;
          const last3 = lastHits(d);
          return el('tr', { class: `dt-row${d.pet ? ' pet' : ''}${isSelected(d) ? ' on' : ''}${d.outside ? ' outside' : ''}`,
            'data-death': `${d.fight.number}/${d.index}`, 'data-pet': d.pet, 'data-owner': d.owner,
            'aria-selected': isSelected(d) ? 'true' : 'false',
            onclick: () => { view.selected = { fight: d.fight.number, index: d.index }; draw(); } },
          el('td', { class: 'when' }, clock(d.at)),
          el('td', { class: 'num into' }, into(d.death.at)),
          el('td', { class: 'who', title: d.owner ? `${d.who}, ${d.owner}'s pet` : d.who }, el('button', { type: 'button', class: 'bd-link' }, d.who)),
          el('td', { class: 'blow' }, blow ? [blow[4] >= 0 ? spell(names[blow[4]]) : 'A hit', ' ',
            el('span', { class: 'amount' }, `${count(blow[5])}${blow[6] % 2 ? ' ✦' : ''}`)] : el('span', { class: 'muted' }, 'Not seen in any log')),
          el('td', { class: 'killer', title: d.killer ?? null }, d.killer ?? '—'),
          el('td', { class: 'hits', title: last3.hits.map((r) => `${r[0] ? `−${r[0]}s` : '0s'}  ${r[4] >= 0 ? names[r[4]] : 'A hit'} ` +
            `${count(r[5])}${r[6] % 2 ? ' (critical)' : ''}${r[2] >= 0 ? ` from ${names[r[2]]}` : ''}`).join('\n') || null },
          last3.groups.length ? last3.groups.map((g, i) => [i ? ', ' : '', g.named ? spell(g.label) : g.label, g.n > 1 ? ` ×${g.n}` : '']) :
            el('span', { class: 'muted' }, 'None seen')),
          total(d.death.taken, 'taken'),
          total(d.death.healed, 'healed'),
          el('td', { class: 'fight', title: `Fight ${d.fight.number}${d.label ? `: ${d.label}` : ''}` },
            d.outside === 'pet' ? 'A pet\'s death, left out' : d.outside ? 'Outside the pick' : d.label ?? `Fight ${d.fight.number}`));
        }))));
    const more = rows.length > limit ? el('button', { type: 'button', class: 'more',
      onclick: () => { view.more = true; draw(); } }, `Show all ${count(rows.length)}`) : null;
    root.replaceChildren(...[header(), filters, table, more, selected ? detail(selected) :
      rows.length ? el('p', { class: 'hint dt-pick' }, 'Pick a death to see its last seconds.') : null].filter(Boolean));
    last = {
      old: false,
      first: view.first,
      player: view.player,
      window: view.window,
      listed: shown.map((d) => ({ fight: d.fight.number, index: d.index, who: d.who, time: clock(d.at), hits: lastHits(d).text,
        taken: totalOf(d.death.taken), healed: totalOf(d.death.healed) })),
      selected: selected && { fight: selected.fight.number, index: selected.index, who: selected.who, window: view.window,
        rows: rowsIn(selected.death, view.window).map((r) => [...r]) }
    };
  }

  // The last three hits before a death, newest first, an ability hitting more than once counted once with how often.
  function lastHits(d) {
    const names = d.fight.names;
    const hits = d.death.rows.filter((r) => r[1] === HIT).slice(-3).reverse();
    const groups = [];
    for (const r of hits) {
      const label = r[4] >= 0 ? names[r[4]] : 'A hit';
      const g = groups.find((x) => x.label === label);
      if (g) g.n++;
      else groups.push({ label, n: 1, named: r[4] >= 0 });
    }
    return { hits, groups, text: groups.map((g) => g.n > 1 ? `${g.label} ×${g.n}` : g.label).join(', ') };
  }

  // Damage taken or healing received over the list's window (null, a blank cell, for a death without totals).
  const totalOf = (values) => Array.isArray(values) ? sum(values, view.window) : null;
  function total(values, cls) {
    const n = totalOf(values);
    return el('td', { class: `num ${cls}`, 'data-total': n }, n === null ? '' : n ? count(n) : el('span', { class: 'muted' }, 'None'));
  }

  // ---------- One death ----------

  const rowsIn = (d, seconds) => d.rows.filter((r) => r[0] <= seconds);
  const sum = (values, seconds) => values.slice(0, seconds + 1).reduce((n, v) => n + v, 0);

  function detail(d) {
    const death = d.death;
    const names = d.fight.names;
    const name = (i) => i >= 0 ? names[i] : null;
    const seconds = view.window;
    const rows = rowsIn(death, seconds);
    const taken = sum(death.taken, seconds);
    const healed = sum(death.healed, seconds);
    // Rows left out to keep the newest (DeathTimelines.MaxRows) still count in the totals: the running sums start there.
    let runTaken = taken - rows.reduce((n, r) => n + (r[1] === HIT ? r[5] : 0), 0);
    let runHealed = healed - rows.reduce((n, r) => n + (r[1] === HEAL ? r[5] : 0), 0);
    const capped = death.dropped > 0 && (death.rows.length === 0 || death.rows[0][0] <= seconds);

    const hits = rows.filter((r) => r[1] === HIT).sort((a, b) => b[5] - a[5]).slice(0, 3);
    const healers = new Map();
    for (const r of rows) if (r[1] === HEAL) {
      const h = name(r[2]) ?? 'No name in the log';
      const a = healers.get(h) ?? { amount: 0, heals: 0 };
      a.amount += r[5];
      a.heals++;
      healers.set(h, a);
    }
    // Only what the SpellBook calls beneficial (DeathTimelines.Buff): it can't tell a defensive from a buff or a heal they
    // cast on someone else, so the summary says what it knows.
    const helped = new Map();
    for (const r of rows) {
      if (r[2] === death.who && (r[1] === CAST || r[1] === ABILITY) && r[6] === BUFF && r[4] >= 0) {
        helped.set(names[r[4]], (helped.get(names[r[4]]) ?? 0) + 1);
      }
    }
    const others = rows.filter((r) => r[1] === DIED).length;
    const blow = death.blow >= 0 && death.rows[death.blow][0] <= seconds ? death.rows[death.blow] : null;
    const none = el('span', { class: 'muted' }, 'Not seen in any log');
    const line = (label, ...value) => el('div', { class: 'dt-fact' }, el('dt', {}, label), el('dd', {}, ...value));
    const summary = el('dl', { class: 'dt-summary' },
      line('Killing blow', blow ? [el('b', {}, blow[4] >= 0 ? spell(names[blow[4]]) : 'A hit', ` for ${count(blow[5])}${blow[6] % 2 ? ' (critical)' : ''}`),
        name(blow[2]) ? ` from ${name(blow[2])}` : ''] : none),
      line('Biggest hits', hits.length ? hits.map((r, i) => [i ? ', ' : '', r[4] >= 0 ? spell(names[r[4]]) : 'a hit', ` ${count(r[5])}`,
        name(r[2]) ? el('span', { class: 'muted' }, ` (${name(r[2])})`) : '']) : none),
      line(`Last ${seconds} s`, el('span', { class: 'dt-taken' }, `${count(taken)} taken`), ' vs ',
        el('span', { class: 'dt-healed' }, `${count(healed)} healed`)),
      line('Healers', healers.size ? [...healers].sort((a, b) => b[1].amount - a[1].amount).slice(0, 5).map(([h, a], i) =>
        [i ? ', ' : '', `${h} ${count(a.amount)}`, el('span', { class: 'muted' }, ` (${plural(a.heals, 'heal')})`)]) : none),
      line('Beneficial spells used', helped.size ? [...helped].map(([s, n], i) => [i ? ', ' : '', spell(s), n > 1 ? ` ×${n}` : '']) : none),
      others ? line('Others died', `${plural(others, 'raider')} in the window`) : null);

    // A second at a time, newest at the bottom.
    const groups = [];
    for (const r of rows) {
      const g = groups[groups.length - 1];
      if (g && g.before === r[0]) g.rows.push(r);
      else groups.push({ before: r[0], rows: [r] });
    }
    const describe = (r) => {
      const [, type, actor, other, ability, amount, detail] = r;
      const who = name(actor);
      const what = ability >= 0 ? names[ability] : null;
      const badge = (text, cls) => el('span', { class: `bd-kind ${cls}` }, text);
      switch (type) {
        case HIT: return [who ?? el('span', { class: 'muted' }, 'No name in the log'), ' ', what ? spell(what) : 'hit', ' ',
          badge(KINDS[detail >> 1], `k${detail >> 1}`)];
        case HEAL: return [who ?? el('span', { class: 'muted' }, 'No name in the log'), ' ', what ? spell(what) : 'healed', ' ',
          badge(HEALS[detail >> 1], `kh${detail >> 1}`)];
        case AVOIDED: return [`${who ?? 'Something'}'s ${(what ?? 'attack').toLowerCase()} `, el('b', {}, OUTCOMES[detail] ?? 'avoided')];
        case CAST: return [who === d.who ? 'Began casting ' : `${who} began casting `, el('b', {}, what ? spell(what) : 'a spell'),
          detail ? [' ', badge(SPELLS[detail], `s${detail}`)] : ''];
        case ABILITY: return [who === d.who ? 'Used ' : `${who} used `, el('b', {}, what ? spell(what) : 'an ability'),
          detail ? [' ', badge(SPELLS[detail], `s${detail}`)] : ''];
        case EFFECT:
        case OWN: return [detail === LINE ? el('i', {}, what ?? 'An effect') :
          [el('b', {}, what ? spells(what) : 'An effect'), amount ? ' landed' : ' wore off'], who ? ` (from ${who})` : '',
          detail && detail !== LINE ? [' ', badge(SPELLS[detail], `s${detail}`)] : '',
          type === OWN ? [' ', el('span', { class: 'bd-kind own', title: `Only ${d.who}'s own log shows this, so it's here ` +
            'only when they sent their log.' }, 'own log')] : ''];
        case INTERRUPT: return [el('b', {}, what ? spell(what) : 'A spell'), ' was interrupted'];
        case TAUNT: return [amount ? 'Taunted ' : 'Failed to taunt ', name(other) ?? 'a mob'];
        case KO: return [amount ? 'Knocked unconscious' : 'Came to'];
        case SPEECH: return [el('q', {}, what ?? `${who ?? 'Someone'} said something`)];
        case DIED: return [el('b', {}, name(other) ?? 'Someone'), ' died', who ? ` (killed by ${who})` : ''];
        default: return ['?'];
      }
    };
    const kind = ['hit', 'heal', 'avoided', 'cast', 'ability', 'effect', 'interrupt', 'taunt', 'ko', 'speech', 'died', 'effect own'];
    const body = groups.flatMap((g) => g.rows.map((r, i) => {
      if (r[1] === HIT) runTaken += r[5];
      if (r[1] === HEAL) runHealed += r[5];
      const amount = r[1] === HIT ? `−${count(r[5])}${r[6] % 2 ? ' ✦' : ''}` : r[1] === HEAL ? `+${count(r[5])}${r[6] % 2 ? ' ✦' : ''}` : '';
      const named = r[1] === SPEECH && r[3] === death.who;
      return el('tr', { class: `dt-${kind[r[1]]}${i === 0 ? ' first' : ''}${named ? ' named' : ''}${death.rows[death.blow] === r ? ' blow' : ''}`,
        'data-type': r[1] },
      el('td', { class: 'num when' }, i === 0 ? (g.before ? `−${g.before}s` : '0s') : ''),
      el('td', { class: 'what' }, describe(r)),
      el('td', { class: 'num amount' }, amount),
      el('td', { class: 'num run taken' }, count(runTaken)),
      el('td', { class: 'num run healed' }, count(runHealed)));
    }));
    const deathAt = clock(d.at);
    return el('section', { class: 'dt-detail', 'data-death': `${d.fight.number}/${d.index}` },
      el('div', { class: 'dt-detail-head' },
        el('h3', {}, `${d.who} died at ${deathAt}`),
        el('span', { class: 'muted' }, `${into(death.at)} into fight ${d.fight.number}${d.label ? ` (${d.label})` : ''}` +
          `${d.killer ? `, killed by ${d.killer}` : ''}`),
        el('div', { class: 'metric-tabs dt-window', role: 'group', 'aria-label': 'How far back' }, WINDOWS.map((w) =>
          el('button', { type: 'button', class: w === seconds ? 'on' : null, 'aria-pressed': w === seconds ? 'true' : 'false',
            'data-window': w, onclick: () => { view.window = w; draw(); } }, `${w} s`)))),
      summary,
      capped ? el('p', { class: 'hint dt-capped' }, `This minute had more than the ${count(death.rows.length)} lines kept: the ` +
        `oldest ${plural(death.dropped, 'line')} ${death.dropped === 1 ? 'isn\'t' : 'aren\'t'} listed, but the totals count them.`) : null,
      rows.length === 0 ? el('p', { class: 'dt-empty' }, `Nothing happened to ${d.who} in the last ${seconds} seconds that any log saw.`) :
        el('div', { class: 'dt-scroll' }, el('table', { class: 'dt-timeline' },
          el('thead', {}, el('tr', {},
            el('th', { scope: 'col', class: 'num' }, 'Before'), el('th', { scope: 'col' }, 'What happened'),
            el('th', { scope: 'col', class: 'num' }, 'Amount'), el('th', { scope: 'col', class: 'num' }, 'Taken so far'),
            el('th', { scope: 'col', class: 'num' }, 'Healed so far'))),
          el('tbody', {}, body),
          el('tfoot', {}, el('tr', {}, el('td', { class: 'num when' }, '0s'),
            el('td', { class: 'what' }, el('b', {}, `${d.who} died`), d.killer ? ` (killed by ${d.killer})` : ''),
            el('td', {}), el('td', { class: 'num run taken' }, count(taken)), el('td', { class: 'num run healed' }, count(healed)))))));
  }

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, { deaths: { show, clear, has, reveal, current: () => last } });
})();
