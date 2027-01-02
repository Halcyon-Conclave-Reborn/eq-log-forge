// EQ Log Forge page: the Crowd Control tab. Enchanters and bards mesmerize (mez) mobs to keep them out of a fight, and
// whoever hits or spells a mezzed mob wakes it: the game then tells everyone nearby "A gnoll has been awakened by Bob.".
// One raider waking several at once, with an area attack or spell, can bring a whole camp onto the raid, so those AE breaks
// come first. For the fights picked in the segment picker (segments.js; a mob picked alone keeps the breaks and mezzes on
// mobs of its name, an AE break that woke one of them whole), it shows the AE breaks ("Bob woke 4 mobs at once"), who woke
// mezzed mobs (a pet's break names the pet), whose mezzes landed and how they ended (woken, mezzed again, wore off) with
// how long the broken ones held, then every break and every mez in time order, how far into the fight (a minus before the
// pull), each with a link to the Events tab at that moment. Every fight's crowd control comes from the engine once
// (Core/CrowdControl.cs through Bridge.CrowdControl.cs, or a shared raid's cc-N.json).
// A spell name says what it does on hover when the spell catalog knows it (window.ForgeSpells, spells.js).
//
//   ForgeViews.cc.show(call) / clear(); current() is what's drawn, for the end-to-end checks (Tools/web-e2e/cc.cjs).
//   'forge:open' { tab: 'cc', player } opens the tab on that player's breaks.
(function () {
  'use strict';

  const TITLE = 'Crowd Control';
  const LIST_ROWS = 50, ALERT_ROWS = 12;
  // CrowdControl.AeSeconds, and how a mez ended (CrowdControl.Broken and the rest).
  const AE_SECONDS = 2;
  const BROKEN = 'broken', REMEZZED = 'remezzed', WORE_OFF = 'wore off';
  const OLD = `This raid was merged before the ${TITLE} tab existed. It will appear after the next merge, for example when ` +
    'someone adds a log.';

  // ---------- Formatting (times are 'yyyy-MM-dd HH:mm:ss' on the reference clock) ----------

  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
  const parse = (text) => {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(text ?? '');
    return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
  };
  const clock = (ms) => {
    const d = new Date(ms);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  };
  const stamp = (ms) => {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${clock(ms)}`;
  };
  // How far into the fight, a minus before the pull.
  const into = (s) => `${s < 0 ? '−' : ''}${Math.floor(Math.abs(s) / 60)}:${pad(Math.abs(s) % 60)}`;
  const span = (s) => s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${pad(s % 60)}s`;
  const byName = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' });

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

  // A spell name that says what it does on hover, when the spell catalog (spells.js) knows it.
  const described = new Map();
  function spell(name) {
    const node = el('span', { class: 'cc-spell' }, name);
    let asked = false;
    node.addEventListener('mouseenter', () => {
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
    });
    return node;
  }
  // A landing whose message several mezzes share names them all ("Dazzle / Mesmerize").
  const spells = (label) => label.split(' / ').map((name, i) => [i ? ' / ' : '', spell(name)]);

  // ---------- State ----------

  let call = null;
  let root = null;
  let watch = null;
  let visible = false;
  let dirty = true;
  let drawing = 0;
  let loaded = new Map();   // fight number -> Promise of its CcFight, or null for a raid built before the tab
  let shown = null;         // the pick's crowd control, as drawn
  let last = null;          // what's drawn, for the end-to-end checks
  const view = { player: '', ae: false, more: false, moreAlerts: false, moreLandings: false, landings: false };

  function load(number) {
    if (!loaded.has(number)) {
      loaded.set(number, Promise.resolve(call('cc', { number })).catch((error) => {
        loaded.delete(number);
        throw error;
      }));
    }
    return loaded.get(number);
  }

  const header = () => el('div', { class: 'cc-head' },
    el('h2', {}, TITLE),
    el('p', { class: 'hint' }, 'Mesmerized (mezzed) mobs, who woke them, and whose mezzes held. One raider waking several ' +
      'mezzed mobs at once, usually with an area attack or spell, can bring a whole camp onto the raid.'));
  const say = (text, kind = 'cc-loading') => root.replaceChildren(header(), el('p', { class: kind }, text));

  function show(engineCall) {
    clear();
    call = engineCall;
    root = document.getElementById('cc-view');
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
    call = shown = last = null;
    visible = false;
    dirty = true;
    loaded = new Map();
    drawing++;
    Object.assign(view, { player: '', ae: false, more: false, moreAlerts: false, moreLandings: false, landings: false });
    root = document.getElementById('cc-view');
    if (root) {
      root.hidden = true;
      root.replaceChildren();
    }
  }

  const onPick = () => {
    dirty = true;
    Object.assign(view, { more: false, moreAlerts: false, moreLandings: false });
    if (visible) draw();
  };
  // Every pick, the first (whole raid) one included; and a picker with nothing to pick (a raid page built before it).
  document.addEventListener('forge:segments-pick', onPick);
  document.addEventListener('forge:segments-ready', (event) => { if (!event.detail?.ok) onPick(); });
  // 'forge:open' for this tab: show it, on a player's breaks if one is named.
  document.addEventListener('forge:open', (event) => {
    const d = event.detail ?? {};
    if (d.tab !== 'cc' || !call || !root) return;
    visible = true;
    if (typeof d.player === 'string' && d.player !== view.player) {
      Object.assign(view, { player: d.player, more: false });
      if (shown && !dirty) {
        render(shown);
        return;
      }
      dirty = true;
    }
    if (dirty) draw();
  });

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
      // The picker is still loading; its first pick ('forge:segments-pick') draws this.
      dirty = true;
      say('Waiting for the fight picker…');
      return;
    }
    if (!pick || !pick.fights.length) {
      // Nothing picked, or nothing to pick: a raid page built before this tab says so rather than wait for a pick.
      const stored = await Promise.resolve(call('cc', { number: 1 })).then((d) => d !== null, () => true);
      if (mine !== drawing) return;
      shown = null;
      last = { old: !stored, fights: [] };
      say(stored ? 'Pick one or more fights in the fight picker above to see them here.' : OLD, 'notice');
      return;
    }
    if (!shown) say('Reading the fights…');
    let fights;
    try {
      fights = await Promise.all(pick.fights.map(async (f) => ({ number: f.number, mobs: f.mobs, data: await load(f.number) })));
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
      render(gather(pick, fights));
    } catch (error) {
      console.error(error);
      say(`${TITLE} couldn't be drawn: ${error.message || error}`, 'notice error');
    }
  }

  // ---------- The pick's crowd control ----------

  // The picked fights' breaks (a single break, or an AE break with all its mobs), mezzes and totals, in time order. A fight
  // picked whole adds its totals as the engine counted them; a mob picked alone counts what's kept of its fight.
  function gather(pick, list) {
    const seg = window.ForgeViews?.segments?.data?.();
    const events = [], landings = [];
    const players = new Map(), casters = new Map(), owners = new Map();
    let unnamed = 0, partial = false;
    const entry = (map, name, fresh) => map.get(name) ?? map.set(name, fresh()).get(name);
    const player = (name) => entry(players, name, () => ({ breaks: 0, ae: 0, woken: 0 }));
    const caster = (name) => entry(casters, name,
      () => ({ landed: 0, broken: 0, remezzed: 0, woreOff: 0, open: 0, held: 0, seen: 0 }));
    const fights = list.map((f) => ({ ...f, start: parse(f.data.start) })).sort((a, b) => a.start - b.start || a.number - b.number);
    for (const f of fights) {
      const d = f.data, names = d.names;
      const fight = { number: f.number, label: pick.labels?.[f.number] ?? `Fight ${f.number}`, start: f.start };
      let wanted = null;
      if (f.mobs) {
        partial = true;
        const mobs = seg?.fights?.find((s) => s.number === f.number)?.mobs ?? [];
        wanted = new Set(f.mobs.map((m) => mobs[m]?.name).filter(Boolean).map((n) => n.toLowerCase()));
      }
      const kept = (index) => !wanted || wanted.has(names[index].toLowerCase());
      for (const [pet, owner] of d.pets) owners.set(names[pet], names[owner]);

      const groups = d.groups.map((g) => ({ fight, at: g.at, until: g.until, by: names[g.by], ae: true, mobs: [] }));
      const breaks = [];
      for (const b of d.breaks) {
        const mob = { name: names[b.mob], at: b.at, index: b.mob };
        if (b.group >= 0) groups[b.group].mobs.push(mob);
        else breaks.push({ fight, at: b.at, until: b.at, by: b.by >= 0 ? names[b.by] : null, ae: false, mobs: [mob] });
      }
      const keep = [...breaks, ...groups].filter((e) => e.mobs.some((m) => kept(m.index)));
      events.push(...keep);
      unnamed += keep.filter((e) => !e.by).length;
      if (wanted) {
        for (const e of keep.filter((x) => x.by)) {
          const p = player(e.by);
          p.breaks++;
          if (e.ae) p.ae++;
          p.woken += e.mobs.length;
        }
      } else {
        for (const row of d.players) {
          const p = player(names[row.name]);
          p.breaks += row.breaks;
          p.ae += row.ae;
          p.woken += row.woken;
        }
      }

      const mezzes = d.landings.filter((l) => kept(l.mob)).map((l) => ({ fight, at: l.at, mob: names[l.mob],
        spell: l.spell >= 0 ? names[l.spell] : null, message: names[l.message], caster: l.caster >= 0 ? names[l.caster] : null,
        end: l.end, held: l.held, by: l.by >= 0 ? names[l.by] : null, seen: !!l.seen }));
      landings.push(...mezzes);
      if (wanted) {
        for (const l of mezzes) {
          const c = caster(l.caster ?? '');
          c.landed++;
          if (l.end === BROKEN) {
            c.broken++;
            c.held += l.held;
          } else if (l.end === REMEZZED) c.remezzed++;
          else if (l.end === WORE_OFF) c.woreOff++;
          else c.open++;
          if (l.seen) c.seen++;
        }
      } else {
        for (const row of d.casters) {
          const c = caster(row.name >= 0 ? names[row.name] : '');
          for (const k of ['landed', 'broken', 'remezzed', 'woreOff', 'open', 'held', 'seen']) c[k] += row[k] ?? 0;
        }
      }
    }
    const order = (a, b) => (a.fight.start + a.at * 1000) - (b.fight.start + b.at * 1000) || a.fight.number - b.fight.number;
    events.sort(order);
    landings.sort(order);
    return {
      fights: fights.map((f) => f.number), partial, events, landings, owners, unnamed,
      players: [...players].map(([name, p]) => ({ name, ...p }))
        .sort((a, b) => b.woken - a.woken || b.ae - a.ae || byName(a.name, b.name)),
      casters: [...casters].map(([name, c]) => ({ name: name || null, ...c }))
        .sort((a, b) => (a.name === null) - (b.name === null) || b.landed - a.landed || byName(a.name ?? '', b.name ?? ''))
    };
  }

  // ---------- Drawing ----------

  const when = (fight, at) => fight.start + at * 1000;
  const pet = (owners, name) => owners.has(name) ? el('span', { class: 'cc-pet' }, `${owners.get(name)}'s pet`) : null;
  const th = (text, cls, title) => el('th', { scope: 'col', class: cls ?? null, title: title ?? null }, text);
  // A break's mobs, a name woken more than once counted: "a gnoll ×3, a gnoll pup".
  function mobs(list) {
    const counts = new Map();
    for (const m of list) counts.set(m.name, (counts.get(m.name) ?? 0) + 1);
    return [...counts].map(([name, n]) => n > 1 ? `${name} ×${n}` : name).join(', ');
  }
  // The Events tab at that moment, marking the break's or landing's own row there (a busy second holds hundreds of rows).
  function eventsLink(fight, at, mark) {
    const moment = stamp(when(fight, at));
    return el('button', { type: 'button', class: 'cc-go', title: `Open the Events tab at ${moment.slice(11)}`,
      onclick: () => document.dispatchEvent(new CustomEvent('forge:open', { detail: { tab: 'events', fight: fight.number, at: moment, mark } })) },
    'Events');
  }
  const breakMark = (e) => ({ kind: 'mez', actor: e.by ?? '', target: e.mobs[0].name });
  const more = (n, flag) => el('button', { type: 'button', class: 'more', onclick: () => { view[flag] = true; render(shown); } },
    `Show all ${count(n)}`);

  function render(got) {
    shown = got;
    const { events, landings, owners, players, casters, unnamed, partial, fights } = got;
    const many = fights.length > 1;
    const breakers = players.map((p) => p.name);
    if (view.player && !breakers.includes(view.player)) view.player = '';
    const ae = events.filter((e) => e.ae);
    const listed = events.filter((e) => (!view.player || e.by === view.player) && (!view.ae || e.ae));
    const parts = [header()];
    if (partial) {
      parts.push(el('p', { class: 'cc-scope' }, 'Only the mobs picked: their mez breaks and mezzes. A mob woken together with ' +
        'others shows with all of them.'));
    }
    if (!events.length && !landings.length) {
      parts.push(el('p', { class: 'cc-empty' }, 'No mez breaks and no mezzes landing in the pick.'));
    } else {
      parts.push(stats(events, ae, landings, players),
        alerts(ae, owners),
        el('div', { class: 'cc-panels' }, breakersTable(players, unnamed, owners), castersTable(casters)),
        breaksList(events, listed, breakers, many, owners),
        landingsList(landings, many, owners));
    }
    parts.push(el('p', { class: 'cc-source' }, 'Where this comes from: the game\'s own "… has been awakened by …" lines, which ' +
      'every log nearby has, and the lines others see when a mez lands ("… gazes happily into space."), credited to whoever ' +
      'began casting a mez just before. A mez wore off when its caster\'s own log says so, if they sent it; otherwise how ' +
      'long it held is an estimate.'));
    root.replaceChildren(...parts.filter(Boolean));
    last = {
      old: false, partial, fights,
      breaks: events.flatMap((e) => e.mobs.map((m) => ({ fight: e.fight.number, time: stamp(when(e.fight, m.at)), at: m.at,
        mob: m.name, by: e.by, ae: e.ae }))).sort((a, b) => a.time.localeCompare(b.time) || a.fight - b.fight),
      groups: ae.map((e) => ({ fight: e.fight.number, time: stamp(when(e.fight, e.at)), at: e.at, until: e.until, by: e.by,
        mobs: e.mobs.map((m) => m.name) })),
      players: players.map((p) => ({ ...p, owner: owners.get(p.name) ?? null })), unnamed,
      casters: casters.map((c) => ({ ...c })),
      landings: landings.map((l) => ({ fight: l.fight.number, time: stamp(when(l.fight, l.at)), at: l.at, mob: l.mob, spell: l.spell,
        message: l.message, caster: l.caster, end: l.end, held: l.held, by: l.by, seen: l.seen })),
      player: view.player, aeOnly: view.ae, listed: listed.length
    };
  }

  function stats(events, ae, landings, players) {
    const woken = events.reduce((n, e) => n + e.mobs.length, 0);
    const together = ae.reduce((n, e) => n + e.mobs.length, 0);
    const broken = landings.filter((l) => l.end === BROKEN);
    const held = broken.reduce((n, l) => n + l.held, 0);
    const casters = new Set(landings.filter((l) => l.caster).map((l) => l.caster)).size;
    const stat = (kind, k, v, s, title) => el('div', { class: `cc-stat ${kind}`, title: title ?? null },
      el('div', { class: 'k' }, k), el('div', { class: 'v' }, v), el('div', { class: 's' }, s));
    return el('div', { class: 'cc-stats' },
      stat('breaks', 'Mobs woken', count(woken), players.length ? `by ${plural(players.length, 'mez breaker')}` : 'no mez broken',
        'Mezzed mobs woken by a hit or a spell'),
      stat('ae', 'Woke several at once', count(ae.length), ae.length ? `${plural(together, 'mob')} woken that way` : 'nobody did',
        `Times one raider or pet woke two or more mezzed mobs within ${AE_SECONDS} seconds`),
      stat('landed', 'Mezzes landed', count(landings.length),
        casters ? `by ${plural(casters, 'caster')}` : landings.length ? 'casters not known' : 'none seen'),
      stat('held', 'Held before a break', broken.length ? span(Math.round(held / broken.length)) : '—',
        broken.length ? `on average, ${plural(broken.length, 'mez', 'mezzes')} woken` : 'no mez woken',
        'How long a mez lasted before someone woke the mob, on average'));
  }

  function alerts(ae, owners) {
    if (!ae.length) return el('p', { class: 'cc-calm' }, 'Nobody woke two or more mezzed mobs at once.');
    const limit = view.moreAlerts ? Infinity : ALERT_ROWS;
    return el('section', { class: 'cc-alerts' },
      el('h3', {}, el('span', { class: 'cc-warn', 'aria-hidden': 'true' }, '⚠'), `Woke several mobs at once: ${plural(ae.length, 'time')}`),
      el('ul', {}, ae.slice(0, limit).map((e) => el('li', { class: 'cc-alert', 'data-fight': e.fight.number, 'data-at': e.at,
        'data-by': e.by, 'data-mobs': e.mobs.length },
      el('span', { class: 'cc-when', title: `Fight ${e.fight.number}: ${e.fight.label}` }, clock(when(e.fight, e.at)),
        el('span', { class: 'cc-into' }, e.at < 0 ? `${into(-e.at)} before fight ${e.fight.number}'s pull`
          : `${into(e.at)} into fight ${e.fight.number}`)),
      el('span', { class: 'cc-what' }, el('b', {}, e.by), pet(owners, e.by), ` woke ${e.mobs.length} mobs at once: `,
        el('span', { class: 'cc-mobs' }, mobs(e.mobs))),
      eventsLink(e.fight, e.at, breakMark(e))))),
      ae.length > limit ? more(ae.length, 'moreAlerts') : null);
  }

  function pickPlayer(name) {
    Object.assign(view, { player: view.player === name ? '' : name, more: false });
    render(shown);
    const list = root.querySelector('.cc-breaks');
    const box = list?.getBoundingClientRect();
    if (view.player && box && (box.top < 0 || box.top > window.innerHeight - 80)) list.scrollIntoView({ block: 'start' });
  }

  function breakersTable(players, unnamed, owners) {
    const body = players.map((p) => el('tr', { class: `cc-player${view.player === p.name ? ' on' : ''}`, 'data-player': p.name,
      'data-woken': p.woken, 'data-breaks': p.breaks, 'data-ae': p.ae, title: `Show only ${p.name}'s breaks below`,
      onclick: () => pickPlayer(p.name) },
    el('td', { class: 'name' }, el('button', { type: 'button', class: 'cc-name' }, p.name), pet(owners, p.name)),
    el('td', { class: 'num' }, count(p.woken)),
    el('td', { class: 'num' }, count(p.breaks)),
    el('td', { class: `num${p.ae ? ' warn' : ' muted'}` }, p.ae ? count(p.ae) : '—')));
    if (unnamed) {
      body.push(el('tr', { class: 'cc-unnamed', title: 'The game said the mob was awakened, but not by whom' },
        el('td', { class: 'name muted' }, 'Not named by the game'), el('td', { class: 'num' }, count(unnamed)),
        el('td', { class: 'num' }, count(unnamed)), el('td', { class: 'num muted' }, '—')));
    }
    return el('section', { class: 'cc-panel' },
      el('h3', {}, 'Who woke mezzed mobs'),
      body.length ? el('div', { class: 'cc-scroll' }, el('table', { class: 'cc-table cc-breakers' },
        el('thead', {}, el('tr', {}, th('Name'), th('Mobs woken', 'num', 'Mezzed mobs they woke'),
          th('Breaks', 'num', 'Times they broke mez; waking several mobs at once counts once'),
          th('At once', 'num', `Times they woke two or more mezzed mobs within ${AE_SECONDS} seconds`))),
        el('tbody', {}, body))) : el('p', { class: 'cc-empty' }, 'No mez broken in the pick.'));
  }

  function castersTable(casters) {
    const open = casters.some((c) => c.open);
    return el('section', { class: 'cc-panel' },
      el('h3', {}, 'Whose mezzes landed'),
      casters.length ? el('div', { class: 'cc-scroll' }, el('table', { class: 'cc-table cc-casters' },
        el('thead', {}, el('tr', {}, th('Caster'), th('Landed', 'num', 'Mezzes that landed on a mob'),
          th('Woken', 'num', 'Mezzes someone broke by waking the mob'),
          th('Mezzed again', 'num', 'Mezzes renewed before they broke or wore off'),
          th('Wore off', 'num', 'Mezzes not seen woken or renewed: their caster\'s log said they wore off, or they likely ran ' +
            'their full length'),
          open ? th('No end seen', 'num', 'Mezzes not seen woken or renewed, of a spell whose length isn\'t known') : null,
          th('Held before a break', 'num', 'How long the woken ones lasted, on average'))),
        el('tbody', {}, casters.map((c) => el('tr', { 'data-caster': c.name ?? '', 'data-landed': c.landed, 'data-broken': c.broken,
          'data-remezzed': c.remezzed, 'data-wore-off': c.woreOff, 'data-open': c.open, 'data-held': c.held, 'data-seen': c.seen },
        el('td', { class: `name${c.name ? '' : ' muted'}`, title: c.name ? null : 'The logs saw these mezzes land, but not who cast them' },
          c.name ?? 'Not known'),
        el('td', { class: 'num' }, count(c.landed)),
        el('td', { class: 'num' }, count(c.broken)),
        el('td', { class: 'num' }, count(c.remezzed)),
        el('td', { class: 'num', title: c.seen ? `${count(c.seen)} of them when ${c.name ?? 'their caster'}'s own log said` : null },
          count(c.woreOff)),
        open ? el('td', { class: 'num' }, count(c.open)) : null,
        el('td', { class: 'num' }, c.broken ? span(Math.round(c.held / c.broken)) : '—')))))) :
        el('p', { class: 'cc-empty' }, 'No mez seen landing in the pick.'));
  }

  function breaksList(events, listed, breakers, many, owners) {
    const limit = view.more ? Infinity : LIST_ROWS;
    const filters = el('div', { class: 'cc-filters' },
      el('label', {}, 'Woken by ', el('select', { class: 'cc-who', 'aria-label': 'Whose mez breaks',
        onchange: (e) => { Object.assign(view, { player: e.target.value, more: false }); render(shown); } },
      el('option', { value: '', selected: !view.player }, 'Everyone'),
      breakers.slice().sort(byName).map((p) => el('option', { value: p, selected: view.player === p }, p)))),
      el('label', { class: 'cc-check' }, el('input', { type: 'checkbox', class: 'cc-ae-only', checked: view.ae,
        onchange: (e) => { Object.assign(view, { ae: e.target.checked, more: false }); render(shown); } }), 'Only several at once'),
      el('span', { class: 'cc-count' }, `${plural(listed.length, 'break')}${listed.length < events.length ? ` of ${count(events.length)}` : ''}`));
    const table = !listed.length ? el('p', { class: 'cc-empty' }, events.length ? 'No break matches the filters.' : 'No mez broken in the pick.') :
      el('div', { class: 'cc-scroll tall' }, el('table', { class: 'cc-table cc-list' },
        el('thead', {}, el('tr', {}, th('Time'), th('Into fight', 'num', 'How far into the fight; a minus is before the pull'),
          th('Mob woken'), th('Woken by'), many ? th('Fight') : null, th('', 'go'))),
        el('tbody', {}, listed.slice(0, limit).map((e) => el('tr', { class: `cc-break${e.ae ? ' ae' : ''}`, 'data-fight': e.fight.number,
          'data-at': e.at, 'data-by': e.by ?? '', 'data-mobs': e.mobs.length },
        el('td', { class: 'when' }, clock(when(e.fight, e.at))),
        el('td', { class: 'num into' }, into(e.at)),
        el('td', { class: 'mob', title: e.ae ? mobs(e.mobs) : null }, e.ae ? [el('span', { class: 'cc-at-once' }, `${e.mobs.length} at once`), ' ', mobs(e.mobs)] : e.mobs[0].name),
        el('td', { class: 'by' }, e.by ? [e.by, pet(owners, e.by)] : el('span', { class: 'muted', title: 'The game didn\'t say who woke it' }, '—')),
        many ? el('td', { class: 'fight', title: `Fight ${e.fight.number}: ${e.fight.label}` }, e.fight.label) : null,
        el('td', { class: 'go' }, eventsLink(e.fight, e.at, breakMark(e))))))));
    return el('section', { class: 'cc-breaks' },
      el('h3', {}, 'Every mez break'),
      filters, table, listed.length > limit ? more(listed.length, 'more') : null);
  }

  function ended(l) {
    if (l.end === BROKEN) return el('span', { class: 'cc-end broken' }, l.by ? `Woken by ${l.by} after ${span(l.held)}` : `Woken after ${span(l.held)}`);
    if (l.end === REMEZZED) return el('span', { class: 'cc-end again', title: 'Mezzed again before it broke or wore off' }, `Mezzed again after ${span(l.held)}`);
    if (l.end === WORE_OFF) {
      if (l.seen) {
        return el('span', { class: 'cc-end off', title: `${l.caster ? `${l.caster}'s` : 'Its caster\'s'} own log says when it wore off` },
          `Wore off after ${span(l.held)}`);
      }
      return el('span', { class: 'cc-end off', title: `Not seen woken or mezzed again, so it likely ran its full ${l.held} seconds` },
        `Likely wore off after ${span(l.held)}`);
    }
    return el('span', { class: 'cc-end open muted', title: 'Not seen woken or mezzed again, and how long this mez lasts isn\'t known' }, 'No end seen');
  }

  function landingsList(landings, many, owners) {
    if (!landings.length) return null;
    const limit = view.moreLandings ? Infinity : LIST_ROWS;
    return el('details', { class: 'cc-landings', open: view.landings, ontoggle: (e) => { view.landings = e.target.open; } },
      el('summary', {}, `Every mez that landed (${count(landings.length)})`),
      el('div', { class: 'cc-scroll tall' }, el('table', { class: 'cc-table cc-list' },
        el('thead', {}, el('tr', {}, th('Time'), th('Into fight', 'num', 'How far into the fight; a minus is before the pull'),
          th('Mob'), th('Spell'), th('Cast by'), th('How it ended'), many ? th('Fight') : null, th('', 'go'))),
        el('tbody', {}, landings.slice(0, limit).map((l) => el('tr', { class: 'cc-landing', 'data-fight': l.fight.number, 'data-at': l.at,
          'data-caster': l.caster ?? '', 'data-end': l.end },
        el('td', { class: 'when' }, clock(when(l.fight, l.at))),
        el('td', { class: 'num into' }, into(l.at)),
        el('td', { class: 'mob' }, l.mob),
        el('td', { class: 'spell' }, l.spell ? spells(l.spell) : el('span', { class: 'muted', title: `The logs saw "${l.mob}${l.message}", which several mez spells say` }, 'Not known')),
        el('td', { class: 'by' }, l.caster ? [l.caster, pet(owners, l.caster)] : el('span', { class: 'muted', title: 'Nobody was seen beginning this mez just before it landed' }, 'Not known')),
        el('td', { class: 'end' }, ended(l)),
        many ? el('td', { class: 'fight', title: `Fight ${l.fight.number}: ${l.fight.label}` }, l.fight.label) : null,
        el('td', { class: 'go' }, eventsLink(l.fight, l.at, { kind: 'effect', target: l.mob }))))))),
      landings.length > limit ? more(landings.length, 'moreLandings') : null);
  }

  window.ForgeViews = window.ForgeViews || {};
  window.ForgeViews.cc = { show, clear, current: () => last };
})();
