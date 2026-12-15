import test from "node:test";
import assert from "node:assert/strict";
import { createStatsCollector, playerReference } from "../src/stats.mjs";
import { rollbackMetrics } from "../src/rollbacks.mjs";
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

test("only an explicit player LRAS counts as an early restart with all stocks intact", () => {
  for (const quit of [0, 1, -1, 2, undefined]) {
    for (const supports of [true, false]) {
      const f = fixture("a", null, () => supports);
      f.collector.start(f.settings);
      for (let n = -123; n <= 20; n++) f.frame(n, 4, 50);
      f.collector.end({ gameEndMethod: 7, lrasInitiatorIndex: quit }, 20);
      if (!supports || ![0, 1].includes(quit)) {
        assert.equal(f.result(), null);
        continue;
      }
      const game = f.result();
      assert.equal(game.finish.quitSlot, quit);
      assert.deepEqual(game.players.map(p => p.outcome), ["no_contest", "no_contest"]);
      assert.deepEqual(game.players[0].metrics, { rage_quits: 1 - quit, opponent_quits: quit, signature_coverage: 0 });
      assert.deepEqual(game.players[1].metrics, { rage_quits: quit, opponent_quits: 1 - quit });
      assert.deepEqual(game.analysis.signature_v1, []);
      assert.deepEqual(game.analysis.l_cancels_v1, []);
      assert.deepEqual(game.events, []);
      assert.deepEqual(game.pairs, []);
    }
  }
});

test("Slippi queues and player costumes survive live games and early restarts without changing game keys", () => {
  for (const [id, mode] of [["mode.unranked-x", 2], ["mode.ranked-abc", 1], ["mode.direct-1", 3],
    ["some-ranked-game", 0], ["mode.ranked2-match", 0]]) {
    for (const restart of [false, true]) {
      const f = fixture("b");
      f.settings.matchInfo.matchId = id;
      f.settings.players[0].characterColor = 0;
      f.settings.players[1].characterColor = 2;
      f.collector.start(f.settings);
      for (let n = -123; n <= 50; n++) f.frame(n, 4, 10);
      f.collector.end({ gameEndMethod: restart ? 7 : 1, lrasInitiatorIndex: 0 }, 50);
      const r = f.result();
      assert.equal(r.gameKey, id + ":2:0");
      assert.equal(r.metrics.slippi_mode, mode);
      assert.equal(r.mode, "singles");
      assert.deepEqual(r.players.map(p => p.metrics.costume), [0, 2]);
      assert.equal(r.players[0].outcome, restart ? "no_contest" : "win");
    }
  }
  const f = fixture("a", null, k => k !== "slippi_mode");
  f.settings.players[0].characterColor = 1;
  f.collector.start(f.settings);
  for (let n = -123; n <= 50; n++) f.frame(n, 4, 10);
  f.collector.end({ gameEndMethod: 7, lrasInitiatorIndex: 1 }, 50);
  assert.equal(f.result().metrics, undefined);
  assert.equal(f.result().players[0].metrics.costume, undefined);
});

test("out-of-range costume indices do not invalidate an otherwise valid game", () => {
  const f = fixture();
  f.settings.players[0].characterColor = 4; // Fox has colors 0–3
  f.settings.players[1].characterColor = 3;
  f.collector.start(f.settings);
  f.frame(28761, 3, 60);
  f.collector.end({ gameEndMethod: 1 }, 28761);
  assert.deepEqual(f.result().players.map(p => p.metrics.costume), [undefined, 3]);
});

test("rollback counts include an unfinished final burst and distinguish a clean game from missing data", () => {
  assert.deepEqual(rollbackMetrics({ count: 12, lengths: [1, 4, 2] }, 120),
    { rollback_frames: 12, rollback_bursts: 4, rollback_longest: 5, rollback_severe: 2 });
  assert.deepEqual(rollbackMetrics({ count: 0, lengths: [] }, 120),
    { rollback_frames: 0, rollback_bursts: 0, rollback_longest: 0, rollback_severe: 0 });
  for (const sample of [undefined, {}, { count: -1, lengths: [] }, { count: 10, lengths: [11] },
    { count: 20, lengths: [1.5] }, { count: 1, lengths: [0] }, { count: 120 * 64 + 1, lengths: [] }])
    assert.equal(rollbackMetrics(sample, 120), undefined);
});

