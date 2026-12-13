// Cross-repository integration test. Run the actual catalog package and compare
// both reports to the server fixture without signing in or connecting to Dolphin.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");
const client = createRequire(path.resolve(__dirname, "../../SaltshakerClient/package.json"));
const { SlpParser, Command } = client("@slippi/slippi-js");
const register = client("./bridges/gameStatsBridge");
const dolphinFrames = client("./bridges/dolphinFrames");
const expected = require("../../SaltshakerServer/SaltshakerServer.Tests/Fixtures/GameStatsFixture.json");
const catalog = path.resolve(__dirname, "../../SaltshakerPlugins");
const manifest = require(path.join(catalog, "catalog/plugins/slippi-ssbm.json"));

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stats-fixture-"));
  try {
    // Redirect Electron's profile and logs in this standalone test process.
    // Use the desktop's actual installer, permission checks and sandbox.
    client.cache[client.resolve("electron")] = { loaded: true, exports: { app: { getPath: () => root } } };
    client.cache[client.resolve("electron-log")] = { loaded: true, exports: { info() {}, warn() {}, error: console.error } };
    const PluginManager = client("./PluginManager");
    const manager = new PluginManager({ getWebContents: () => ({ send() {} }) }, null,
      { get: (_plugin, _key, fallback) => fallback });
    const file = path.join(catalog, "plugins", manifest.id, path.basename(manifest.artifactUrl));
    const installed = await manager.installPlugin({ ...manifest, bytes: fs.readFileSync(file) });
    const packaged = require(path.join(installed.path, "manifest.json"));
    assert.equal(packaged.version, manifest.version);
    assert.equal(packaged.stats.schemaVersion, manifest.statsSchemaVersion);
    for (const permission of ["stats.report", "dolphin.frames"]) {
      assert.ok(manifest.permissions.includes(permission));
      assert.ok(packaged.permissions.includes(permission));
    }
    for (const slot of [0, 1]) {
      const user = { uid: "fixture" + slot, connectCode: "TST#" + slot };
      const handlers = {};
      manager.gameStats = register({ root, getPortalOrigin: () => "fixture", notify() {},
        ipcMain: { handle: (name, fn) => { handlers[name] = fn; } } });
      handlers["stats:bind"](null, [{ pluginId: manifest.id, owner: crypto.randomUUID() }]);
      const feed = dolphinFrames();
      manager.setHostBridges({
        fileBridge: { readJson: async () => user },
        dolphinBridge: { watchFrames: feed.watchFrames, subscribe() {}, unsubscribe() {},
          subscribeSpectate() {}, unsubscribeSpectate() {} }
      });
      await manager.runInstalledPlugin(manifest.id);
      assert.deepEqual(manager.listRunningPlugins(), [manifest.id]);
      const parser = new SlpParser();
      parser.on("settings", feed.settings);
      parser.on("finalized-frame", feed.frame);
      parser.on("end", e => feed.end(e, parser.getLatestFrameNumber()));
      parser.handleCommand(Command.GAME_START, {
        slpVersion: "3.14.0", gameMode: 8, isTeams: false, stageId: 31, startingTimerSeconds: 480,
        players: [0, 1].map(playerIndex => ({ playerIndex, userId: "fixture" + playerIndex, type: 0,
          connectCode: "TST#" + playerIndex, startStocks: 4, characterId: playerIndex ? 20 : 2 })),
        matchInfo: { matchId: "test-match", gameNumber: 1, tiebreakerNumber: 0 }
      });
      for (let frame = -123; frame <= 1800; frame++) {
        for (const playerIndex of [0, 1]) {
          const hit = playerIndex === 1 && frame >= 0 && frame % 450 === 449;
          const attacking = playerIndex === 0 && frame >= 0 && frame % 450 >= 445;
          parser.handleCommand(Command.POST_FRAME_UPDATE, { frame, playerIndex, isFollower: false,
            percent: hit ? 75.25 : 0, lastHitBy: hit ? 0 : 255, actionStateId: hit ? 75 : attacking ? 44 : 14,
            actionStateCounter: frame % 450, lastAttackLanded: 2, stocksRemaining: playerIndex ? 4 - Math.max(0, Math.floor(frame / 450)) : 4 });
        }
        parser.handleCommand(Command.FRAME_BOOKEND, { frame, latestFinalizedFrame: frame - 4 });
      }
      assert.equal(handlers["stats:poll"]().queued, 0);
      parser.handleCommand(Command.GAME_END, { gameEndMethod: 2 });
      const { item, queued } = handlers["stats:poll"]();
      assert.equal(queued, 1);
      assert.equal(item.payload.localSlot, slot);
      assert.equal(item.payload.pairs[0].metrics.damage_dealt, 301);
      assert.equal(item.payload.pairs[0].metrics.kos, 4);
      const facts = ({ reportId, startedUtc, endedUtc, ...data }) => data;
      assert.deepEqual(facts(item.payload), facts(expected[slot]));
      await manager.stopPlugin(manifest.id);
    }
    console.log("Both players' completed reports match the server fixture.");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
