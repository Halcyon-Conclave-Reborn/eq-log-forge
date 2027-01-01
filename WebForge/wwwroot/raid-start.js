// EQ Log Forge: raids.html's "Start from my log". The raider's clip is made right here by the merge page's Send my raid
// log view (send.js, with its engine loaded only once they start), which also reads it as the raid server will
// (Bridge.Start.cs): the new raid page is named after the raids and bosses in it and gets its times, all for the raider
// to change. Then the page is created and the clip sent to it. When the raid already has a listed raid page (the same time
// and enough of the same people, Server/RaidMatcher.cs), adding the log to it is offered first instead. A clip handed
// over from the merge page's "Start a raid page with it" (send.js handoff, already read there) is offered here too,
// without loading the engine.
(function () {
  'use strict';

  const send = window.ForgeViews?.send;
  const { el, api, store, raidLink, editLink, size, span, copy, upload } = window.ForgeRaidsUi;
  const $ = (id) => document.getElementById(id);
  if (!send || !$('start')) return;

  const NAME_MAX = 40;
  const nameFor = (characters) => (store.name() || characters.join(' + ')).slice(0, NAME_MAX);
  const clock = (stamp) => stamp?.slice(11, 16) ?? '';

  // ---------- The new raid page's settings ----------

  // A form for the settings, filled from the clip (fill) without overwriting what the raider typed. read() checks them.
  // When the raid already has a listed raid page (look), the raider is offered to add their log to it instead, and
  // aimed(match) is told which page the clip goes to (null: a new one).
  function settings(prefix, aimed = () => {}) {
    const typed = new Set();
    const text = (key, attrs = {}) => {
      const input = el('input', { type: 'text', id: `${prefix}-${key}`, spellcheck: 'false', autocomplete: 'off', ...attrs });
      input.addEventListener('input', () => typed.add(key));
      return input;
    };
    const f = {
      title: text('title', { maxlength: '80' }),
      reference: text('reference', { maxlength: '24' }),
      start: text('start', { placeholder: 'yyyy-MM-dd HH:mm' }),
      end: text('end', { placeholder: 'yyyy-MM-dd HH:mm' }),
      unlisted: el('input', { type: 'checkbox', id: `${prefix}-unlisted` }),
      code: el('input', { type: 'password', id: `${prefix}-code`, maxlength: '200', autocomplete: 'off', spellcheck: 'false',
        placeholder: "From your guild's officers", value: store.code() }),
      name: text('name', { maxlength: String(NAME_MAX) })
    };
    const found = el('ul', { class: 'plain', id: `${prefix}-found` });
    const match = el('div', { class: 'start-match', id: `${prefix}-match`, hidden: true });
    // What only a new raid page needs, put away while the clip goes to one the raid already has.
    const newOnly = [
      el('label', { class: 'field' }, 'Name of the raid page', f.title),
      el('div', { class: 'start-found' }, el('p', { class: 'hint' }, 'Found in your clip'), found),
      el('div', { class: 'window' },
        el('label', { class: 'field' }, 'Whose clock', f.reference),
        el('label', { class: 'field' }, 'From', f.start),
        el('label', { class: 'field' }, 'To', f.end)),
      el('label', { class: 'check' }, f.unlisted, ' Unlisted: only people with the link can find it'),
      el('label', { class: 'field' }, 'Guild code', f.code)
    ];
    const element = el('div', { class: 'raid-form start-settings' }, match, ...newOnly,
      el('label', { class: 'field' }, 'Your name on this raid page', f.name));

    function fill(view) {
      for (const key of ['title', 'reference', 'start', 'end']) if (!typed.has(key)) f[key].value = view[key];
      named(view.characters);
      found.replaceChildren(...(view.encounters.length ? view.encounters.map((row) => {
        // A zone shows shortened (a guild hall's address as "Guild Hall", zones.js), in full on hover.
        const where = row.raid ?? window.ForgeZones?.short(row.zone) ?? row.zone;
        return el('li', { title: row.raid ? null : window.ForgeZones?.title(row.zone) ?? null }, el('strong', {}, row.name),
          ` · ${where && where !== row.name ? `${where} · ` : ''}`,
          row.killed ? `killed at ${clock(row.killed)}`
            : `${row.attempts} ${row.attempts === 1 ? 'attempt' : 'attempts'} from ${clock(row.start)}, not killed`);
      }) : [el('li', { class: 'muted' }, 'No raid bosses in it. Name the raid page yourself.')]));
    }

    function named(characters) {
      if (!typed.has('name')) f.name.value = nameFor(characters);
    }

    // The settings to create the raid page with, or an error naming what's missing (its field gets the focus). With a
    // raid page chosen to add the log to: just that ({ target }) and the raider's name.
    function read() {
      const need = (input, message) => {
        if (input.value.trim()) return input.value.trim();
        input.focus();
        throw new Error(message);
      };
      if (target) {
        const name = need(f.name, 'Type your name, so the other raiders know whose clip it is.');
        if (typed.has('name')) store.saveName(name);
        return { target, name };
      }
      const values = {
        title: need(f.title, 'Give the raid page a name.'),
        code: need(f.code, "Type your guild's code: starting a raid page takes it."),
        name: need(f.name, 'Type your name, so the other raiders know whose clip it is.'),
        reference: f.reference.value.trim(),
        start: f.start.value.trim(),
        end: f.end.value.trim(),
        listed: !f.unlisted.checked
      };
      if (typed.has('name')) store.saveName(values.name);
      return values;
    }

    // While a page made for the clip waits for it (a retry), what it was made with can't change: the retry sends to it.
    // hold() keeps the form locked while it's busy; lock(false) then leaves only the name to edit.
    let held = false;
    let locked = false;
    function lock(on) {
      locked = on;
      for (const [key, input] of Object.entries(f)) input.disabled = on || (held && key !== 'name');
      for (const button of match.querySelectorAll('button')) button.disabled = on || held;
    }

    function hold(on) {
      held = on;
      lock(locked);
    }

    // Another raid: its name and times come from its clip again, even where the raider typed them for the last one.
    function fresh() {
      for (const key of ['title', 'reference', 'start', 'end']) typed.delete(key);
    }

    // ---------- A raid page the raid already has ----------

    let matches = [];  // listed raid pages for the same raid, best first (Server/RaidMatcher.cs)
    let target = null;  // the one the clip goes to, or null for a new page
    let asked = 0;
    const offer = (m) => `Add my log to “${m.title}” (${m.shared} of your ${m.mine} raiders are on it)`;

    function aim(chosen) {
      target = chosen;
      for (const part of newOnly) part.hidden = target !== null;
      match.hidden = matches.length === 0;
      if (!matches.length) match.replaceChildren();
      else if (target) {
        match.replaceChildren(
          el('p', {}, el('strong', {}, 'This raid already has a raid page: '),
            el('a', { href: `raid.html#${target.id}`, target: '_blank', rel: 'noopener', id: `${prefix}-match-link` }, target.title),
            ` (${span(target.start, target.end, target.utcOffset)}). ${target.shared} of your ${target.mine} raiders are on it. ` +
            "Add your log there, so the raid's logs are merged on one page."),
          ...matches.filter((m) => m !== target).map((m) => el('button', { type: 'button', class: 'link',
            onclick: () => aim(m) }, `It's “${m.title}” (${m.shared} of your ${m.mine} raiders are on it)`)),
          el('button', { type: 'button', id: `${prefix}-match-new`, onclick: () => aim(null) },
            "It's a different raid: start a new page"));
      } else {
        match.replaceChildren(
          el('p', {}, `Starting a new raid page, although “${matches[0].title}” looks like the same raid.`),
          el('button', { type: 'button', class: 'link', id: `${prefix}-match-back`, onclick: () => aim(matches[0]) },
            offer(matches[0])));
      }
      lock(locked);
      aimed(target);
    }

    // Asks the server for listed raid pages of the clip's raid (view: RaidStartView). None found, or no answer: a new page.
    async function look(view) {
      const ask = ++asked;
      matches = [];
      aim(null);
      if (!view.roster?.length) return;
      let raids = [];
      try {
        ({ raids } = await api('POST', 'raids/match', { start: view.start, end: view.end, reference: view.reference,
          characters: view.roster }));
      } catch {
        // Not offered, then; the raider can still start a page.
      }
      if (ask !== asked) return;
      matches = raids ?? [];
      aim(matches[0] ?? null);
    }

    function unmatch() {
      asked++;
      matches = [];
      aim(null);
    }

    return { element, fill, named, read, lock, hold, fresh, look, unmatch, offer };
  }

  // ---------- Creating the raid page and sending the clip ----------

  // Creates a raid page and sends the clip to it. Only a retry, for the same clip after it didn't get through, sends to
  // the page already made; once sent, or after forget() (Start over, another raid or clip), the next start makes a new one.
  function starter() {
    let pending = null;  // { made, key }: created for the clip `key`, which hasn't got through yet
    const forget = () => { pending = null; };
    async function start(values, file, fileName, { progress, checking, creating, signal, at = null, own = true }) {
      const key = `${fileName}|${file.size ?? file.byteLength}`;
      if (pending && pending.key !== key) pending = null;
      if (!pending) {
        creating();
        const made = await api('POST', 'raids', { title: values.title, listed: values.listed, reference: values.reference || null,
          start: values.start || null, end: values.end || null }, null, { 'X-Create-Code': values.code });
        store.saveCode(values.code);
        store.saveEditToken(made.id, made.editToken);
        window.ForgeRaidsPage?.list();
        pending = { made, key };
      }
      const { made } = pending;
      try {
        await upload(made.id, file, { name: values.name, fileName, at, own, progress, checking, signal });
      } catch (error) {
        const again = ' The raid page is made: press the button again to send your clip to it.';
        error.message = error.aborted ? `Cancelled.${again}` : error.message + again;
        throw error;
      }
      pending = null;
      window.ForgeRaidsPage?.list();
      return made;
    }
    return { start, forget, pending: () => pending !== null };
  }

  // What the raider needs next: the links, as a normal create shows them.
  function links(made, prefix) {
    const row = (id, text) => {
      const code = el('code', { id }, text);
      return el('div', { class: 'link-row' }, code,
        el('button', { type: 'button', onclick: (e) => copy(code.textContent, e.target) }, 'Copy'));
    };
    return [
      el('p', {}, 'Share this link with the other raiders so they can add their clips:'),
      row(`${prefix}-share-link`, raidLink(made.id)),
      el('p', {}, 'This is ', el('b', {}, 'your edit link'), '. Keep it: anyone who has it can rename the raid, hide it, ' +
        "choose its times and remove uploads. There's no other way to get it back."),
      row(`${prefix}-edit-link`, editLink(made.id, made.editToken)),
      el('div', { class: 'actions' }, el('a', { class: 'button primary', id: `${prefix}-open-raid`,
        href: `raid.html#${made.id}/${made.editToken}` }, 'Open the raid page'))
    ];
  }

  // After the clip went to a raid page the raid already had.
  function joined(target, prefix) {
    return [
      el('p', {}, 'It shows on the raid page: Checking… while the server checks it, then Merged in once the raid has been ' +
        'merged again with it, usually within a minute.'),
      el('div', { class: 'actions' }, el('a', { class: 'button primary', id: `${prefix}-open-joined`,
        href: `raid.html#${target.id}` }, 'Open the raid page'))
    ];
  }

  const asBlob = (bytes) => bytes instanceof Blob ? bytes : new Blob([bytes], { type: 'application/zip' });

  // ---------- Making the clip here ----------

  const CREATE = 'Create the raid page and send my clip';
  const form = settings('start', (target) => {
    const button = $('send-deliver');
    if (button) button.textContent = target ? form.offer(target) : CREATE;
  });
  const startRaid = starter();
  let controller = null;
  let shown = null;  // the raid the form was filled for
  let sentTo = null;  // the raid page the raider's clip went to: other raiders' logs follow it there

  // A clip that isn't the one a page was just made for: the next Create makes a new page.
  function another() {
    startRaid.forget();
    form.hold(false);
  }

  const toNewRaid = {
    button: CREATE,
    doing: 'Making the clip…',
    once: true,
    extra: form.element,
    // send.js locks everything else while it's busy; the form unlocks itself, keeping a held page's settings locked.
    lock: (on) => form.lock(on),
    ready: (characters) => form.named(characters),
    async preview({ clip, character, start, end }, working) {
      another();
      const raid = `${character}|${start}|${end}`;
      if (raid !== shown) form.fresh();
      shown = raid;
      working('Finding the raids and bosses in your clip…');
      const view = await send.call('startView', { zip: clip.bytes, reference: character, start, end });
      form.fill(view);
      working('Looking for a raid page this raid already has…');
      await form.look(view);
    },
    reset() {
      another();
      form.fresh();
      form.unmatch();
      shown = null;
    },
    async deliver(clip, working) {
      const values = form.read();
      controller = new AbortController();
      if (values.target) {
        const { target, name } = values;
        try {
          const sending = `Sending ${clip.name} (${size(clip.size)}) to “${target.title}”…`;
          working(sending, 0, 100);
          await upload(target.id, asBlob(clip.bytes), { name, fileName: clip.name, at: clip.raidStart, own: clip.own,
            signal: controller.signal,
            progress: (part) => working(sending, Math.round(part * 100), 100),
            checking: () => working('The server is checking the clip…') });
        } finally {
          controller = null;
        }
        sentTo = target;
        return { done: `Sent ${clip.name} (${size(clip.size)}) to the raid page “${target.title}” as ${name}.`,
          next: joined(target, 'start') };
      }
      let made;
      try {
        const sending = `Sending ${clip.name} (${size(clip.size)}) to the new raid page…`;
        made = await startRaid.start(values, new Blob([clip.bytes], { type: 'application/zip' }), clip.name, {
          signal: controller.signal,
          at: clip.raidStart,
          own: clip.own,
          creating: () => working('Creating the raid page…'),
          progress: (part) => working(sending, Math.round(part * 100), 100),
          checking: () => working('The server is checking the clip…')
        });
      } finally {
        controller = null;
        form.hold(startRaid.pending());
      }
      sentTo = made;
      return { done: `Started the raid page “${values.title}” and sent ${clip.name} (${size(clip.size)}) to it as ` +
        `${values.name}.`, next: links(made, 'start') };
    },
    // Another raider's log, sent as its own under their character's name to the page the raider's clip went to.
    async deliverOther(clip, other, working) {
      controller = new AbortController();
      try {
        const sending = `Sending ${other.character}'s log, ${clip.name} (${size(clip.size)}), to the raid page…`;
        working(sending, 0, 100);
        await upload(sentTo.id, asBlob(clip.bytes), { name: other.character, fileName: clip.name, at: clip.raidStart,
          own: clip.own, signal: controller.signal,
          progress: (part) => working(sending, Math.round(part * 100), 100),
          checking: () => working(`The server is checking ${other.character}'s clip…`) });
      } finally {
        controller = null;
      }
      window.ForgeRaidsPage?.list();
    },
    abort() {
      controller?.abort();
    }
  };

  // The card (#start) shows while it has something to show: these steps, or a clip handed over (style.css).
  let mounted = false;
  function begin() {
    if (!mounted) {
      mounted = true;
      send.mount($('send-view'), { destination: toNewRaid, title: 'Start the raid page', about: 'raid' });
    }
    $('send-view').hidden = false;
  }

  $('start-open').addEventListener('click', () => {
    begin();
    $('start').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  // Folds the steps away again, as they are: the button above opens them again.
  $('start-close').addEventListener('click', () => {
    $('send-view').hidden = true;
  });
  // Logs dragged onto the page start it too; send.js takes the drop.
  document.addEventListener('dragenter', (event) => {
    if ([...(event.dataTransfer?.types ?? [])].includes('Files')) begin();
  }, true);

  // ---------- A clip handed over from the merge page ----------

  async function offer() {
    const entry = await send.handoff.take(send.handoff.NEW);
    if (!entry) return;
    const HANDED = 'Create the raid page and send this clip';
    const handed = settings('start-handoff', (target) => {
      $('start-handoff-create').textContent = target ? handed.offer(target) : HANDED;
    });
    const startHanded = starter();
    const say = (message) => { $('start-handoff-status').textContent = message; };
    $('start-handoff-file').textContent = entry.name;
    $('start-handoff-detail').textContent = `${entry.characters.join(', ')} · ${size(entry.size)}`;
    $('start-handoff-settings').append(handed.element);
    handed.fill(entry.start);
    handed.look(entry.start);
    $('start-handoff').hidden = false;
    $('start-handoff-create').addEventListener('click', async () => {
      const buttons = $('start-handoff-actions').querySelectorAll('button');
      let values;
      try {
        values = handed.read();
      } catch (error) {
        say(error.message);
        return;
      }
      buttons.forEach((button) => { button.disabled = true; });
      handed.lock(true);
      const { target } = values;
      try {
        if (target) {
          say('Sending…');
          await upload(target.id, asBlob(entry.bytes), { name: values.name, fileName: entry.name, at: entry.raidStart,
            own: entry.own ?? true,
            progress: (part) => say(`Sending… ${Math.round(part * 100)}%`), checking: () => say('Checking…') });
        }
        const made = target ? null : await startHanded.start(values, entry.bytes, entry.name, {
          at: entry.raidStart,
          own: entry.own ?? true,
          creating: () => say('Creating the raid page…'),
          progress: (part) => say(`Sending… ${Math.round(part * 100)}%`),
          checking: () => say('Checking…')
        });
        await send.handoff.clear();
        $('start-handoff-settings').hidden = true;
        $('start-handoff-actions').hidden = true;
        if (target) {
          say(`Sent ${entry.name} to the raid page “${target.title}” as ${values.name}.`);
          $('start-handoff-made').replaceChildren(...joined(target, 'start-handoff'));
        } else {
          say(`Started the raid page “${values.title}” and sent ${entry.name} to it as ${values.name}.`);
          $('start-handoff-made').replaceChildren(...links(made, 'start-handoff'));
        }
      } catch (error) {
        say(error.message);
        buttons.forEach((button) => { button.disabled = false; });
        handed.hold(startHanded.pending());
        handed.lock(false);
      }
    });
    $('start-handoff-dismiss').addEventListener('click', async () => {
      await send.handoff.clear();
      $('start-handoff').hidden = true;
    });
  }

  // raids.html#start opens the card: with the clip handed over, if there is one, else with the steps.
  offer().then(() => {
    if (location.hash !== '#start') return;
    if ($('start-handoff').hidden) begin();
    $('start').scrollIntoView({ block: 'start' });
  });
})();