test("only the recording player reports rollbacks, including on forfeits but never restarts or partial games", () => {
  function play(local, { support = true, stocks = 3, gap = false } = {}) {
    const f = fixture(local, null, k => support || !k.startsWith("rollback_"));
    f.collector.start(f.settings);
    for (let n = gap ? 0 : -123; n <= 120; n++) f.frame(n, n >= 1 ? stocks : 4, 20);
    f.collector.end({ gameEndMethod: gap ? 1 : 7, lrasInitiatorIndex: 0,
      rollbacks: { count: 6, lengths: [2, 4] } }, 120);
    return f.result();
  }
  for (const local of ["a", "b"]) {
    const r = play(local);
    assert.equal(r.players[r.localSlot].metrics.rollback_frames, 6);
    assert.equal(r.players[r.localSlot].metrics.rollback_severe, 1);
    assert.equal(r.players[1 - r.localSlot].metrics.rollback_frames, undefined);
    assert.equal(JSON.stringify(r).includes("lengths"), false);
  }
  for (const options of [{ support: false }, { stocks: 4 }, { gap: true }])
    assert.equal(play("a", options).players[0].metrics.rollback_frames, undefined);
});

test("manual exits use the first stock or 30 seconds and preserve stats even if the leader forfeits", () => {
  function play(last, stocks, damage, other, quit, supported = true) {
    const f = fixture("a", null, k => supported || !["quits_ahead", "taunts"].includes(k));
    f.collector.start(f.settings);
    for (let n = -123; n <= last; n++)
      f.frame(n, n >= 1 ? stocks : 4, damage, other, false,
        { actionStateId: n === 2 || n === 3 ? 264 : n === 5 ? 265 : 14 });
    f.collector.end({ gameEndMethod: 7, lrasInitiatorIndex: quit }, last);
    return f.result();
  }
  assert.equal(play(1760, 4, 30, 10, 0).players[0].outcome, "no_contest");
  const tied = play(1761, 4, 30.5, 30.8, 1);
  assert.equal(tied.players[1].metrics.quits_ahead, 0);
  assert.equal(tied.players[1].outcome, "loss");
  assert.equal(play(1761, 4, 30, 29, 0).players[0].metrics.quits_ahead, 1);
  const ahead = play(15, 3, 0, 120, 0);
  assert.deepEqual(ahead.players.map(p => p.outcome), ["loss", "win"]);
  assert.equal(ahead.players[0].metrics.quits_ahead, 1);
  assert.equal(ahead.players[1].metrics.opponent_quits, 1);
  assert.equal(ahead.players[1].metrics.taunts, 2);
  assert.equal(ahead.players[0].metrics.taunts, 0);
  assert.equal(ahead.pairs.length, 2);
  assert.equal(ahead.events.filter(e => e.kind !== "taunt").length, 1);
  assert.equal(ahead.players[1].metrics.taunts_behind, 2);
  assert.equal(ahead.players[1].metrics.taunt_swing_stocks, 1);
  assert.equal(ahead.players[1].metrics.taunt_swing_ms, 683);
  assert.equal(play(15, 3, 0, 120, 1).players[1].metrics.quits_ahead, 0);
  assert.equal(play(15, 3, 0, 120, 1, false).players[1].outcome, "no_contest");
});

test("a repeated taunt without an idle frame counts on reset, never per held frame", () => {
  const f = fixture();
  f.collector.start(f.settings);
  for (let n = -123; n < 1; n++) f.frame(n, 4, 0);
  for (let n = 1; n <= 120; n++) {
    const post = { actionStateId: 264, actionStateCounter: (n - 1) % 60 };
    f.frame(n, 4, 15, 0, false, post);
    f.frame(n, 4, 15, 0, false, { ...post, actionStateCounter: 0 });
  }
  f.collector.end({ gameEndMethod: 1 }, 120);
  assert.equal(f.result().players[1].metrics.taunts, 2);
});

