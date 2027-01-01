// "Send my raid log" commands for worker.js: the Windows clipper's steps, run by ForgeWeb.Bridge (Bridge.Send.cs).
// engine() gives worker.js's bridge and Emscripten FS once the runtime has started. Arguments name a log `log`, never
// `id`: worker.js's messages already use `id` for the request.
export default function sendCommands(engine, { mount, unmount, folders }) {
  const bridge = () => engine().bridge;
  const FS = () => engine().FS;
  return {
    // One chosen file. path comes back null when nothing in it is listed (not a log, or an older copy of a listed one).
    sendAdd({ file, origin, install, modified, written, named }) {
      const path = mount(file);
      let result;
      try {
        result = JSON.parse(bridge().SendAdd(path, origin, install, modified, written, named));
      } catch (error) {
        unmount(path);
        throw error;
      }
      if (result.kept === 0) unmount(path);
      for (const old of result.unused) unmount(old);
      return { ...result, path: result.kept === 0 ? null : path };
    },
    // A fresh copy of a file EverQuest has written to since it was chosen, mounted at the same path.
    sendRefresh({ path, file, modified, written }) {
      const folder = folders.get(path);
      if (!folder) throw new Error(`${file.name} is no longer listed.`);
      FS().unmount(folder);
      FS().mount(FS().filesystems.WORKERFS, { files: [file] }, folder);
      return JSON.parse(bridge().SendTouch(path, modified, written));
    },
    sendIdentify: ({ log, character, server }) => JSON.parse(bridge().SendIdentify(log, character, server)),
    sendSuggest: ({ log }) => JSON.parse(bridge().SendSuggest(log)),
    sendRaids: ({ log }) => JSON.parse(bridge().SendRaids(log)),
    // The session that is a shared raid page's raid (start and end on its reference character's clock), or null. zone:
    // that clock's UTC offset in minutes, if the page knows it; local: this computer's at the raid's start.
    sendMatch: ({ log, start, end, zone, local }) =>
      JSON.parse(bridge().SendMatch(log, start, end, zone ?? Number.NaN, local ?? Number.NaN)),
    sendClip: ({ log, start, end }) => JSON.parse(bridge().SendClip(log, start, end)),
    sendScreen: () => JSON.parse(bridge().SendScreen()),
    sendCheck: ({ log }) => JSON.parse(bridge().SendCheck(log)),
    sendBoxed: () => JSON.parse(bridge().SendBoxed()),
    // The zip's bytes travel to the page without a copy (worker.js transfers result.bytes).
    sendSave: ({ characters }) => ({ ...JSON.parse(bridge().SendSave(characters)), bytes: bridge().SendZip() }),
    // Another raider's log of the chosen raid on their own clock ({ other } to send as its own log, or { leftOut }).
    sendOther: ({ log }) => JSON.parse(bridge().SendOther(log)),
    sendSaveOther: ({ log }) => ({ ...JSON.parse(bridge().SendSaveOther(log)), bytes: bridge().SendZip() }),
    // A new raid page's settings from a clip just made (Bridge.Start.cs): its raid, and a name from what it fought.
    startView: ({ zip, reference, start, end }) => JSON.parse(bridge().StartView(zip, reference, start, end)),
    // Whether a clip is of a raid page's raid, by its times and people (Bridge.Start.cs).
    rosterCheck: ({ zip, reference, start, end, pageStart, pageEnd, pageRoster }) =>
      JSON.parse(bridge().RosterCheck(zip, reference, start, end, pageStart, pageEnd, pageRoster))
  };
}
