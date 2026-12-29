// Runs the web clipper on the logs in reference.json and compares sessions and clip bytes with Forge's.
// Usage: node parity.cjs DIR   (DIR written by reference.ps1)
const fs = require('fs');
const path = require('path');
require(path.join(__dirname, '..', '..', 'Web', 'site', 'eqclip.js'));
const { discover, identify, findSessions, collect } = globalThis.EQClip;

const iso = (t) => (t === null || t === undefined ? null : new Date(t).toISOString().slice(0, 19));

async function open(logPath) {
  const blob = await fs.openAsBlob(logPath);
  return new File([blob], path.basename(logPath), { lastModified: fs.statSync(logPath).mtimeMs });
}

(async () => {
  const dir = process.argv[2];
  const reference = JSON.parse(fs.readFileSync(path.join(dir, 'reference.json'), 'utf8').replace(/^\uFEFF/, ''));
  let failures = 0;
  const fail = (message) => {
    failures++;
    console.log('  MISMATCH ' + message);
  };
  for (const log of reference) {
    const { logs } = await discover([{ file: await open(log.path), path: log.path }]);
    let source = logs.find((s) => (s.entry ? s.entry.name : null) === log.entry) ?? logs[0];
    if (!source.character) source = identify(source, log.character, log.server);
    if (source.character !== log.character || source.server !== log.server) {
      fail(`identity ${source.character}/${source.server} vs ${log.character}/${log.server}`);
    }
    const started = Date.now();
    const sessions = await findSessions(source);
    const seconds = (Date.now() - started) / 1000;
    const ours = sessions.map((s) => ({
      start: iso(s.start), end: iso(s.end), joined: s.joined, left: s.left, rejoins: s.rejoins,
      raidSignals: s.raidSignals, invitedAt: iso(s.invitedAt)
    }));
    const same = JSON.stringify(ours) === JSON.stringify(log.sessions);
    console.log(`${log.character} (${path.basename(log.path)}): ${ours.length} sessions in ${seconds.toFixed(1)} s ` +
      `(Forge ${log.findSeconds} s) ${same ? 'match' : 'DIFFER'}`);
    if (!same) {
      for (let i = 0; i < Math.max(ours.length, log.sessions.length); i++) {
        if (JSON.stringify(ours[i]) !== JSON.stringify(log.sessions[i])) {
          fail(`session ${i}: web ${JSON.stringify(ours[i])} forge ${JSON.stringify(log.sessions[i])}`);
          break;
        }
      }
    }
    let bytes = 0;
    for (const clip of log.clips) {
      const part = await collect(source, Date.parse(clip.start + 'Z'), Date.parse(clip.end + 'Z'));
      const expected = fs.readFileSync(clip.file);
      const stats = { entry: part.entry, kept: part.kept, scanned: part.scanned, combat: part.combat,
        first: iso(part.first), last: iso(part.last) };
      const want = { entry: clip.entry, kept: clip.kept, scanned: clip.scanned, combat: clip.combat,
        first: clip.first, last: clip.last };
      if (JSON.stringify(stats) !== JSON.stringify(want)) fail(`${clip.entry}: web ${JSON.stringify(stats)} forge ${JSON.stringify(want)}`);
      if (Buffer.compare(Buffer.from(part.bytes), expected) !== 0) {
        let at = 0;
        while (at < expected.length && part.bytes[at] === expected[at]) at++;
        fail(`${clip.entry}: bytes differ at ${at} (web ${part.bytes.length}, forge ${expected.length})`);
      }
      bytes += expected.length;
    }
    console.log(`  ${log.clips.length} clips, ${bytes.toLocaleString()} bytes compared`);
  }
  console.log(failures === 0 ? 'ALL MATCH' : `${failures} mismatches`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
