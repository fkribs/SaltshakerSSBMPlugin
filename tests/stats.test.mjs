import test from "node:test";
import assert from "node:assert/strict";
import { createStatsCollector, playerReference } from "../src/stats.mjs";
import { createProfileLookup, createRankOverlay } from "../src/rank-overlay.js";

function fixture(local = "a", profiles, supportsMetric = () => true, supportsPlayerHandles = false) {
  let result = null;
  const settings = { gameMode: 8, stageId: 31, isTeams: false, startingTimerSeconds: 480,
    matchInfo: { matchId: "match", gameNumber: 2, tiebreakerNumber: 0 },
    players: ["a", "b"].map((userId, playerIndex) => ({ userId, playerIndex, type: 0,
      characterId: 2, startStocks: 4, connectCode: userId + "#123" })) };
  const collector = createStatsCollector({ stats: { begin: initial => ({
    active: true, supportsMetric, supportsPlayerHandles, abort() {}, complete: facts => { result = { ...initial, ...facts }; }
  }) } }, local, "", profiles);
  function frame(n, stocks, percent, other = 0, hit = false, post = {}) {
    return collector.frame({ frame: n, players: [
      { post: { frame: n, playerIndex: 0, stocksRemaining: 4, percent: other, lastHitBy: 255,
        actionStateId: hit ? 44 : 14, lastAttackLanded: 2 } },
      { post: { frame: n, playerIndex: 1, stocksRemaining: stocks, percent, lastHitBy: hit ? 0 : 255,
        actionStateId: hit ? 75 : 14, ...post } }
    ] });
  }
  return { collector, settings, frame, result: () => result };
}

test("history labels use only a validated opponent connect code when the host supports it", () => {
  for (const handles of [false, true]) {
    const f = fixture("b", undefined, undefined, handles);
    f.settings.players[0].connectCode = " ａｂＣ＃１２３ ";
    f.collector.start(f.settings);
    f.frame(28761, 3, 60);
    f.collector.end({ gameEndMethod: 1 }, 28761);
    assert.equal(f.result().players[0].handle, handles ? "ABC#123" : undefined);
    assert.equal(f.result().players[1].handle, undefined);
  }
  for (const connectCode of [null, "uid:123", "bad#<x>", "a".repeat(31) + "#1"])
    assert.equal(playerReference({ playerIndex: 1, userId: "secret", connectCode }, 0, true).handle, undefined);
});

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
    assert.deepEqual(game.events.map(e => e.kind), ["sd", "ko", "neutral_win", "unknown", "ko", "neutral_win"]);
    assert.equal(game.events[1].details.move_id, 2);
    assert.equal(game.events[2].details.damage, 75.25);
    assert.equal(game.events[2].details.moves, 1);
    assert.equal(game.events[2].actor, 0);
    assert.equal(game.events[2].target, 1);
    assert.equal(game.players[1].metrics.self_destructs, undefined);
    assert.deepEqual(game.pairs[0].metrics, { damage_dealt: 173.91, kos: 2, openings: 2, successful_conversions: 0,
      neutral_wins: 2, neutral_exchanges: 2, counter_hits: 0, counter_exchanges: 0, trades: 0, beneficial_trades: 0 });
  }
});

test("Slippi's unhit value and the previous KO's death frames do not hide a zero-percent SD", () => {
  const f = fixture("b");
  f.collector.start(f.settings);
  const clean = { lastHitBy: 6 };
  for (let n = -123; n <= 0; n++) f.frame(n, 4, 0, 0, false, n === -123 ? { lastHitBy: 0 } : clean);
  f.frame(1, 4, 75, 0, true);
  for (let n = 2; n < 10; n++)
    f.frame(n, 3, 75, 0, false, { lastHitBy: 0, actionStateId: 1 });
  for (let n = 10; n <= 70; n++) f.frame(n, 3, 0, 0, false, clean);
  f.frame(71, 2, 0, 0, false, { ...clean, actionStateId: 0 });
  f.collector.end({ gameEndMethod: 1 }, 71);
  const game = f.result();
  assert.deepEqual(game.events.map(e => e.kind), ["ko", "neutral_win", "sd"]);
  assert.equal(game.players[1].metrics.self_destructs, 1);
  assert.equal(game.events.at(-1).details.start_ms, 817);
});

