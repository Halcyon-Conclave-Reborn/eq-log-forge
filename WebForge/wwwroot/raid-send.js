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

  const toRaid = {
    button: 'Send my clip',
    doing: 'Making the clip…',
    once: true,
    extra: el('label', { class: 'field', id: 'send-name-field' }, 'Your name on this raid page', name),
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
        await page.upload(blob(clip.bytes), { name: who, fileName: clip.name, signal: controller.signal,
          progress: (part) => working(sending, Math.round(part * 100), 100),
          checking: () => working('The server is checking the clip…') });
      } finally {
        controller = null;
      }
      page.reload();
      return { done: `Sent ${clip.name} (${size(clip.size)}) to this raid as ${who}.`, next: [el('p', {}, NEXT)] };
    },
    abort() {
      controller?.abort();
    }
  };

  send.mount($('send-view'), { destination: toRaid, title: 'Send it to this raid', about: 'raid', window: page.window });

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
        await page.upload(entry.bytes, { name: who, fileName: entry.name,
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
