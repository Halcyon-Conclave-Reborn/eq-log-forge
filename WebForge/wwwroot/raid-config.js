// EQ Log Forge: shared raid pages. Where the raid API and the storage it hands out links to live. These two origins
// are also the only ones the Content-Security-Policy of raids.html, raid.html and loot.html lets the pages connect to;
// change them together (Tests/RaidPagesTests.cs checks that they match).
window.ForgeRaids = {
  api: 'https://eqlogforge-raids.azurewebsites.net/api',
  storage: 'https://eqlogforgeraids.blob.core.windows.net'
};