test("a hit at zero, damage healed to zero, or missing hit evidence keeps the SD count unknown", () => {
  for (const sample of [{ lastHitBy: 0 }, { lastHitBy: null }, { lastHitBy: 6, percent: 2 }]) {
    const f = fixture("b");
    f.collector.start(f.settings);
    for (let n = -123; n <= 2; n++) f.frame(n, 4, 0, 0, false, n === 1 ? sample : { lastHitBy: 6 });
    f.frame(3, 3, 0, 0, false, { lastHitBy: 6, actionStateId: 0 });
    f.collector.end({ gameEndMethod: 1 }, 3);
    assert.equal(f.result().events[0].kind, "unknown");
    assert.equal(f.result().players[1].metrics.self_destructs, undefined);
  }
});

test("older clients and portals get the original report without lookups or unsupported fields", () => {
  for (const supports of [null, key => ["damage_dealt", "kos", "self_destructs", "stocks_lost"].includes(key)]) {
    const f = fixture("a", { lookup() { assert.fail("No extra profile lookup"); } }, supports);
    assert.ok(f.collector.start(f.settings));
    for (let n = -123; n <= 0; n++) f.frame(n, 4, 0);
    f.frame(1, 4, 40, 0, true);
    f.frame(2, 3, 0);
    f.collector.end({ gameEndMethod: 1 }, 2);
    const game = f.result();
    assert.equal(game.partial, false);
    assert.equal(game.metrics, undefined);
    assert.deepEqual(game.events, [{ seq: 0, atMs: 683, kind: "ko", actor: 0, target: 1, percent: 40 }]);
    assert.deepEqual(game.pairs[0].metrics, { damage_dealt: 40, kos: 1 });
    assert.deepEqual(game.players[1].metrics, { stocks_lost: 1, self_destructs: 0 });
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

test("only an explicit player LRAS gives complementary private quit counts and no winner", () => {
  for (const quit of [0, 1, -1, 2, undefined]) {
    for (const supports of [true, false]) {
      const f = fixture("a", null, () => supports);
      f.collector.start(f.settings);
      for (let n = -123; n <= 20; n++) f.frame(n, 3, 50);
      f.collector.end({ gameEndMethod: 7, lrasInitiatorIndex: quit }, 20);
      if (!supports || ![0, 1].includes(quit)) {
        assert.equal(f.result(), null);
        continue;
      }
      const game = f.result();
      assert.equal(game.finish.quitSlot, quit);
      assert.deepEqual(game.players.map(p => p.outcome), ["no_contest", "no_contest"]);
      assert.deepEqual(game.players[quit].metrics, { rage_quits: 1, opponent_quits: 0 });
      assert.deepEqual(game.players[1 - quit].metrics, { rage_quits: 0, opponent_quits: 1 });
      assert.deepEqual(game.events, []);
      assert.deepEqual(game.pairs, []);
    }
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
  assert.equal(f.result().pairs[0].metrics.damage_dealt, 0);
  assert.equal(f.result().pairs[0].metrics.kos, 0);
  assert.equal(f.result().pairs[0].metrics.openings, 0);
  assert.equal(f.result().players[0].metrics.inputs, undefined);
});

test("one start lookup per player is shared with the overlay, with no previous-season substitutes", async () => {
  const requests = [];
  const api = { log() {}, host: { overlay: { replace() {} }, postJson: async (_, { variables }) => {
    requests.push(variables.cc);
    return { data: { getUser: {
      rankedNetplayProfile: { ratingUpdateCount: variables.cc.startsWith("A") ? 5 : 4, ratingOrdinal: 1502.346 },
      rankedNetplayProfileHistory: [{ ratingUpdateCount: 15, ratingOrdinal: 2000 }]
    } } };
  } } };
  const profiles = createProfileLookup(api);
  const overlay = createRankOverlay(api, true, profiles);
  const f = fixture("a", profiles);
  f.collector.start(f.settings);
  await overlay.game(f.settings.players, f.settings.matchInfo);
  assert.deepEqual(requests, ["A#123", "B#123"]);
  f.frame(100, 3, 0);
  f.collector.end({ gameEndMethod: 1 }, 100);
  assert.equal(f.result().players[0].metrics.rating_ordinal, 1502.35);
  assert.equal(f.result().players[1].metrics.rating_ordinal, undefined);
  assert.doesNotMatch(JSON.stringify(f.result()), /A#123|2000|ratingUpdateCount/);
  await overlay.setEnabled(false);
  f.settings.matchInfo.gameNumber++;
  f.collector.start(f.settings);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 4);
  f.frame(100, 3, 0);
  f.collector.end({ gameEndMethod: 1 }, 100);
  assert.equal(f.result().players[0].metrics.rating_ordinal, 1502.35);
});

test("disabled and ineligible games skip lookups, failures and stale replies never contaminate the next game", async () => {
  const requests = [];
  const profiles = createProfileLookup({ log() {}, host: { postJson: () =>
    new Promise((resolve, reject) => requests.push({ resolve, reject })) } });
  const f = fixture("a", profiles);
  assert.equal(createStatsCollector({ stats: { begin: () => null } }, "a", "", profiles).start(f.settings), false);
  assert.equal(fixture("c", profiles).collector.start(f.settings), false);
  assert.equal(requests.length, 0);
  f.collector.start(f.settings);
  f.collector.abort();
  f.settings.matchInfo.gameNumber++;
  f.collector.start(f.settings);
  const reply = { data: { getUser: { rankedNetplayProfile: { ratingUpdateCount: 8, ratingOrdinal: 1900 } } } };
  requests[0].resolve(reply);
  requests[1].resolve(reply);
  requests[2].reject(Error("offline"));
  await new Promise(resolve => setImmediate(resolve));
  f.frame(100, 3, 0);
  f.collector.end({ gameEndMethod: 1 }, 100);
  assert.ok(f.result());
  requests[3].resolve(reply);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.result().players.every(p => p.metrics.rating_ordinal === undefined));
});

function sampleGame(missingInput) {
  const f = fixture();
  f.collector.start(f.settings);
  const animations = [20, 18, 20, 24, 236, 43, 14, 14, 14, 14, 14, 14, 14, 236, 43, 252, 233, 235, 65, 14, 66];
  for (let n = -123; n <= 3561; n++) {
    const players = [0, 1].map(playerIndex => ({
      pre: missingInput && n === 10 ? undefined : { frame: n, physicalButtons: n >= 0 ? 3 : 0,
        joystickX: n === 1 ? 1 : 0, joystickY: 0, cStickX: 0, cStickY: n === 3 ? 1 : 0,
        physicalLTrigger: n === 5 ? 1 : 0, physicalRTrigger: 0 },
      post: { frame: n, playerIndex, stocksRemaining: 4, percent: playerIndex, lastHitBy: 255,
        actionStateId: playerIndex ? 14 : animations[n] ?? 14, actionStateCounter: 0,
        lCancelStatus: n === 18 ? 1 : n === 20 ? 2 : 0 }
    }));
    f.collector.frame({ frame: n, players });
  }
  f.collector.end({ gameEndMethod: 1 }, 3561);
  return f.result();
}

test("one playable minute counts button edges, analog regions, L-cancels and movement, without raw samples", () => {
  const game = sampleGame(false);
  const m = game.players[0].metrics;
  assert.deepEqual([m.inputs, m.digital_inputs, m.joystick_inputs, m.c_stick_inputs, m.trigger_inputs, m.input_frames],
    [5, 2, 1, 1, 1, 3600]);
  assert.deepEqual([m.wavedashes, m.wavelands, m.dash_dances, m.ledge_grabs, m.spot_dodges, m.rolls], [1, 1, 1, 1, 1, 1]);
  assert.deepEqual([m.l_cancels, m.l_cancel_attempts], [1, 2]);
  assert.equal(game.players[1].metrics.l_cancel_attempts, 0);
  assert.doesNotMatch(JSON.stringify(game), /physicalButtons|joystickX|cStickY|physicalLTrigger/);
  const gap = sampleGame(true);
  assert.equal(gap.partial, false);
  assert.equal(gap.players[0].metrics.inputs, undefined);
  assert.equal(gap.players[0].metrics.wavedashes, 1);
});

test("a long match keeps full totals and every stock within the delivery budget", () => {
  const f = fixture();
  f.collector.start(f.settings);
  for (let n = -123; n <= 25000; n++)
    f.frame(n, 4, Math.max(0, Math.ceil(n / 100)), 0, n > 0 && n % 100 === 1);
  f.frame(25001, 4, 260, 0, true);
  f.frame(25002, 3, 0);
  f.collector.end({ gameEndMethod: 1 }, 25002);
  const game = f.result();
  assert.equal(game.pairs[0].metrics.openings, 251);
  assert.equal(game.pairs[0].metrics.damage_dealt, 260);
  assert.equal(game.metrics.omitted_openings, 51);
  assert.equal(game.events.length, 201);
  assert.equal(game.events.at(-1).kind, "ko");
  assert.ok(game.events.every((e, i) => e.seq === i && (!i || game.events[i - 1].atMs <= e.atMs)));
  assert.ok(Buffer.byteLength(JSON.stringify(game)) < 60000);
});
