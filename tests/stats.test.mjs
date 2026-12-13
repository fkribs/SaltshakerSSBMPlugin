import test from "node:test";
import assert from "node:assert/strict";
import { createStatsCollector } from "../src/stats.mjs";

function fixture(local = "a") {
  let result = null;
  const settings = { gameMode: 8, stageId: 31, isTeams: false, startingTimerSeconds: 480,
    matchInfo: { matchId: "match", gameNumber: 2, tiebreakerNumber: 0 },
    players: ["a", "b"].map((userId, playerIndex) => ({ userId, playerIndex, type: 0,
      characterId: 2, startStocks: 4, connectCode: userId + "#123" })) };
  const collector = createStatsCollector({ stats: { begin: initial => ({
    active: true, abort() {}, complete: facts => { result = { ...initial, ...facts }; }
  }) } }, local, "");
  function frame(n, stocks, percent, other = 0, hit = false) {
    return collector.frame({ frame: n, players: [
      { post: { frame: n, playerIndex: 0, stocksRemaining: 4, percent: other, lastHitBy: 255,
        actionStateId: hit ? 44 : 14, lastAttackLanded: 2 } },
      { post: { frame: n, playerIndex: 1, stocksRemaining: stocks, percent, lastHitBy: hit ? 0 : 255,
        actionStateId: hit ? 75 : 14 } }
    ] });
  }
  return { collector, settings, frame, result: () => result };
}

test("both slots report the same game, sums survive stock resets, ambiguous deaths are missing", () => {
  for (const local of ["a", "b"]) {
    const f = fixture(local);
    assert.equal(f.collector.start(f.settings), true);
    for (let n = -123; n <= 0; n++) f.frame(n, 4, 0);
    f.frame(1, 3, 0);
    f.frame(2, 3, 75.25, 0, true);
    f.frame(2, 3, 999, 0, true); // ignore a duplicate finalized frame
    f.frame(3, 2, 0);
    f.frame(4, 2, 50);
    f.frame(5, 1, 0);
    f.frame(6, 1, 98.66, 0, true);
    f.frame(7, 0, 0);
    assert.equal(f.result(), null);
    f.collector.end({ gameEndMethod: 2 }, 7);
    const game = f.result();
    assert.equal(game.partial, false);
    assert.equal(game.gameKey, "match:2:0");
    assert.equal(game.localSlot, local === "a" ? 0 : 1);
    assert.deepEqual(game.events.map(e => e.kind), ["sd", "ko", "unknown", "ko"]);
    assert.equal(game.players[1].metrics.self_destructs, undefined);
    assert.deepEqual(game.pairs[0].metrics, { damage_dealt: 173.91, kos: 2 });
  }
});

test("spectators, unsupported settings, LRAS, unresolved and fractional ties stay local", () => {
  const spectator = fixture("c");
  assert.equal(spectator.collector.start(spectator.settings), false);
  for (const patch of [{ isTeams: true }, { gameMode: 2 }, { matchInfo: null }]) {
    const f = fixture();
    assert.equal(f.collector.start({ ...f.settings, ...patch }), false);
  }
  for (const gameEndMethod of [0, 1, 2, 3, 7]) {
    const f = fixture();
    f.collector.start(f.settings);
    f.frame(10761, 4, 30.1, 30.8);
    f.collector.end({ gameEndMethod }, 10761);
    assert.equal(f.result(), null);
  }
});

test("a gap retains a decisive timeout without inventing counters", () => {
  const f = fixture();
  f.collector.start(f.settings);
  f.frame(28761, 3, 60);
  f.collector.end({ gameEndMethod: 1 }, 28761);
  assert.equal(f.result().players[0].outcome, "win");
  assert.equal(f.result().partial, true);
  assert.deepEqual(f.result().pairs, []);
  assert.deepEqual(f.result().players[0].metrics, { stocks_lost: 0 });
});

test("source loss, missing final posts and an unflushed last frame cancel the report", () => {
  for (const finish of [c => c.abort(), c => c.frame(null), c => c.frame({ frame: 2, players: {} }), () => {}]) {
    const f = fixture();
    f.collector.start(f.settings);
    f.frame(1, 0, 0);
    finish(f.collector);
    f.collector.end({ gameEndMethod: 2 }, 2);
    assert.equal(f.result(), null);
  }
});

test("missing posts downgrade just that game, with no data carried into the next game", () => {
  const f = fixture();
  f.collector.start(f.settings);
  f.collector.frame({ frame: -123, players: {} });
  for (let n = -122; n <= 1; n++) f.frame(n, 4, 10);
  f.collector.end({ gameEndMethod: 1 }, 1);
  assert.equal(f.result().partial, true);
  f.collector.start(f.settings);
  for (let n = -123; n <= 1; n++) f.frame(n, 4, 10);
  f.collector.end({ gameEndMethod: 1 }, 1);
  assert.equal(f.result().partial, false);
  assert.deepEqual(f.result().pairs[0].metrics, { damage_dealt: 0, kos: 0 });
});
