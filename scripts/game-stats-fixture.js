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
const fixture = require.resolve("../../SaltshakerServer/SaltshakerServer.Tests/Fixtures/GameStatsFixture.json");
const expected = require(fixture);
const reports = [];
const catalog = path.resolve(__dirname, "../../SaltshakerPlugins");
const manifest = require(path.join(catalog, "catalog/plugins/slippi-ssbm.json"));

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stats-fixture-"));
  try {
    // Redirect Electron's profile and logs in this standalone test process.
    // Use the desktop's actual installer, permission checks and sandbox.
    client.cache[client.resolve("electron")] = { loaded: true, exports: { app: { getPath: () => root } } };
    client.cache[client.resolve("electron-log")] = { loaded: true, exports: { info() {}, warn() {}, error: console.error } };
    client.cache[client.resolve("./bridges/postJson")] = { loaded: true, exports: async (_, { variables }) => ({
      data: { getUser: { rankedNetplayProfile: {
        ratingUpdateCount: 10, ratingOrdinal: variables.cc === "TST#0" ? 1501.25 : 1672.75
      } } }
    }) };
    const PluginManager = client("./PluginManager");
    const manager = new PluginManager({ getWebContents: () => ({ send() {} }) }, null,
      { get: (_plugin, _key, fallback) => fallback });
    const file = path.join(catalog, "plugins", manifest.id, path.basename(manifest.artifactUrl));
    const installed = await manager.installPlugin({ ...manifest, bytes: fs.readFileSync(file) });
    const packaged = require(path.join(installed.path, "manifest.json"));
    assert.equal(packaged.version, manifest.version);
    assert.equal(packaged.stats.schemaVersion, manifest.statsSchemaVersion);
    for (const permission of ["stats.report", "stats.import", "dolphin.frames", "dolphin.inputs"]) {
      assert.ok(manifest.permissions.includes(permission));
      assert.ok(packaged.permissions.includes(permission));
    }
    for (const slot of [0, 1]) {
      const user = { uid: "fixture" + slot, connectCode: "TST#" + slot };
      const handlers = {};
      manager.gameStats = register({ root, getPortalOrigin: () => "fixture", notify() {}, chooseFolder: () => null,
        ipcMain: { handle: (name, fn) => { handlers[name] = fn; } } });
      const owner = crypto.randomUUID();
      handlers["stats:bind"](null, [{ pluginId: manifest.id, owner,
        metrics: ["rating_ordinal", "openings", "input_frames", "omitted_openings",
          "rating_estimate", "rating_season_start", "rating_estimated_at", "rating_final"] }]);
      const feed = dolphinFrames();
      manager.setHostBridges({
        fileBridge: { readJson: async () => user },
        dolphinBridge: { watchFrames: feed.watchFrames, subscribe() {}, unsubscribe() {},
          subscribeSpectate() {}, unsubscribeSpectate() {} }
      });
      await manager.runInstalledPlugin(manifest.id);
      assert.deepEqual(manager.listRunningPlugins(), [manifest.id]);
      const status = () => handlers["stats:imports"](null, { op: "status", owner, pluginId: manifest.id });
      assert.equal((await status()).extension, "slp");
      assert.equal((await status()).canEnrich, true);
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
      await new Promise(resolve => setImmediate(resolve));
      for (let frame = -123; frame <= 1800; frame++) {
        for (const playerIndex of [0, 1]) {
          parser.handleCommand(Command.PRE_FRAME_UPDATE, { frame, playerIndex, isFollower: false,
            physicalButtons: frame === 60 ? 3 : 0, joystickX: frame === 120 ? 1 : 0,
            joystickY: 0, cStickX: 0, cStickY: 0, physicalLTrigger: 0, physicalRTrigger: 0 });
          const hit = playerIndex === 1 && frame >= 0 && frame % 450 === 449;
          const death = playerIndex === 1 && frame > 0 && frame % 450 === 0;
          const attacking = playerIndex === 0 && frame >= 0 && frame % 450 >= 445;
          parser.handleCommand(Command.POST_FRAME_UPDATE, { frame, playerIndex, isFollower: false,
            percent: hit ? 75.25 : 0, lastHitBy: hit ? 0 : 255, actionStateId: hit ? 75 : death ? 1 : attacking ? 44 : frame === 20 ? 65 : 14,
            lCancelStatus: frame === 20 ? playerIndex + 1 : 0,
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
      assert.equal(item.payload.players[0].metrics.rating_ordinal, 1501.25);
      assert.equal(item.payload.players[1].metrics.rating_ordinal, 1672.75);
      assert.equal(item.payload.players[0].metrics.inputs, 3);
      assert.equal(item.payload.players[0].metrics.digital_inputs, 2);
      assert.equal(item.payload.players[0].metrics.l_cancels, 1);
      assert.equal(item.payload.players[1].metrics.l_cancels, 0);
      assert.equal(item.payload.pairs[0].metrics.neutral_wins, 4);
      assert.doesNotMatch(JSON.stringify(item.payload), /TST#|fixture[01]|joystickX|physicalButtons/);
      const facts = ({ reportId, startedUtc, endedUtc, ...data }) => data;
      // The server fixture may have been recorded with an earlier plugin release.
      if (process.argv.includes("--update")) reports.push({ ...expected[slot], ...facts(item.payload) });
      else assert.deepEqual(facts(item.payload), { ...facts(expected[slot]), pluginVersion: packaged.version });
      await manager.stopPlugin(manifest.id);
      assert.equal((await status()).ready, false);
    }
    if (reports.length) fs.writeFileSync(fixture, JSON.stringify(reports, null, 2) + "\n");
    console.log(reports.length ? "Updated the two-player fixture." : "Both players' completed reports match the server fixture.");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
