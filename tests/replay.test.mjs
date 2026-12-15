import test from "node:test";
import assert from "node:assert/strict";
import { ownsReplay } from "../src/replay.mjs";
import { replayIdentity } from "../src/stats.mjs";
import plugin from "../src/index.js";
import { SlippiGame } from "@slippi/slippi-js";

const me = { uid: "CaseSensitiveID", connect_code: "mine＃123" };
const local = { userId: me.uid, connectCode: "MINE#123" };
const other = { userId: "opponent", connectCode: "RIVAL#123" };

test("the plugin entry point passes the handle capability through both rescan and full import", async t => {
  const settings = { gameMode: 8, isTeams: false, stageId: 31, startingTimerSeconds: 480,
    matchInfo: { matchId: "match", gameNumber: 1, tiebreakerNumber: 0 },
    players: [other, local].map((p, playerIndex) =>
      ({ ...p, playerIndex, type: 0, startStocks: 4, characterId: 2 })) };
  const frames = {};
  for (let frame = -123; frame <= 3; ++frame) frames[frame] = { frame, players: settings.players.map(({ playerIndex }) =>
    ({ post: { frame, playerIndex, stocksRemaining: 4, percent: playerIndex, lastHitBy: 6,
      actionStateId: frame === 1 ? 264 : 14 } })) };
  for (const [method, value] of Object.entries({ getSettings: settings, getGameEnd: { gameEndMethod: 1 },
    getMetadata: { startAt: "2026-04-12T15:05:40Z" }, getLatestFrame: frames[3], getFrames: frames }))
    t.mock.method(SlippiGame.prototype, method, () => value);
  for (const preview of [true, false]) {
    for (const supported of [true, false, undefined]) {
      const result = await plugin.readReplay(Buffer.alloc(1), replayIdentity(me), ["taunts"], preview, supported);
      assert.equal(result.players[0].handle, supported ? other.connectCode : undefined);
      assert.equal(result.players[1].handle, undefined);
      if (!preview) assert.equal(result.players[1].metrics.taunts, 1);
    }
  }
});

test("import requires all configured identifiers on one player, regardless of port", () => {
  const identity = replayIdentity(me);
  assert.deepEqual(identity, { uid: me.uid, connectCode: local.connectCode });
  assert.ok(ownsReplay([local, other], identity));
  assert.ok(ownsReplay([other, local], identity));
  assert.ok(ownsReplay([local, other], { uid: me.uid }));
  assert.ok(ownsReplay([local, other], { connectCode: " mine#123 " }));
  assert.ok(!ownsReplay([local, other], {}));
  for (const players of [
    [other], [local, local], [local, { ...other, connectCode: local.connectCode }],
    [{ ...local, userId: me.uid.toUpperCase() }, other],
    [{ ...local, connectCode: other.connectCode }, { ...other, connectCode: local.connectCode }],
    [{ userId: me.uid }, other], [{ connectCode: local.connectCode }, other],
    [{ ...local, connectCode: "OTHER#1" }, other], [{ ...local, userId: "another" }, other]
  ]) assert.equal(ownsReplay(players, identity), false);
});
