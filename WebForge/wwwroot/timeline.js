// The coverage timeline on the result step: one row per lined-up log across the raid window, showing when its file
// was recording, the combat it saw, the raid's combat it missed, and its deaths, releases, rezzes and zoning. The
// figures and hover text are the Windows timeline's; the engine works them out (Bridge.Timeline) and this draws them
// with SVG. Clicking or dragging picks a time range and announces it with the 'forge:select-range' event.
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const INK = {
    text: '#e3eefc', soft: '#a6bcd3', grid: '#28435c', back: '#122133', zone: ['#293955', '#33476b'], gap: '#622f3c',
    mint: '#62e8c2', violet: '#ce9eff', gold: '#e8b85a', file: '#1a2739', outside: '#0d131d'
  };
  const MARKS = {
    death: { color: '#ff867e', diamond: true, legend: 'Death' },
    fear: { color: '#ffcb60', diamond: false, legend: 'Fear' },
    control: { color: '#80beff', diamond: false, legend: 'Control / charm' },
    zone: { color: '#ce9eff', diamond: true, legend: 'Zone / release' },
    return: { color: '#62e8c2', diamond: true, legend: 'Rez / return' }
  };
  const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600, 43200];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const FONT = '"Segoe UI", system-ui, -apple-system, sans-serif';
  const HEAD = 102; // clock, zone, raid activity and logs reporting
  const PAD = 8;    // space right of the time track

  let root = null;
  let engine = null;
  let data = null;   // Bridge.Timeline, plus base: the raid's start in ms
  let view = null;   // the drawn layout
  let parts = null;
  let token = 0;
  let selection = null; // [start, end] seconds
  let picks = null;     // the stretches the segment picker chose ({ start, end } stamps), or null
  let hover = null;
  let drag = null;
  let timer = 0;
  let resize = null;
  const details = new Map();
  let ruler = null;

  // ---------- Formatting (times are seconds after the raid's start, on the reference clock) ----------

  const pad = (n) => String(n).padStart(2, '0');
  const count = (n) => (n ?? 0).toLocaleString('en-US');
  const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
  const at = (t) => new Date(data.base + t * 1000);
  const hm = (t) => { const d = at(t); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
  const hms = (t) => `${hm(t)}:${pad(at(t).getUTCSeconds())}`;
  const stamp = (t) => { const d = at(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${hms(t)}`; };
  const names = (list) => list.length <= 2 ? list.join(' and ') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  const length = (seconds) => {
    const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60;
    return h ? `${h}h ${pad(m)}m` : m ? `${m}m ${pad(s)}s` : `${s}s`;
  };
  const shift = (seconds) => {
    if (!seconds) return '0 s';
    const s = Math.abs(seconds), parts = [];
    if (s >= 3600) parts.push(`${Math.floor(s / 3600)} h`);
    if (s >= 60) parts.push(`${Math.floor(s / 60) % 60} m`);
    parts.push(`${s % 60} s`);
    return (seconds < 0 ? '−' : '+') + parts.join(' ');
  };

  function parse(text) {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(text ?? '');
    return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
  }

  // Coverage colour, from dim teal (a little of the raid's combat) to bright mint (all of it), as on Windows.
  function scale(ratio) {
    const t = Math.round(100 * clamp(ratio, 0, 1)) / 100;
    const mix = (a, b) => Math.round(a + (b - a) * t);
    return `rgb(${mix(33, 83)},${mix(114, 229)},${mix(118, 186)})`;
  }

  function measure(text, size, bold) {
    ruler ??= document.createElement('canvas').getContext('2d');
    ruler.font = `${bold ? 600 : 400} ${size}px ${FONT}`;
    return ruler.measureText(text).width;
  }

  function fit(text, width, size, bold) {
    if (measure(text, size, bold) <= width) return text;
    let keep = text.length;
    while (keep > 1 && measure(`${text.slice(0, keep)}…`, size, bold) > width) keep--;
    return keep > 1 ? `${text.slice(0, keep)}…` : '';
  }

  // ---------- Building blocks ----------

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'class') node.className = value;
      else node.setAttribute(key, value);
    }
    node.append(...children.filter((c) => c !== null && c !== undefined));
    return node;
  }

  function svg(tag, attrs, parent) {
    const node = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) if (value !== null && value !== undefined) node.setAttribute(key, value);
    parent?.append(node);
    return node;
  }

  const rect = (parent, x, y, width, height, fill, extra = {}) =>
    svg('rect', { x: +x.toFixed(2), y, width: +Math.max(0, width).toFixed(2), height, fill, ...extra }, parent);

  function label(parent, x, y, text, extra = {}) {
    const node = svg('text', { x: +x.toFixed(2), y, ...extra }, parent);
    node.textContent = text;
    return node;
  }

  function marker(parent, kind, x, y) {
    const mark = MARKS[kind];
    const attrs = { fill: mark.color, stroke: INK.back, 'stroke-width': 1 };
    return mark.diamond
      ? svg('path', { d: `M${x.toFixed(2)},${y - 5}l5,5l-5,5l-5,-5z`, ...attrs }, parent)
      : svg('circle', { cx: x.toFixed(2), cy: y, r: 4.5, ...attrs }, parent);
  }

  // ---------- Showing it ----------

  function show(call) {
    root = document.getElementById('timeline');
    if (!root) return;
    clear();
    engine = call;
    const mine = token;
    root.hidden = false;
    root.replaceChildren(el('h3', {}, 'Coverage timeline'), el('p', { class: 'hint' }, 'Drawing the timeline…'));
    const bins = clamp(Math.floor((root.clientWidth - 170) / 4), 24, 400);
    call('timeline', { bins }).then((result) => {
      if (mine !== token) return;
      data = { ...result, base: parse(result.start) };
      build();
    }, (error) => {
      if (mine !== token || error.cancelled) return;
      root.replaceChildren(el('h3', {}, 'Coverage timeline'),
        el('p', { class: 'notice error' }, `The timeline couldn't be drawn: ${error.message}`));
    });
  }

  function clear() {
    token++;
    clearTimeout(timer);
    resize?.disconnect();
    resize = null;
    data = view = parts = hover = drag = selection = picks = null;
    details.clear();
    if (root) {
      root.hidden = true;
      root.replaceChildren();
    }
  }

  function build() {
    const single = data.single;
    parts = {
      chart: el('div', { class: 'tl-chart' }),
      head: svg('svg', { class: 'tl-head', role: 'img', 'aria-label': 'Raid zones and combat over time' }),
      body: svg('svg', { class: 'tl-body', role: 'img', 'aria-label': `When each of the ${data.rows.length} logs recorded combat` }),
      selected: el('span', { class: 'tl-selected' }),
      segments: el('span', { class: 'tl-segments' }),
      whole: el('button', { type: 'button', class: 'link', hidden: '' }, 'Whole raid'),
      tip: el('div', { class: 'tl-tip', role: 'tooltip', hidden: '' })
    };
    parts.whole.addEventListener('click', () => select(0, data.length - 1));
    parts.chart.append(el('div', { class: 'tl-sticky' }, parts.head), parts.body);
    for (const area of [parts.head, parts.body]) {
      area.addEventListener('pointermove', move);
      area.addEventListener('pointerdown', down);
      area.addEventListener('pointerup', up);
      area.addEventListener('pointercancel', () => { drag = null; paintDrag(null); });
      area.addEventListener('pointerleave', () => { if (!drag) leave(); });
    }
    root.replaceChildren(...[
      el('div', { class: 'tl-top' }, el('h3', {}, 'Coverage timeline'), parts.selected, parts.segments, parts.whole),
      el('p', { class: 'hint tl-hint' }, single
        ? 'With one log the bars show recorded activity relative to the busiest moment, not a claim of complete ' +
          'coverage. Hover for details; click or drag to pick a time range.'
        : "One row per lined-up log. Each percentage is that log's share of the raid's combat, not proof it recorded " +
          'without a break. Hover for details; click or drag to pick a time range.'),
      parts.chart,
      legend(),
      data.excluded.length ? el('p', { class: 'hint' }, `Not lined up, so not shown: ${names(data.excluded)}.`) : null,
      parts.tip].filter(Boolean));
    render();
    resize = new ResizeObserver(() => {
      if (parts && parts.chart.clientWidth !== view?.width) requestAnimationFrame(() => { if (parts) render(); });
    });
    resize.observe(parts.chart);
  }

  function legend() {
    const swatch = (draw) => {
      const box = svg('svg', { width: 22, height: 14, 'aria-hidden': 'true' });
      draw(box);
      return box;
    };
    const item = (picture, text) => el('span', {}, picture, text);
    const rows = data.rows;
    const gaps = rows.flatMap((r) => r.gaps);
    const kinds = new Set(rows.flatMap((r) => r.marks.filter((m) => m.start >= 0).map((m) => m.kind)));
    // The swatches use the chart's patterns (drawBody).
    const items = [
      item(swatch((s) => {
        rect(s, 0, 1, 22, 12, INK.file, { rx: 2 });
        [0.2, 0.55, 1].forEach((r, i) => rect(s, 3 + i * 6, 12 - 10 * (4 + 11 * r) / 15, 4.5, 10 * (4 + 11 * r) / 15, scale(r), { rx: 1 }));
      }), data.single ? 'Combat recorded' : 'Combat the log saw (taller and brighter: more of the raid\'s)'),
      gaps.some((g) => g.inFile)
        ? item(swatch((s) => rect(s, 0, 1, 22, 12, 'url(#tl-hatch)')), 'Raid combat it missed') : null,
      gaps.some((g) => g.reportingZone)
        ? item(swatch((s) => { rect(s, 0, 1, 22, 12, 'url(#tl-hatch)'); rect(s, 0, 10, 22, 3, INK.violet); }),
          '≠ Different zone') : null,
      gaps.some((g) => !g.inFile)
        ? item(swatch((s) => { rect(s, 0, 1, 22, 12, INK.outside); rect(s, 0, 1, 22, 12, 'url(#tl-nofile)'); }),
          'No file: raid combat before or after the log') : null,
      ...Object.entries(MARKS).filter(([kind]) => kinds.has(kind))
        .map(([kind, mark]) => item(swatch((s) => marker(s, kind, 11, 7)), mark.legend)),
      item(swatch((s) => rect(s, 0, 1, 22, 12, INK.file, { rx: 2 })), 'Blank: no activity recorded')
    ];
    return el('div', { class: 'tl-legend' }, ...items);
  }

  function patterns(parent) {
    const defs = svg('defs', {}, parent);
    const hatch = svg('pattern', { id: 'tl-hatch', width: 7, height: 7, patternUnits: 'userSpaceOnUse' }, defs);
    rect(hatch, 0, 0, 7, 7, '#333c47');
    svg('path', { d: 'M0,7L7,0M-1,1L1,-1M6,8L8,6', stroke: '#c4cdd6', 'stroke-width': 1.5 }, hatch);
    const dots = svg('pattern', { id: 'tl-nofile', width: 6, height: 6, patternUnits: 'userSpaceOnUse' }, defs);
    svg('circle', { cx: 3, cy: 3, r: 0.9, fill: '#5d6b80' }, dots);
  }

  // ---------- Drawing ----------

  const X = (t) => view.left + clamp(t, 0, data.length) * view.track / data.length;
  const T = (x) => clamp(Math.floor((x - view.left) * data.length / view.track), 0, data.length - 1);
  const binOf = (t) => Math.min(data.activity.length - 1, Math.floor(t / data.binSeconds));
  const binStart = (i) => i * data.binSeconds;
  const binEnd = (i) => Math.min(data.length, (i + 1) * data.binSeconds) - 1;

  function render() {
    const width = parts.chart.clientWidth;
    if (!width) return;
    const rows = data.rows;
    // The label column: a name from x = 17, then its coverage figure right-aligned 10 px before the time track.
    const widest = Math.max(0, ...rows.map((r) => measure(r.name, 13, true)));
    const figure = Math.max(0, ...rows.map((r) => measure(r.coverage, 11, true))) + 18;
    const most = Math.min(214, Math.max(110, width * 0.4));
    const left = Math.ceil(clamp(17 + widest + figure + 10, Math.min(140, most), most));
    const height = rows.length <= 8 ? 34 : rows.length <= 16 ? 28 : rows.length <= 30 ? 24 : 20;
    view = { width, left, right: width - PAD, track: Math.max(1, width - PAD - left), row: height, names: left - 17 - figure };
    const step = STEPS.find((n) => n * view.track / data.length >= 79) ?? 86400;
    const day = Math.floor(data.base / 1000) % 86400;
    view.step = step;
    view.ticks = [];
    for (let t = (step - day % step) % step; t < data.length; t += step) view.ticks.push(t);
    drawHead();
    drawBody();
    hover = null;
    hideTip();
    paintSelection();
    paintSegments();
  }

  function overlays(area, top, height) {
    const layer = svg('g', { 'pointer-events': 'none' }, area);
    return {
      segments: svg('g', { class: 'tl-segs' }, layer),
      selection: rect(layer, 0, top, 0, height, 'rgba(91,242,196,0.08)', { stroke: INK.mint, 'stroke-width': 1, visibility: 'hidden' }),
      drag: rect(layer, 0, top, 0, height, 'rgba(232,184,90,0.12)', { stroke: INK.gold, 'stroke-dasharray': '4 3', visibility: 'hidden' }),
      hair: rect(layer, 0, top, 1, height, INK.text, { opacity: 0.55, visibility: 'hidden' }),
      layer,
      top,
      height
    };
  }

  function drawHead() {
    const area = parts.head;
    const { width, left, right } = view;
    area.replaceChildren();
    svg('rect', { width, height: HEAD, fill: 'transparent' }, area);
    area.setAttribute('width', width);
    area.setAttribute('height', HEAD);
    const start = at(0);
    label(area, 8, 12, `CLOCK  /  ${MONTHS[start.getUTCMonth()]} ${start.getUTCDate()}`, { 'font-size': 10, 'letter-spacing': '0.04em' });
    for (const t of view.ticks) {
      const x = X(t);
      rect(area, x, 17, 1, HEAD - 17, INK.grid);
      label(area, clamp(x, left + 31, right - 31), 12, view.step < 60 ? hms(t) : hm(t), { 'text-anchor': 'middle' });
    }

    label(area, 8, 35, 'Zone', { fill: INK.text, 'font-size': 12, 'font-weight': 600 });
    data.zones.forEach((zone, i) => {
      const x = X(zone.start), size = X(zone.end + 1) - x;
      rect(area, x, 21, Math.max(1, size - 1), 20, INK.zone[i % 2], { rx: 3 });
      const text = fit(window.ForgeZones?.short(zone.zone) ?? zone.zone, size - 12, 11, false);
      if (text) label(area, x + 6, 35, text, { fill: INK.text });
    });
    if (data.zones.length === 0) label(area, left + 6, 35, 'No zone recorded in this window');

    label(area, 8, 66, 'Raid activity', { fill: INK.text, 'font-size': 12, 'font-weight': 600 });
    if (left - 10 - measure(count(data.combat), 11, false) > 8 + measure('Raid activity', 12, true) + 8) {
      label(area, left - 10, 66, count(data.combat), { 'text-anchor': 'end' });
    }
    const peak = Math.max(1, ...data.activity);
    const logs = data.rows.length;
    if (!data.single) label(area, 8, 97, 'Logs reporting');
    let last = -1, next = left;
    data.activity.forEach((events, i) => {
      if (events === 0) { last = -1; return; }
      const x = X(binStart(i)), size = Math.max(0.5, X(binEnd(i) + 1) - x - 0.65);
      const height = 2 + 31 * events / peak;
      rect(area, x, 82 - height, size, height, INK.soft);
      if (data.single) return;
      const reporting = data.reporting[i];
      rect(area, x, 85, size, 3, scale(Math.floor(reporting * 100 / logs) / 100));
      if (x >= next && (reporting !== last || x >= next + 48)) {
        label(area, x, 98, String(reporting), { 'font-size': 10 });
        next = x + 19;
        last = reporting;
      }
    });
    parts.headLayer = overlays(area, 17, HEAD - 17);
    const stampBox = svg('g', { visibility: 'hidden' }, parts.headLayer.layer);
    rect(stampBox, 0, 0, 64, 16, INK.back, { rx: 4, stroke: INK.grid });
    parts.stamp = { box: stampBox, text: label(stampBox, 32, 12, '', { 'text-anchor': 'middle', fill: INK.text }) };
  }

  function drawBody() {
    const area = parts.body;
    const { width, row: height } = view;
    const total = data.rows.length * height + 1;
    area.replaceChildren();
    area.setAttribute('width', width);
    area.setAttribute('height', total);
    patterns(area);
    svg('rect', { width, height: total, fill: 'transparent' }, area);
    for (const t of view.ticks) rect(area, X(t), 0, 1, total, INK.grid, { opacity: 0.5 });
    const peak = Math.max(1, ...data.activity);
    data.rows.forEach((row, i) => drawRow(area, row, i, peak));
    parts.bodyLayer = overlays(area, 0, total);
  }

  function drawRow(area, row, index, peak) {
    const { left, track, row: height } = view;
    const g = svg('g', { class: 'tl-row', 'data-name': row.name, transform: `translate(0 ${index * height})` }, area);
    const mid = height / 2;
    if (index > 0) rect(g, 0, 0, view.right, 1, INK.grid, { opacity: 0.7 });

    if (row.reference) svg('circle', { cx: 8, cy: mid, r: 3.5, fill: INK.gold }, g);
    const size = height >= 24 ? 13 : 12;
    label(g, 17, mid + size * 0.35, fit(row.name, view.names, size, true),
      { fill: INK.text, 'font-size': size, 'font-weight': 600 });
    label(g, left - 10, mid + 4, row.coverage, { fill: INK.mint, 'font-weight': 600, 'text-anchor': 'end' });

    // The file's span: lighter while the file was recording.
    rect(g, left, 3, track, height - 6, INK.outside, { rx: 2 });
    const first = row.fileFirst ?? 0, last = row.fileLast ?? data.length - 1;
    rect(g, X(first), 3, X(last + 1) - X(first), height - 6, INK.file, { rx: 2 });
    if (row.covers) {
      if (first > 0) rect(g, X(first), 3, 1.5, height - 6, INK.soft, { opacity: 0.8 });
      if (last < data.length - 1) rect(g, X(last + 1) - 1.5, 3, 1.5, height - 6, INK.soft, { opacity: 0.8 });
    }

    // Spans from a death or loss of control until the next action, behind the bars.
    for (const mark of row.marks) {
      if (mark.recovery == null || mark.recovery <= 0 || mark.start >= data.length) continue;
      const x = X(mark.start), until = X(mark.recovery), color = MARKS[mark.kind].color;
      rect(g, x, 3, until - x, height - 6, mark.kind === 'death' ? INK.gap : INK.back, { opacity: 0.85 });
      rect(g, x, height - 5, until - x, 2, color);
      rect(g, until - 1, 5, 1, height - 10, color);
    }

    const lane = height - 10;
    row.counts.forEach((seen, i) => {
      if (!seen) return;
      const ratio = seen / (data.single ? peak : data.activity[i]);
      const x = X(binStart(i)), size = Math.max(0.5, X(binEnd(i) + 1) - x - 0.7);
      const bar = lane * (4 + 11 * ratio) / 15;
      rect(g, x, height - 5 - bar, size, bar, scale(ratio), { rx: 1.4 });
    });

    for (const gap of row.gaps) {
      const x = X(gap.start), size = X(gap.end + 1) - x;
      if (gap.inFile) {
        rect(g, x, 5, size, lane, 'url(#tl-hatch)');
        if (gap.reportingZone) rect(g, x, height - 8, size, 3, INK.violet);
      } else rect(g, x, 5, size, lane, 'url(#tl-nofile)');
      if (size < 65 || height < 20) continue;
      const short = `${count(gap.missed)} missed`;
      const options = gap.inFile ? [gap.label, gap.reportingZone ? `${short} · Different zone` : null, short] : ['no file'];
      const text = options.find((o) => o && measure(o, 11, true) + 22 <= size);
      if (!text) continue;
      const textWidth = measure(text, 11, true);
      const textLeft = x + (size - textWidth) / 2;
      rect(g, textLeft - 4, mid - 8.5, textWidth + 8, 17, INK.back, { rx: 3, opacity: gap.inFile ? 1 : 0.85 });
      label(g, textLeft, mid + 4, text, { fill: gap.inFile ? INK.text : INK.soft, 'font-weight': 600 });
    }

    for (const mark of row.marks) {
      if (mark.start >= 0 && mark.start < data.length) marker(g, mark.kind, X(mark.start), mid);
    }
  }

  // ---------- Hover ----------

  function point(event) {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top, head: event.currentTarget === parts.head };
  }

  function hit(p) {
    if (p.x > view.right) return null;
    if (p.x < view.left) {
      const row = p.head ? null : data.rows[Math.floor(p.y / view.row)];
      return row ? { kind: 'label', row, key: `label ${row.name}` } : null;
    }
    const t = T(p.x), bin = binOf(t);
    if (p.head) {
      if (p.y < 17) return { kind: 'clock', t, bin, key: 'clock' };
      if (p.y < 45) {
        const zone = data.zones.find((z) => t >= z.start && t <= z.end) ?? null;
        return { kind: 'zone', zone, t, bin, key: `zone ${zone?.start}` };
      }
      return { kind: 'activity', t, bin, key: `bin ${bin}` };
    }
    const index = Math.floor(p.y / view.row);
    const row = data.rows[index];
    if (!row) return null;
    let mark = null;
    for (const m of row.marks) {
      if (m.start >= data.length || m.last < 0) continue;
      if ((m.start >= 0 && Math.abs(p.x - X(m.start)) <= 6) || (m.recovery != null && t >= m.start && t <= m.last)) mark = m;
    }
    const gap = row.gaps.find((g) => t >= g.start && t <= g.end) ?? null;
    const what = mark ? `mark ${row.marks.indexOf(mark)} ${bin}` : gap ? `gap ${gap.start}` : `bin ${bin}`;
    return { kind: 'row', row, t, bin, mark, gap, key: `row ${row.name} ${what}` };
  }

  // The Windows timeline's hover text, from the engine once it answers.
  function describe(row, bin) {
    const key = `${row.name} ${bin}`;
    if (details.has(key)) return details.get(key);
    const events = data.activity[bin], seen = row.counts[bin];
    let text = `${row.name}  ${hms(binStart(bin))}–${hms(binEnd(bin))}\n`;
    if (events === 0) text += 'No combat events';
    else if (data.single) text += `${count(events)} combat events recorded · single log`;
    else text += `Seen ${seen} of ${events} (${Math.round(1000 * seen / events) / 10}%) · Missing ${events - seen}`;
    return text;
  }

  function tipText(h) {
    switch (h.kind) {
      case 'label': {
        const r = h.row;
        const lines = [r.reference ? `${r.name}  ·  the times are this log's clock` : r.name,
          data.single ? `${count(r.seen)} combat events recorded · single log`
            : `Seen ${count(r.seen)} of ${count(data.combat)} combat events (${r.coverage})`];
        if (!r.reference && r.shift != null) lines.push(`Clock shift ${shift(r.shift)}`);
        if (r.covers) lines.push(r.covers[0].toUpperCase() + r.covers.slice(1));
        const missed = r.gaps.filter((g) => g.inFile).reduce((sum, g) => sum + g.missed, 0);
        if (missed) lines.push(`Missed ${count(missed)} while recording`);
        const deaths = r.marks.filter((m) => m.status === 'Death').length;
        if (deaths) lines.push(`${deaths} ${deaths === 1 ? 'death' : 'deaths'}`);
        return lines.join('\n');
      }
      case 'zone': {
        const z = h.zone;
        if (!z) return 'No zone recorded here';
        const by = z.observers.length > 6 ? `${z.observers.slice(0, 6).join(', ')} +${z.observers.length - 6} more` : z.observers.join(', ');
        return `${z.zone}\n${hms(z.start)} – ${hms(z.end)}${by ? `\nAgreed by ${by}` : ''}`;
      }
      case 'activity': {
        const text = `${hms(binStart(h.bin))} – ${hms(binEnd(h.bin))}   •   ${count(data.activity[h.bin])} combat events`;
        return data.single ? text : `${text}\n${data.reporting[h.bin]} of ${data.rows.length} logs saw combat`;
      }
      case 'row': {
        if (h.gap && !h.mark) return h.gap.detail;
        let text = describe(h.row, h.bin);
        const mark = h.mark;
        if (mark?.recovery != null) {
          text += `\nThrough ${hms(mark.recovery)}: ${count(mark.seen)} seen, ${count(mark.missed)} missed`;
        }
        if (mark && !text.includes(mark.evidence)) text += `\n${hms(Math.max(0, mark.start))}  ${mark.evidence}`;
        return text;
      }
      default:
        return null;
    }
  }

  function fetchDetail(h) {
    clearTimeout(timer);
    if (h.kind !== 'row' || (h.gap && !h.mark) || details.has(`${h.row.name} ${h.bin}`)) return;
    const mine = token;
    timer = setTimeout(() => {
      engine('timelineDetail', { name: h.row.name, start: binStart(h.bin), end: binEnd(h.bin) }).then((text) => {
        if (mine !== token) return;
        details.set(`${h.row.name} ${h.bin}`, text);
        if (hover === h) showTip(tipText(h));
      }, () => {});
    }, 80);
  }

  function showTip(text) {
    parts.tip.hidden = !text;
    parts.tip.textContent = text ?? '';
  }

  function hideTip() {
    clearTimeout(timer);
    if (parts) parts.tip.hidden = true;
  }

  function placeTip(event) {
    const tip = parts.tip;
    if (tip.hidden) return;
    const { innerWidth, innerHeight } = window;
    const box = tip.getBoundingClientRect();
    const x = event.clientX + 16 + box.width > innerWidth - 8 ? event.clientX - 16 - box.width : event.clientX + 16;
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${clamp(event.clientY + 14, 8, innerHeight - box.height - 8)}px`;
  }

  function paintHair(x) {
    for (const layer of [parts.headLayer, parts.bodyLayer]) {
      layer.hair.setAttribute('visibility', x === null ? 'hidden' : 'visible');
      if (x !== null) layer.hair.setAttribute('x', x.toFixed(1));
    }
    parts.stamp.box.setAttribute('visibility', x === null ? 'hidden' : 'visible');
    if (x === null) return;
    parts.stamp.box.setAttribute('transform', `translate(${clamp(x - 32, view.left, view.width - 66).toFixed(1)} 0)`);
    parts.stamp.text.textContent = hms(T(x));
  }

  function leave() {
    hover = null;
    hideTip();
    if (parts) paintHair(null);
  }

  function move(event) {
    if (!view) return;
    const p = point(event);
    if (drag) {
      if (Math.abs(p.x - drag.x) >= 3) drag.moved = true;
      if (drag.moved) {
        hideTip();
        paintDrag([T(Math.min(drag.x, p.x)), T(Math.max(drag.x, p.x))]);
      }
      paintHair(clamp(p.x, view.left, view.right));
      return;
    }
    const h = hit(p);
    event.currentTarget.classList.toggle('tl-pick', !!h && h.kind !== 'label');
    if (!h) return leave();
    paintHair(h.kind === 'label' ? null : p.x);
    if (h.key !== hover?.key) {
      hover = h;
      showTip(tipText(h));
      fetchDetail(h);
    }
    placeTip(event);
  }

  // ---------- Choosing a range ----------

  function down(event) {
    if (!view || event.button !== 0) return;
    const p = point(event);
    if (p.x < view.left || p.x > view.right) return;
    drag = { x: p.x, y: p.y, head: p.head, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function up(event) {
    if (!drag) return;
    const start = drag;
    drag = null;
    paintDrag(null);
    const p = point(event);
    if (start.moved) return select(T(Math.min(start.x, p.x)), T(Math.max(start.x, p.x)));
    const h = hit(start);
    if (!h || h.kind === 'label') return;
    if (h.kind === 'zone' && h.zone) select(h.zone.start, h.zone.end);
    else if (h.kind === 'row' && h.mark) select(Math.max(0, h.mark.start), h.mark.last);
    else if (h.kind === 'row' && h.gap) select(h.gap.start, h.gap.end);
    else select(binStart(h.bin), binEnd(h.bin));
  }

  function select(start, end) {
    start = clamp(start, 0, data.length - 1);
    end = clamp(end, start, data.length - 1);
    document.dispatchEvent(new CustomEvent('forge:select-range', { detail: { start: stamp(start), end: stamp(end) } }));
  }

  function paintDrag(range) {
    if (!parts?.headLayer) return;
    for (const layer of [parts.headLayer, parts.bodyLayer]) band(layer.drag, range);
  }

  function band(node, range) {
    node.setAttribute('visibility', range ? 'visible' : 'hidden');
    if (!range) return;
    const x = X(range[0]);
    node.setAttribute('x', x.toFixed(2));
    node.setAttribute('width', Math.max(1, X(range[1] + 1) - x).toFixed(2));
  }

  function paintSelection() {
    if (!parts?.headLayer) return;
    const shown = selection && (selection[0] > 0 || selection[1] < data.length - 1) ? selection : null;
    for (const layer of [parts.headLayer, parts.bodyLayer]) band(layer.selection, shown);
    parts.whole.hidden = !shown;
    parts.selected.textContent = shown
      ? `Picked ${hms(shown[0])} – ${hms(shown[1])} (${length(shown[1] - shown[0] + 1)})` : '';
  }

  document.addEventListener('forge:select-range', (event) => {
    if (!data) return;
    const start = parse(event.detail?.start), end = parse(event.detail?.end);
    if (!(start <= end)) return;
    const offset = (ms) => clamp(Math.round((ms - data.base) / 1000), 0, data.length - 1);
    selection = [offset(start), offset(end)];
    paintSelection();
  });

  // The segment picker (segments.js) chose some stretches of the raid: they are shaded, under the picked range.
  function paintSegments() {
    if (!parts?.headLayer) return;
    const offset = (stamp) => clamp(Math.round((parse(stamp) - data.base) / 1000), 0, data.length - 1);
    const ranges = (picks ?? []).map((r) => [offset(r.start), offset(r.end)]).filter(([s, e]) => s <= e);
    for (const layer of [parts.headLayer, parts.bodyLayer]) {
      layer.segments.replaceChildren();
      for (const [s, e] of ranges) {
        const x = X(s);
        rect(layer.segments, x, layer.top, Math.max(1, X(e + 1) - x), layer.height, 'rgba(91,242,196,0.13)', { class: 'tl-seg' });
      }
    }
    const seconds = ranges.reduce((sum, [s, e]) => sum + e - s + 1, 0);
    parts.segments.textContent = picks
      ? `Shaded: ${count(ranges.length)} ${ranges.length === 1 ? 'stretch' : 'stretches'} picked in Fights (${length(seconds)})` : '';
  }

  document.addEventListener('forge:select-segments', (event) => {
    const { ranges, all } = event.detail ?? {};
    if (!Array.isArray(ranges)) return;
    picks = all ? null : ranges.filter((r) => parse(r?.start) <= parse(r?.end));
    paintSegments();
  });

  window.ForgeViews = window.ForgeViews || {};
  window.ForgeViews.timeline = { show, clear };
})();
