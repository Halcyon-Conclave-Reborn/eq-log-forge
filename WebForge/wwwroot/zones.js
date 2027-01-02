// Zone names shortened for showing, as the engine does (Core/ZoneNames.cs). The game names a house or guild hall in a
// housing neighborhood by its address ("Sunrise Village, 12 Lantern Way, Palatial Guild Hall"): that shows as its
// building ("Guild Hall" for any guild hall, else "Three Room House" and so on), with the full name on hover. Other zones
// keep their names, commas and all ("Temple of Vorn, Upper Floors").
//   ForgeZones.short(name)   the name to show
//   ForgeZones.title(name)   the full name for a hover title when it was shortened, else null
//   ForgeZones.line(text)    the game's zone line ("You have entered X.") with its zone shortened
(() => {
  // Neighborhood, number and street, building.
  const ADDRESS = /^[^,]+, \d+[^,]*, ([^,]+)$/;
  const ENTERED = /^(You have entered )(.+)(\.)$/;

  function short(name) {
    if (typeof name !== 'string') return name;
    const m = ADDRESS.exec(name.trim());
    if (!m) return name;
    const building = m[1].trim();
    return /guild hall$/i.test(building) ? 'Guild Hall' : building;
  }

  const title = (name) => typeof name === 'string' && short(name) !== name ? name : null;

  function line(text) {
    const m = typeof text === 'string' ? ENTERED.exec(text) : null;
    return m ? `${m[1]}${short(m[2])}${m[3]}` : text;
  }

  window.ForgeZones = { short, title, line };
})();
