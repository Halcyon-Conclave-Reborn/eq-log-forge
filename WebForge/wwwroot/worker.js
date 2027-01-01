// Runs the Forge engine (.NET, ForgeWeb.Bridge) off the page's thread so the page stays responsive while it works.
// Chosen files are mounted read-only with WORKERFS: .NET reads them in place, so big logs aren't copied into memory.
import { dotnet } from './_framework/dotnet.js';
import sendCommands from './send-worker.js';

let bridge = null;
let FS = null;
let mounts = 0;
const folders = new Map(); // mounted file path -> its mount folder

try {
  const runtime = await dotnet.create();
  runtime.setModuleImports('forge', { progress: (text) => self.postMessage({ progress: text }) });
  bridge = (await runtime.getAssemblyExports(runtime.getConfig().mainAssemblyName)).ForgeWeb.Bridge;
  FS = runtime.Module.FS;
  if (!FS?.filesystems?.WORKERFS) throw new Error('This build cannot read files in place.');
  self.postMessage({ ready: true });
} catch (error) {
  self.postMessage({ ready: false, error: String(error?.message ?? error) });
}

function mount(file) {
  const folder = `/in/${++mounts}`;
  FS.mkdirTree(folder);
  FS.mount(FS.filesystems.WORKERFS, { files: [file] }, folder);
  const path = `${folder}/${file.name}`;
  folders.set(path, folder);
  return path;
}

function unmount(path) {
  const folder = folders.get(path);
  if (!folder) return;
  folders.delete(path);
  FS.unmount(folder);
  FS.rmdir(folder);
}

const commands = {
  // files: File[] -> [{ name, path, found, error }] plus the full list of logs. Each file is added on its own, so one
  // that can't be read (a broken zip, say) is left out and the rest still load.
  add({ files }) {
    const added = [];
    for (const file of files) {
      let path = null;
      try {
        path = mount(file);
        const { found } = JSON.parse(bridge.Add(path));
        if (found === 0) unmount(path);
        added.push({ name: file.name, path, found });
      } catch (error) {
        if (path) unmount(path);
        added.push({ name: file.name, path, found: 0, error: String(error?.message ?? error) });
      }
    }
    return { added, sources: JSON.parse(bridge.Sources()) };
  },
  remove({ path }) {
    const list = JSON.parse(bridge.Remove(path));
    unmount(path);
    return list;
  },
  identify: ({ key, character, server }) => JSON.parse(bridge.Identify(key, character, server)),
  suggest: () => JSON.parse(bridge.Suggest()),
  sessions: ({ reference }) => JSON.parse(bridge.Sessions(reference)),
  build: ({ reference, start, end }) => JSON.parse(bridge.Build(reference, start, end)),
  timeline: ({ bins }) => JSON.parse(bridge.Timeline(bins)),
  timelineDetail: ({ name, start, end }) => bridge.TimelineDetail(name, start, end),
  summary: () => bridge.Summary(),
  export: () => bridge.Export(),
  // The Fights view (fights.js).
  fights: () => JSON.parse(bridge.Fights()),
  fight: ({ start, end }) => JSON.parse(bridge.Fight(start, end)),
  whatDiffered: ({ query }) => JSON.parse(bridge.WhatDiffered(JSON.stringify(query))),
  whatDifferedEvent: ({ query, index }) => JSON.parse(bridge.WhatDifferedEvent(JSON.stringify(query), index)),
  // The segment picker (segments.js) at the top of the Fights view.
  segments: () => JSON.parse(bridge.Segments()),
  // One fight's ability rows and death recaps, for a player's breakdown (breakdown.js).
  breakdown: ({ number }) => JSON.parse(bridge.Breakdown(number)),
  events: ({ number }) => JSON.parse(bridge.Events(number)),
  // One fight's death timelines, for the Deaths tab (deaths.js).
  deaths: ({ number }) => JSON.parse(bridge.Deaths(number)),
  // One fight's graphs over time (graphs.js).
  graphs: ({ number }) => JSON.parse(bridge.Graphs(number)),
  // One fight's casts, abilities, interrupts and spell effects, for the Abilities and Buffs & Debuffs tabs (abilities.js, buffs.js).
  actions: ({ number }) => JSON.parse(bridge.Actions(number)),
  // One fight's mez breaks and mez landings, for the Crowd Control tab (cc.js).
  cc: ({ number }) => JSON.parse(bridge.CrowdControl(number)),
  // One fight's swings at the raid, aggro abilities, aggro pulls and early deaths, for the Tanking tab (tanking.js).
  tanking: ({ number }) => JSON.parse(bridge.Tanking(number)),
  // A raid dump's file read and checked, one fight's support and the raid's groups, for the Support tab (support.js) and
  // the raid dumps added (dumps.js); dumps is the list of those (readDump's), which the page keeps.
  readDump: ({ text, fileName, made, source, utcOffset }) =>
    JSON.parse(bridge.ReadDump(text, fileName ?? '', made ?? '', source, utcOffset ?? 0)),
  support: ({ number, dumps }) => JSON.parse(bridge.Support(number, JSON.stringify(dumps ?? []))),
  supportRaid: ({ dumps }) => JSON.parse(bridge.SupportRaid(JSON.stringify(dumps ?? []))),
  // One fight's cast times and healing by target, for the role views on the Abilities tab (roles.js).
  roles: ({ number }) => JSON.parse(bridge.Roles(number)),
  // The Loot view (loot.js).
  loot: ({ settings }) => JSON.parse(bridge.Loot(settings)),
  lootHolders: ({ query }) => JSON.parse(bridge.LootHolders(query)),
  lootScan: ({ reference }) => JSON.parse(bridge.LootScan(reference)),
  // The Encounters view (encounters.js).
  encounters: () => JSON.parse(bridge.Encounters())
};
Object.assign(commands, sendCommands(() => ({ bridge, FS }), { mount, unmount, folders }));

self.onmessage = ({ data: { id, command, ...args } }) => {
  try {
    if (!bridge) throw new Error('The merge engine did not start.');
    const result = commands[command](args);
    const bytes = result instanceof Uint8Array ? result : result?.bytes instanceof Uint8Array ? result.bytes : null;
    self.postMessage({ id, result }, bytes ? [bytes.buffer] : []);
  } catch (error) {
    self.postMessage({ id, error: String(error?.message ?? error) });
  }
};
