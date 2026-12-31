// EQ Log Forge: on a shared raid page (raid.html), "Add my log". The raider's clip is made right here by the merge page's
// Send my raid log view (send.js, with its engine loaded only once they start) and sent to this raid (raid.js uploads
// it). A clip saved on the merge page and handed over to this raid (send.js handoff) is offered here too.
(function () {
  'use strict';

  const page = window.ForgeRaidPage;
  const send = window.ForgeViews?.send;
  const { el, store, size } = window.ForgeRaidsUi;
  const $ = (id) => document.getElementById(id);
  if (!page || !send || !/^[A-Za-z0-9_-]{22}$/.test(page.id ?? '')) return;

  const NAME_MAX = 40;
  // The name the clip is shown under: one the raider gave before, else their characters.
  const nameFor = (characters) => (store.name() || characters.join(' + ')).slice(0, NAME_MAX);
  const blob = (bytes) => new Blob([bytes], { type: 'application/zip' });
  const NEXT = 'It shows in the list above: Checking… while the server checks it, then Merged in once the raid has been ' +
    'merged again with it, usually within a minute.';

  // ---------- Making the clip here ----------

  const name = el('input', { type: 'text', id: 'send-name', maxlength: String(NAME_MAX), spellcheck: 'false',
    autocomplete: 'off' });
  let typed = false;
  name.addEventListener('input', () => { typed = true; });
  let controller = null;

  // A clip whose raid lines up with this page's times but has few of its people may be of another raid the same night
  // (a split raid, or another guild's): the raider is asked, not stopped.
  const warning = el('p', { class: 'notice warn', id: 'send-roster-warning', role: 'status', hidden: true });
  async function check({ clip, character, start, end }, working) {
    warning.hidden = true;
    delete warning.dataset.checked;
    const roster = page.roster();
    if (!roster) return;
    working('Checking your clip against this raid page…');
    let found;
    try {
      found = await send.call('rosterCheck', { zip: clip.bytes, reference: character, start, end, pageStart: roster.start,
        pageEnd: roster.end, pageRoster: roster.characters.join(',') });
    } catch {
      return;
    }
    warning.dataset.checked = `${found.shared} of ${found.mine}, page ${found.theirs}${found.linesUp ? '' : ', other time'}`;
    if (!found.linesUp || found.same) return;
    warning.textContent = `Only ${found.shared} of the people on this raid page ${found.shared === 1 ? 'is' : 'are'} in ` +
      'your log. Is this the right raid?';
    warning.hidden = false;
  }

  const toRaid = {
    button: 'Send my clip',
    doing: 'Making the clip…',
    once: true,
    extra: el('div', {}, el('label', { class: 'field', id: 'send-name-field' }, 'Your name on this raid page', name), warning),
    // Only once the page has merged logs: then the clip is checked against who was on the raid.
    get preview() {
      return page.roster() ? check : undefined;
    },
    reset() {
      warning.hidden = true;
    },
    ready(characters) {
      if (!typed) name.value = nameFor(characters);
    },
    async deliver(clip, working) {
      const who = name.value.trim();
      if (!who) {
        name.focus();
        throw new Error('Type your name first, so the other raiders know whose clip it is.');
      }
      if (typed) store.saveName(who);
      controller = new AbortController();
      try {
        const sending = `Sending ${clip.name} (${size(clip.size)}) to this raid…`;
        working(sending, 0, 100);
        await page.upload(blob(clip.bytes), { name: who, fileName: clip.name, at: clip.raidStart, own: clip.own,
          signal: controller.signal,
          progress: (part) => working(sending, Math.round(part * 100), 100),
          checking: () => working('The server is checking the clip…') });
      } finally {
        controller = null;
      }
      page.reload();
      return { done: `Sent ${clip.name} (${size(clip.size)}) to this raid as ${who}.`,
        next: [el('p', {}, NEXT), el('p', {}, "To send another character's log too, press Start over at the top.")] };
    },
    // Another raider's log, sent as its own under their character's name.
    async deliverOther(clip, other, working) {
      controller = new AbortController();
      try {
        const sending = `Sending ${other.character}'s log, ${clip.name} (${size(clip.size)}), to this raid…`;
        working(sending, 0, 100);
        await page.upload(blob(clip.bytes), { name: other.character, fileName: clip.name, at: clip.raidStart,
          own: clip.own, signal: controller.signal,
          progress: (part) => working(sending, Math.round(part * 100), 100),
          checking: () => working(`The server is checking ${other.character}'s clip…`) });
      } finally {
        controller = null;
      }
      page.reload();
    },
    abort() {
      controller?.abort();
    }
  };

  send.mount($('send-view'), { destination: toRaid, title: 'Send it to this raid', about: 'raid', window: page.window });
  page.changed(send.windowChanged);

  // ---------- A zip dropped on the page ----------

  // A zip dropped by itself is most likely a clip already made, so it goes to "Add a zip I already made" to be sent as it
  // is, instead of having its logs clipped again. Anything else dropped goes to the view above (send.js, which listens
  // later in the same drop).
  document.addEventListener('drop', (event) => {
    const items = [...(event.dataTransfer?.items ?? [])].filter((item) => item.kind === 'file');
    if (items.length !== 1 || $('uploads').hidden || $('add-button').disabled) return;
    if (items[0].webkitGetAsEntry?.()?.isDirectory) return;
    const file = items[0].getAsFile();
    if (!file || !/\.zip$/i.test(file.name)) return;
    event.preventDefault();
    event.stopPropagation();
    $('send-drop')?.classList.remove('over');
    const files = new DataTransfer();
    files.items.add(file);
    $('clip').files = files.files;
    $('add-zip').open = true;
    $('add-status').textContent = `${file.name} (${size(file.size)}) is ready: press Add my clip to send it as it is. ` +
      'A zip of whole logs instead? Choose it with Choose log files above, to cut out just the raid.';
    $('add-zip').scrollIntoView({ block: 'center' });
    ($('uploader').value.trim() ? $('add-button') : $('uploader')).focus({ preventScroll: true });
  }, true);
  $('clip').addEventListener('change', () => { $('add-status').textContent = ''; });

  // ---------- A clip handed over from the merge page ----------

  async function offer() {
    const entry = await send.handoff.take(page.id);
    if (!entry) return;
    const say = (text) => { $('handoff-status').textContent = text; };
    $('handoff-file').textContent = entry.name;
    $('handoff-detail').textContent = `${entry.characters.join(', ')} · ${size(entry.size)}`;
    $('handoff-name').value = nameFor(entry.characters);
    $('handoff').hidden = false;
    $('handoff-send').addEventListener('click', async () => {
      const who = $('handoff-name').value.trim();
      if (!who) {
        $('handoff-name').focus();
        say('Type your name first, so the other raiders know whose clip it is.');
        return;
      }
      if (who !== nameFor(entry.characters)) store.saveName(who);
      for (const control of $('handoff').querySelectorAll('button, input')) control.disabled = true;
      try {
        say('Sending…');
        await page.upload(entry.bytes, { name: who, fileName: entry.name, at: entry.raidStart, own: entry.own ?? true,
          progress: (part) => say(`Sending… ${Math.round(part * 100)}%`), checking: () => say('Checking…') });
        await send.handoff.clear();
        $('handoff-question').hidden = true;
        $('handoff').querySelector('.actions').hidden = true;
        say(`Sent ${entry.name} to this raid as ${who}. ${NEXT}`);
        page.reload();
      } catch (e) {
        say(e.message);
        for (const control of $('handoff').querySelectorAll('button, input')) control.disabled = false;
      }
    });
    $('handoff-dismiss').addEventListener('click', async () => {
      await send.handoff.clear();
      $('handoff').hidden = true;
    });
  }

  offer();
})();