test("simultaneous taunts use both players' current frame and preserve opposite three-stock reversals", () => {
  const f = fixture();
  f.collector.start(f.settings);
  for (let n = -123; n <= 10; n++) {
    const stocks = [Math.min(4, 10 - n), Math.max(1, Math.min(4, 6 - n))];
    const damage = n === 0 ? [15.2, 15.9] : n === 2 ? [15.9, 14.1] : [125, 0];
    f.collector.frame({ frame: n, players: [0, 1].map(i => ({ post: {
      playerIndex: i, frame: n, percent: damage[i], stocksRemaining: stocks[i], lastHitBy: 6,
      actionStateId: [0, 2, 5].includes(n) ? 264 + i : 14
    } })) });
  }
  f.collector.end({ gameEndMethod: 2 }, 10);
  const r = f.result(), [a, b] = r.players;
  assert.equal(a.outcome, "loss");
  assert.equal(b.outcome, "win");
  for (const p of [a, b]) {
    assert.deepEqual([p.metrics.taunts_ahead, p.metrics.taunts_tied, p.metrics.taunts_behind], [1, 1, 1]);
    assert.equal(p.metrics.taunt_swing_stocks, 3);
    assert.equal(p.metrics.taunt_swing_ms, 733);
  }
  const taunts = r.events.filter(e => e.kind === "taunt");
  assert.equal(taunts.length, 6);
  assert.deepEqual(taunts[4].details, { actor_stocks: 4, actor_percent: 125, target_stocks: 1, target_percent: 0 });
  assert.deepEqual(taunts[5].details, { actor_stocks: 1, actor_percent: 0, target_stocks: 4, target_percent: 125 });
  assert.deepEqual(taunts.map(e => e.actor), [0, 1, 0, 1, 0, 1]);
  assert.ok(r.events.every((e, i) => e.seq === i && (!i || r.events[i - 1].atMs <= e.atMs)));
});

test("timing is optional on older hosts, and overflow keeps stock events, counts and the late reversal", () => {
  for (const supported of [true, false]) {
    const f = fixture("a", null, k => supported || k !== "omitted_taunts");
    f.collector.start(f.settings);
    for (let n = -123; n <= 1800; ++n)
      f.frame(n, n < 1799 ? 4 : 3, 0, 10, false, {actionStateId: n >= 0 && n % 2 === 0 ? 265 : 14});
    f.collector.end({ gameEndMethod: 7, lrasInitiatorIndex: 0 }, 1800);
    const r = f.result(), m = r.players[1].metrics;
    assert.equal(m.taunts, 901);
    assert.equal(r.events.filter(e => e.kind === "sd").length, 1);
    if (supported) {
      assert.equal(m.taunts_ahead, 900);
      assert.equal(m.taunts_behind, 1);
      assert.equal(r.events.length, 256);
      assert.equal(r.metrics.omitted_taunts, 646);
      assert.equal(r.events.at(-1).atMs, 30650);
      assert.equal(m.taunt_swing_ms, 30650);
      assert.ok(Buffer.byteLength(JSON.stringify(r)) < 60000);
    } else {
      assert.equal(r.events.length, 1);
      assert.equal(m.taunts_ahead, undefined);
    }
  }
});

