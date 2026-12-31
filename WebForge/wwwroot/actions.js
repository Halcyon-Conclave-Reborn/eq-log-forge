// EQ Log Forge page: what the Abilities tab (abilities.js) and the Buffs & Debuffs tab (buffs.js) share. Both read each
// picked fight's casts, abilities, interrupts and spell effects (Core/RaidActions.cs through Bridge.Actions.cs, or a
// shared raid's actions-N.json) once per merge, keep the picked stretches of it (a mob picked alone is its stretch of the
// fight, as the segment picker has it) and draw lanes over the picked time, like Warcraft Logs' casts timeline: the picked
// stretches side by side, each a little apart.
//
//   window.ForgeActions: { el, count, plural, duration, clock, stamp, parse, load(pick), lanes(options), view(options),
//     tip(event, text), untip() (the lanes' tooltip, for other drawings) }
(function () {
  'use strict';

  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
  const duration = (s) => {
    s = Math.round(s);
    return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${pad(s % 60)}s` : `${Math.floor(s / 3600)}h ${pad(Math.floor(s / 60) % 60)}m`;
  };
  const parse = (text) => {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(text);
    return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  };
  const clock = (ms) => {
    const d = new Date(ms);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  };
  const stamp = (ms) => {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${clock(ms)}`;
  };

  function el(tag, attrs = {}, ...children) {
    const svg = ['svg', 'g', 'rect', 'line', 'text', 'path'].includes(tag);
    const node = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.setAttribute('class', value);
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  // ---------- The pick's data ----------

  const loaded = new WeakMap();   // key (the merge's segment data) -> Map(fight number -> Promise of its actions)

  function fight(call, key, number) {
    if (!loaded.has(key)) loaded.set(key, new Map());
    const fights = loaded.get(key);
    if (!fights.has(number)) {
      fights.set(number, Promise.resolve(call('actions', { number })).catch((error) => {
        fights.delete(number);
        throw error;
      }));
    }
    return fights.get(number);
  }

  // The pick (ForgeViews.segments.breakdown()) as its fights in time order, each with its data and its picked stretches
  // as [from, to) seconds after the fight's start; null when the raid was merged before these tabs.
  async function load(pick) {
    const seg = window.ForgeViews?.segments?.data?.();
    const fights = await Promise.all(pick.fights.map(async (f) => {
      const data = await fight(pick.call, pick.key, f.number);
      if (!data) return null;
      const start = parse(data.start);
      let ranges = [[0, data.seconds]];
      const mobs = seg?.fights?.find((s) => s.number === f.number)?.mobs;
      if (f.mobs && mobs) {
        ranges = f.mobs.map((m) => [(parse(mobs[m].start) - start) / 1000, (parse(mobs[m].end) - start) / 1000 + 1])
          .sort((a, b) => a[0] - b[0]).reduce((list, r) => {
            const last = list[list.length - 1];
            if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
            else list.push([...r]);
            return list;
          }, []);
      }
      return { number: f.number, label: pick.labels?.[f.number] ?? `Fight ${f.number}`, data, start, ranges,
        inside: (at) => ranges.some(([a, b]) => at >= a && at < b) };
    }));
    if (fights.some((f) => !f)) return null;
    fights.sort((a, b) => a.start - b.start);
    const pieces = fights.flatMap((f) => f.ranges.map(([a, b]) => ({ from: f.start + a * 1000, to: f.start + b * 1000 })));
    return { fights, pieces, seconds: pieces.reduce((n, p) => n + (p.to - p.from) / 1000, 0), whole: pick.fights.every((f) => !f.mobs) };
  }

  // ---------- Lanes over the picked time ----------

  const LABEL = 190, LANE = 20, TOP = 24, GAP = 8, RIGHT = 14;

  let tip = null, hovered = null;
  function showTip(event, text) {
    if (!tip) tip = document.body.appendChild(el('div', { class: 'tl-tip ac-tip', role: 'tooltip' }));
    tip.textContent = text;
    tip.hidden = false;
    const x = Math.min(event.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
    const y = event.clientY + 16 + tip.offsetHeight > window.innerHeight ? event.clientY - tip.offsetHeight - 10 : event.clientY + 16;
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }
  const hideTip = () => { if (tip) tip.hidden = true; };

  // ---------- What a spell does (wwwroot/spells.js, the game's spell catalog) ----------

  // A spell or ability's description as tooltip text, or '' when there's no catalog or it doesn't know the name. "A / B"
  // (a message several spells share) describes each of them.
  const described = new Map();
  function describe(name) {
    if (!name) return Promise.resolve('');
    if (!described.has(name)) {
      const ask = window.ForgeSpells?.describe;
      const one = (n) => ask ? Promise.resolve().then(() => ask(n)).then(spellText, () => '') : Promise.resolve('');
      const parts = name.split(' / ').map((n) => n.trim()).filter(Boolean);
      described.set(name, parts.length < 2 ? one(name) : Promise.all(parts.map(one)).then((texts) => {
        const told = parts.map((n, i) => texts[i] && `${n}:\n${texts[i]}`).filter(Boolean);
        return told.length ? [`One of ${parts.length} spells with the same message.`, ...told].join('\n\n') : '';
      }));
    }
    return described.get(name);
  }
  function spellText(s) {
    if (!s) return '';
    const parts = [];
    if (s.duration) parts.push(`Lasts ${typeof s.duration === 'number' ? duration(s.duration) : s.duration}`);
    if (s.beneficial === true || s.beneficial === 1) parts.push('Beneficial');
    else if (s.beneficial === false || s.beneficial === 0) parts.push('Detrimental');
    const classes = Array.isArray(s.classes) ? s.classes.join(', ') : s.classes;
    if (classes) parts.push(classes);
    return [s.description, parts.join(' · ')].filter(Boolean).join('\n');
  }
  const known = new Map();   // name -> resolved text, for tooltips drawn on mousemove
  function withSpell(text, name, again) {
    if (!name) return text;
    if (known.has(name)) return known.get(name) ? `${text}\n\n${known.get(name)}` : text;
    describe(name).then((d) => { known.set(name, d); if (d) again(); });
    return text;
  }
  // HTML elements with data-spell (names in tables) get the description as their title the first time they're hovered.
  document.addEventListener('pointerover', (event) => {
    const node = event.target.closest?.('.ac-card [data-spell]:not([data-described])');
    if (!node || node instanceof SVGElement) return;
    node.setAttribute('data-described', '');
    describe(node.dataset.spell).then((d) => {
      if (d) node.title = `${node.dataset.spell}\n${d}`;
    });
  });

  // rows: [{ label, title, spell, cls, lane, indent, on, onclick, bars: [{ from, to, tip, spell, cls }], ticks: [{ at, tip, spell, cls }] }],
  // times in ms on the reference clock; anything outside the picked stretches is left out. lane is a class for the whole
  // lane (a group's heading, an empty lane), indent sets its label in under a heading. Returns the chart, which redraws
  // to its width.
  function lanes({ rows, pieces, empty }) {
    const box = el('div', { class: 'ac-chart' });
    let width = 0;
    function draw() {
      const w = Math.max(520, Math.floor(box.clientWidth || 900));
      if (w === width) return;
      width = w;
      const span = pieces.reduce((n, p) => n + (p.to - p.from), 0) || 1;
      const room = w - LABEL - RIGHT - GAP * Math.max(0, pieces.length - 1);
      let left = LABEL;
      const placed = pieces.map((p) => {
        const piece = { ...p, x: left, w: (p.to - p.from) / span * room };
        left += piece.w + GAP;
        return piece;
      });
      const x = (ms) => {
        for (const p of placed) if (ms >= p.from && ms < p.to) return p.x + (ms - p.from) / (p.to - p.from) * p.w;
        return null;
      };
      const height = TOP + rows.length * LANE + 6;
      const svg = el('svg', { width: w, height, viewBox: `0 0 ${w} ${height}`, role: 'img' });
      // The time axis: each stretch's start, then a clock every so often, never crowding the last label.
      let lastX = -Infinity;
      for (const p of placed) {
        svg.append(el('rect', { class: 'ac-piece', x: p.x, y: TOP - 2, width: Math.max(1, p.w), height: rows.length * LANE + 4, rx: 3 }));
        const every = Math.max(1, Math.ceil((p.to - p.from) / 1000 / Math.max(1, p.w / 110)));
        const step = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].find((s) => s >= every) ?? 3600;
        for (let s = 0; s * 1000 < p.to - p.from; s += step) {
          const at = p.x + s * 1000 / (p.to - p.from) * p.w;
          if (at - lastX < 70 || at > p.x + p.w - 40 && s > 0) continue;
          lastX = at;
          svg.append(el('line', { class: 'ac-grid', x1: at, x2: at, y1: TOP - 6, y2: TOP + rows.length * LANE }),
            el('text', { class: 'ac-axis', x: at + 3, y: TOP - 9 }, clock(p.from + s * 1000)));
        }
      }
      rows.forEach((row, i) => {
        const y = TOP + i * LANE;
        const g = el('g', { class: `ac-lane${row.on ? ' on' : ''}${row.onclick ? ' link' : ''}${row.lane ? ` ${row.lane}` : ''}` });
        if (row.onclick) g.addEventListener('click', row.onclick);
        g.append(el('rect', { class: 'ac-row', x: 0, y, width: w, height: LANE }));
        const room = row.indent ? 24 : 26;
        const text = row.label.length > room ? `${row.label.slice(0, room - 1)}…` : row.label;
        g.append(el('text', { class: `ac-label${row.cls ? ` ${row.cls}` : ''}`, x: row.indent ? 22 : 8, y: y + 14, 'data-tip': row.title ?? row.label,
          'data-spell': row.spell }, text));
        for (const b of row.bars ?? []) {
          for (const p of placed) {
            const from = Math.max(b.from, p.from), to = Math.min(b.to, p.to);
            if (to <= from) continue;
            g.append(el('rect', { class: `ac-bar ${b.cls ?? ''}`, x: x(from), y: y + 4, width: Math.max(1.5, (to - from) / (p.to - p.from) * p.w),
              height: LANE - 8, rx: 2, 'data-tip': b.tip, 'data-spell': b.spell }));
          }
        }
        for (const t of row.ticks ?? []) {
          const at = x(t.at);
          if (at === null) continue;
          g.append(el('rect', { class: `ac-tick ${t.cls ?? ''}`, x: at - 1, y: y + 3, width: 2.5, height: LANE - 6, 'data-tip': t.tip, 'data-spell': t.spell }));
        }
        svg.append(g);
      });
      if (!rows.length) svg.append(el('text', { class: 'ac-axis', x: LABEL, y: TOP + 14 }, empty ?? 'Nothing to show.'));
      svg.addEventListener('mousemove', (event) => {
        const node = event.target;
        const text = node.getAttribute?.('data-tip');
        if (!text) { hideTip(); return; }
        const spell = node.getAttribute('data-spell');
        showTip(event, withSpell(text, spell, () => { if (hovered === node && tip && !tip.hidden) showTip(event, withSpell(text, spell, () => {})); }));
        hovered = node;
      });
      svg.addEventListener('mouseleave', () => { hovered = null; hideTip(); });
      box.replaceChildren(svg);
    }
    new ResizeObserver(() => requestAnimationFrame(draw)).observe(box);
    requestAnimationFrame(draw);
    return box;
  }

  // ---------- A view on the pick ----------

  // Shows a report view in root: draws(state, got) whenever the pick changes while it's in view (an IntersectionObserver
  // tells, with or without the tab shell), and opens what 'forge:open' names for it. Returns { show, clear, redraw }.
  function view({ name, title, draw, open }) {
    let root = null, call = null, visible = false, token = 0, dirty = true, watch = null;
    const state = {};
    const loading = (text) => root.replaceChildren(el('h2', {}, title), el('p', { class: 'ac-loading' }, text));

    async function render() {
      if (!root || !visible) return;
      dirty = false;
      const mine = ++token;
      const segments = window.ForgeViews?.segments;
      const pick = segments?.breakdown?.();
      if (!pick && segments?.ready && !segments.ready()) {
        // The picker is still loading; its first pick ('forge:segments-pick') draws this.
        dirty = true;
        loading('Waiting for the fight picker…');
        return;
      }
      if (!pick || !pick.fights.length) {
        // A raid page built before these tabs: say so rather than wait for a pick.
        const stored = call ? await Promise.resolve(call('actions', { number: 1 })).then((d) => d !== null, () => true) : true;
        if (mine !== token) return;
        root.replaceChildren(el('h2', {}, title), el('p', { class: 'notice' }, stored
          ? 'Pick one or more fights in the fight picker above to see them here.'
          : `This raid was merged before the ${title} tab existed. It will appear after the next merge, for example when someone adds a log.`));
        return;
      }
      loading('Reading the fights…');
      let got;
      try {
        got = await load(pick);
      } catch (error) {
        if (mine !== token) return;
        root.replaceChildren(el('h2', {}, title), el('p', { class: 'notice error' }, `${title} couldn't be loaded: ${error.message || error}`));
        return;
      }
      if (mine !== token) return;
      if (!got) {
        root.replaceChildren(el('h2', {}, title), el('p', { class: 'notice' },
          `This raid was merged before the ${title} tab existed. It will appear after the next merge, for example when someone adds a log.`));
        return;
      }
      try {
        draw(root, state, got, redraw);
      } catch (error) {
        console.error(error);
        root.replaceChildren(el('h2', {}, title), el('p', { class: 'notice error' }, `${title} couldn't be drawn: ${error.message || error}`));
      }
    }
    function redraw() {
      dirty = true;
      render();
    }
    const onPick = () => { dirty = true; if (visible) render(); };
    const onOpen = (event) => {
      if (event.detail?.tab !== name) return;
      open(state, event.detail);
      // Asked for: draw now, and bring it into sight when the page has no tabs to switch.
      visible = !!root && !!call;
      redraw();
      requestAnimationFrame(() => {
        const box = root?.getBoundingClientRect();
        if (box && !root.hidden && (box.bottom < 0 || box.top > window.innerHeight)) root.scrollIntoView({ block: 'start' });
      });
    };
    // Every pick, the first (whole raid) one included, which sends no 'forge:select-segments'; and a picker with nothing to
    // pick (a raid page built before it), which sends no pick at all.
    document.addEventListener('forge:segments-pick', onPick);
    document.addEventListener('forge:segments-ready', (event) => { if (!event.detail?.ok) onPick(); });
    document.addEventListener('forge:open', onOpen);

    return {
      show(engineCall) {
        call = engineCall;
        root = document.querySelector(`[data-view="${name}"]`);
        if (!root) return;
        root.hidden = false;
        dirty = true;
        watch?.disconnect();
        watch = new IntersectionObserver((entries) => {
          visible = entries.some((e) => e.isIntersecting);
          if (visible && dirty) render();
        });
        watch.observe(root);
        loading('Waiting for the fight picker…');
      },
      clear() {
        token++;
        watch?.disconnect();
        watch = null;
        visible = false;
        call = null;
        if (root) {
          root.hidden = true;
          root.replaceChildren();
        }
        hideTip();
      },
      state,
      redraw
    };
  }

  window.ForgeActions = { el, count, plural, duration, clock, stamp, parse, load, lanes, view, describe, tip: showTip, untip: hideTip };
})();