test("move reporting is negotiated, local only and bounded even alongside a full taunt log", () => {
  for (const supported of [true, false]) {
    const f = fixture("b", undefined, key => supported || key !== "move_starts");
    const ids = [44, 45, 46, 47, 50, 51, 56, 57, 58, 63, 64, 65, 66, 67, 68, 69];
    f.collector.start(f.settings);
    for (let n = -123; n <= 1800; ++n) {
      const post = { frame: n, stocksRemaining: 4, percent: 10, lastHitBy: 6, lastAttackLanded: 0,
        internalCharacterId: 1, shieldSize: 60, hitlagRemaining: 0, actionStateCounter: n + 123 };
      f.collector.frame({ frame: n, players: [
        { post: { ...post, playerIndex: 0, actionStateId: n >= 0 && n % 2 === 0 ? 265 : 14 } },
        { post: { ...post, playerIndex: 1, percent: n < 0 ? 10 : 9 + Math.floor(n / 16) % 3,
          actionStateId: n < 0 || n >= 48 ? 14 : ids[n % 16] } }
      ] });
    }
    f.collector.end({ gameEndMethod: 7, lrasInitiatorIndex: 0 }, 1800);
    const r = f.result();
    assert.equal(r.partial, false);
    assert.equal(r.events.length, 256);
    assert.equal(r.players[0].metrics.move_starts, undefined);
    assert.equal(r.players[1].metrics.move_starts, supported ? 48 : undefined);
    assert.equal(r.analysis?.moves_v1.length, supported ? 48 : undefined);
    assert.ok(Buffer.byteLength(JSON.stringify(r)) < 62000);
  }
});

test("a gap retains a decisive timeout without inventing counters", () => {
  const f = fixture();
  f.collector.start(f.settings);
  f.frame(28761, 3, 60);
  f.collector.end({ gameEndMethod: 1 }, 28761);
  assert.equal(f.result().players[0].outcome, "win");
  assert.equal(f.result().partial, true);
  assert.equal(f.result().analysis, undefined);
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

test("ranked MMR and the last placed season are separate even with zero current ranked sets", async () => {
  const profiles = createProfileLookup({ log() {}, host: { postJson: async (_, { query }) => {
    assert.match(query, /rankedNetplayProfile\s*\{[^}]*\bmmr\b/);
    return { data: { getUser: { rankedNetplayProfile: { ratingUpdateCount: 0, ratingOrdinal: 1100, mmr: 1532.127 },
      rankedNetplayProfileHistory: [{ ratingUpdateCount: 3, ratingOrdinal: 1544, season: { startedAt: "2025-10-01" } },
        { ratingUpdateCount: 12, ratingOrdinal: 1600, season: { startedAt: "2025-04-01" } }] } } };
  } } });
  const f = fixture("a", profiles);
  f.collector.start(f.settings);
  await new Promise(resolve => setImmediate(resolve));
  f.frame(100, 3, 0);
  f.collector.end({ gameEndMethod: 1 }, 100);
  for (const p of f.result().players) {
    assert.equal(p.metrics.ranked_mmr, 1532.13);
    assert.equal(p.metrics.previous_rating, 1600);
    assert.equal(p.metrics.previous_season_start, Date.parse("2025-04-01") / 1000);
    assert.equal(p.metrics.rating_ordinal, undefined);
    assert.equal(p.metrics.taunts, undefined);
  }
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
  const animations = [20, 18, 20, 24, 236, 43, 14, 14, 14, 14, 14, 14, 14, 236, 43, 252, 233, 235, 65, 70, 66, 71];
  for (let n = -123; n <= 3561; n++) {
    const players = [0, 1].map(playerIndex => ({
      pre: missingInput && n === 10 ? undefined : { frame: n, physicalButtons: n >= 0 ? 3 : 0,
        joystickX: n === 1 ? 1 : 0, joystickY: 0, cStickX: 0, cStickY: n === 3 ? 1 : 0,
        physicalLTrigger: n === 5 ? 1 : 0, physicalRTrigger: 0 },
      post: { frame: n, playerIndex, stocksRemaining: 4, percent: playerIndex, lastHitBy: 255,
        actionStateId: playerIndex ? 14 : animations[n] ?? 14, actionStateCounter: 0,
        lCancelStatus: n === 19 ? 1 : n === 21 ? 2 : 0 }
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
  assert.equal(m.l_cancel_misses, 1);
  assert.deepEqual(game.analysis.l_cancels_v1, [[13,1,0], [14,1,1], [15,0,0], [16,0,0], [17,0,0]]);
  assert.equal(game.players[1].metrics.l_cancel_attempts, 0);
  assert.doesNotMatch(JSON.stringify(game), /physicalButtons|joystickX|cStickY|physicalLTrigger/);
  const gap = sampleGame(true);
  assert.equal(gap.partial, false);
  assert.equal(gap.players[0].metrics.inputs, undefined);
  assert.equal(gap.players[0].metrics.wavedashes, 1);
});

test("L-cancels measure only the reporter's landing transitions and preserve unknown coverage", () => {
  function play(steps, supported = true) {
    const f = fixture("b", null, key => supported || key !== "l_cancel_misses");
    f.collector.start(f.settings);
    for (let n = -123; n <= 3561; ++n) {
      const [id, status] = steps[n] ?? [14, 0];
      const post = { frame: n, stocksRemaining: 4, lastHitBy: 6, actionStateCounter: n + 123 };
      const frame = { frame: n, players: [
        { post: { ...post, playerIndex: 0, percent: 1, actionStateId: n === 0 ? 65 : n === 1 ? 70 : 14,
            lCancelStatus: n === 1 ? 2 : 0 } },
        { post: { ...post, playerIndex: 1, percent: 0, actionStateId: id, lCancelStatus: status } }
      ] };
      f.collector.frame(frame);
      if (status === 2) f.collector.frame(frame);
    }
    f.collector.end({ gameEndMethod: 1 }, 3561);
    return f.result();
  }
  const steps = [[65,0],[70,2],[70,2],[66,0],[71,1],[67,0],[72,2],[68,0],[73,2],[69,0],[74,1],
    [67,0],[72,1],[68,0],[88,2],[65,0],[42,0]];
  const game = play(steps);
  assert.deepEqual(game.analysis.l_cancels_v1, [[13,1,1],[14,1,0],[15,2,1],[16,1,1],[17,1,0]]);
  assert.equal(game.players[1].metrics.l_cancel_misses, 3);
  assert.equal(game.players[0].metrics.l_cancel_misses, undefined);
  const empty = play([[65,0],[42,0]]);
  assert.equal(empty.players[1].metrics.l_cancel_misses, 0);
  assert.equal(empty.analysis.l_cancels_v1.length, 5);
  for (const missing of [[[65,0],[70,null]], [[66,0],[72,2]]]) {
    const incomplete = play(missing);
    assert.deepEqual(incomplete.analysis.l_cancels_v1, []);
    assert.equal(incomplete.players[1].metrics.l_cancel_misses, undefined);
  }
  const old = play(steps, false);
  assert.equal(old.analysis.l_cancels_v1, undefined);
  assert.equal(old.players[1].metrics.l_cancel_misses, undefined);
  assert.equal(old.players[1].metrics.l_cancel_attempts, 6);
});

test("a long match keeps openings, taunt totals and every stock within the delivery budget", () => {
  const f = fixture();
  f.collector.start(f.settings);
  for (let n = -123; n <= 25000; n++)
    f.frame(n, 4, Math.max(0, Math.ceil(n / 100)), 0, n > 0 && n % 100 === 1,
      n % 100 === 50 ? { actionStateId: 264 } : {});
  f.frame(25001, 4, 260, 0, true);
  f.frame(25002, 3, 0);
  f.collector.end({ gameEndMethod: 1 }, 25002);
  const game = f.result();
  assert.equal(game.pairs[0].metrics.openings, 251);
  assert.equal(game.pairs[0].metrics.damage_dealt, 260);
  assert.equal(game.metrics.omitted_openings, 51);
  assert.equal(game.players[1].metrics.taunts_behind, 250);
  assert.equal(game.metrics.omitted_taunts, 195);
  assert.equal(game.events.length, 256);
  assert.equal(game.events.filter(e => e.kind === "taunt").length, 55);
  assert.equal(game.events.at(-1).kind, "ko");
  assert.ok(game.events.every((e, i) => e.seq === i && (!i || game.events[i - 1].atMs <= e.atMs)));
  assert.ok(Buffer.byteLength(JSON.stringify(game)) < 60000);
});
