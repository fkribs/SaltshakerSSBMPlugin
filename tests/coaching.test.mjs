import test from "node:test";
import assert from "node:assert/strict";
import { cards, createDetectors, detectors } from "../src/coaching/detectors.mjs";
import { createScheduler, defaults } from "../src/coaching/scheduler.mjs";
import { createCoach, eligible } from "../src/coaching/engine.mjs";
import { trackPlayer } from "../src/coaching/context.mjs";
import images from "../src/coaching/cards.json" with { type: "json" };
import { createPresentation } from "../src/coaching/overlay.mjs";
import plugin from "../src/index.js";

const identity = { uid: "mine", connectCode: "A#1" };
const settings = {
  gameMode: 8, isTeams: false, stageId: 31, matchInfo: { matchId: "mode.unranked-test" },
  players: ["mine", "theirs"].map((userId, playerIndex) => ({ userId, playerIndex, type: 0, characterId: 2 }))
};
function snapshot(frame, mine = 14, theirs = 14) {
  return { frame, players: [mine, theirs].map((actionStateId, playerIndex) => ({
    post: { actionStateId, frame, playerIndex, stocksRemaining: 3, positionX: playerIndex ? 30 : -30,
      positionY: 0, percent: 0 }
  })) };
}

test("only known casual singles with one identified local player", () => {
  for (const mode of ["unranked", "direct", "ranked", "teams", "unknown"]) {
    const game = { ...settings, matchInfo: { matchId: "mode." + mode + "-test" } };
    assert.equal(!!eligible(game, identity), ["unranked", "direct"].includes(mode));
  }
  assert.equal(eligible(settings, { uid: "spectator" }), undefined);
  assert.equal(eligible({ ...settings, isTeams: true }, identity), undefined);
  assert.equal(eligible({ ...settings, players: settings.players.map(p => ({ ...p, userId: "mine" })) }, identity), undefined);
});

test("each detector requires a full window, retracts on adaptation and ages out", () => {
  for (const detector of detectors) for (const rule of detector.rules) {
    let tip;
    const observe = createDetectors({ update(topic, value) { tip = value; } }, defaults);
    const { topic, size } = detector;
    if (topic === "yourRoll") {
      observe("rollHit", true, 0);
      observe("rollHit", true, 1);
    }
    const below = createDetectors({ update(topic, value) { tip = value; } }, defaults);
    for (let i = 0; i < size; i++) below(topic, i <= size - rule.minimum ? null : rule.value, i);
    assert.equal(tip, undefined);
    for (let i = 0; i < size; i++) {
      observe(topic, i < size - rule.minimum ? null : rule.value, i);
      if (i < size - 1) assert.equal(tip, undefined);
    }
    assert.equal(tip.message, rule.message);
    assert.equal(tip.confidence, rule.minimum / size);
    observe(topic, null, size);
    if (detector.persistent) observe(topic, null, size + 1);
    assert.equal(tip, undefined);
    observe(topic, rule.value, (detector.lifetime ?? defaults.opponentHistory) + size + 1);
    if (size > 1) assert.equal(tip, undefined);
    else assert.equal(tip.message, rule.message);
  }
});

test("prioritizes warnings, holds for a break, enforces interval, novelty, topic cooldown and expiry", () => {
  const s = createScheduler(defaults);
  function offer(topic, priority, frame, message = topic) {
    s.update(topic, { topic, message, priority, confidence: 1, createdAtFrame: frame, expiresAtFrame: frame + defaults.ttl });
  }
  offer("grab", 4, 0);
  offer("rollHit", 10, 0);
  assert.equal(s.select(100, false, true), undefined);
  assert.equal(s.select(101, true, false).topic, "rollHit");
  offer("grab", 4, 102);
  assert.equal(s.select(1000, true, true), undefined);
  assert.equal(s.select(1001, false, true).topic, "grab");
  offer("grab", 8, 3500, "changed");
  assert.equal(s.select(3700, true, true), undefined);
  assert.equal(s.select(3701, true, true).message, "changed");
  offer("rollHit", 10, 5000);
  assert.equal(s.select(5001, true, true), undefined);
  offer("floor", 8, 6000);
  assert.equal(s.select(6000 + defaults.ttl, true, true), undefined);
});

test("context uses matching landings, measured travel, capture transitions and immediate damage", () => {
  const events = [];
  const step = trackPlayer(true, (key, value) => events.push([key, value]));
  let prev = { actionStateId: 14, positionX: 30, percent: 0 };
  function act(actionStateId, changes) {
    const p = { ...prev, actionStateId, ...changes };
    step(p, prev, { playerIndex: 1 }, 0);
    prev = p;
  }
  act(65); act(70, { lCancelStatus: 1 }); act(70); act(71, { lCancelStatus: 2 });
  act(212); act(213); act(214); act(14);
  act(233); act(233, { positionX: 10 }); act(75, { lastHitBy: 1, percent: 8 });
  act(235); act(14);
  act(199); act(183);
  act(252); act(253); act(29);
  assert.deepEqual(events, [["landing", true], ["cancel65", true], ["grab", true], ["grab", false],
    ["spotHit", false],
    ["yourTech", "in place"], ["floor", true], ["floor", false]]);
});

test("duplicates and older frames are ignored, busy states defer, gaps and rematches reset", () => {
  const tips = [];
  let clears = 0;
  const coach = createCoach(identity, tip => tips.push(tip), () => clears++);
  coach.start(settings);
  for (let i = 0; i < 10; i++) {
    coach.frame(snapshot(i, 75, i % 2 ? 256 : 253));
    coach.frame(snapshot(i, 12));
    coach.frame(snapshot(i - 1, 12));
  }
  for (let i = 10; i < 400; i++) coach.frame(snapshot(i, 253));
  assert.equal(tips.length, 0);
  coach.frame(snapshot(400, 12));
  assert.equal(tips[0].topic, "theirLedge");
  assert.equal(coach.frame(snapshot(402)), false);
  assert.equal(clears, 1);
  coach.start(settings);
  coach.frame(snapshot(0, 12));
  coach.end();
  assert.equal(tips.length, 1);
  assert.equal(coach.frame(snapshot(1)), false);
});

test("every possible message has both PNG states within host limits", () => {
  assert.deepEqual(Object.keys(images).sort(), cards().map(c => c.id).sort());
  for (const pair of Object.values(images)) {
    assert.equal(pair.length, 2);
    for (const image of pair) {
      assert.ok(image.length < 350000);
      const png = Buffer.from(image, "base64");
      assert.equal(png.toString("ascii", 1, 4), "PNG");
      assert.equal(png.readUInt32BE(16), 480);
      assert.equal(png.readUInt32BE(20), 128);
    }
  }
});

test("plugin shares the subscription, honors stored preference and clears on disable and disposal", async () => {
  let handlers, change, detached = false;
  const paints = [];
  const instance = Object.create(plugin);
  await instance.onInit({
    log() {}, on: () => () => {}, stats: {},
    settings: { get: (key, fallback) => key === "coachingOverlay" ? true : fallback,
      onChange(fn) { change = fn; return () => { change = null; }; } },
    host: { file: { readJson: async () => identity },
      overlay: { replace: (key, elements) => paints.push([key, elements.length]) },
      dolphin: { subscribe() {}, watchFrames(fn) { handlers = fn; return () => { detached = true; }; } } }
  });
  function play() {
    assert.equal(handlers.start(settings), true);
    for (let i = 0; i < 10; i++) handlers.frame(snapshot(i, 12, i % 2 ? 256 : 253));
  }
  play();
  change({ key: "coachingOverlay", value: false });
  assert.equal(handlers.start(settings), false);
  change({ key: "coachingOverlay", value: true });
  play();
  await instance.onDispose();
  assert.equal(detached, true);
  assert.equal(change, null);
  assert.deepEqual(paints, [["coach", 1], ["coach", 0], ["coach", 1], ["coach", 0]]);
});

test("presentation fades, expires without frames and cancels timers on reset", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const paints = [];
  const view = createPresentation({ host: { overlay: {
    replace(id, elements) { paints.push(elements[0]?.image); }
  } } });
  const tip = cards()[0], [dim, full] = images[tip.id];
  view.display(tip, 0, defaults.duration);
  t.mock.timers.tick(120);
  t.mock.timers.tick(4730);
  t.mock.timers.tick(150);
  assert.deepEqual(paints, [dim, full, dim, undefined]);
  view.display(tip, 0, defaults.duration);
  view.clear();
  t.mock.timers.tick(6000);
  assert.deepEqual(paints.slice(4), [dim, undefined]);
});

import { trackPressure, ledgeSequence } from "../src/coaching/sequences.mjs";
import { playbackClock } from "../scripts/playback-clock.mjs";

test("a regrab is not an exit and a delayed attack is not a ledge aerial", () => {
  const events = [];
  const step = ledgeSequence("theirLedge", (_, v) => events.push(v));
  let prior = { actionStateId: 253, stocksRemaining: 3 };
  function act(actionStateId, frame, isAirborne = true) {
    const p = { actionStateId, stocksRemaining: 3, isAirborne };
    step(p, prior, frame);
    prior = p;
  }
  act(29, 1); act(27, 4); act(66, 12); act(252, 40);
  assert.equal(events.length, 0);
  act(29, 41); act(27, 43); act(67, 59); act(72, 72, false);
  act(253, 120); act(29, 121); act(67, 184); act(72, 195, false);
  assert.deepEqual(events, ["aerial", null]);
});

test("punishment requires contact on landing, jump interruption or a direct grab from shield", () => {
  function sequence(rows) {
    const events = [];
    const step = trackPressure((key, v) => events.push([key, v]));
    let u = { ...snapshot(0).players[0].post, hitlagRemaining: 0 };
    let v = { ...snapshot(0).players[1].post, hitlagRemaining: 0 };
    for (const [i, [mine, theirs, damage, lag = 0]] of rows.entries()) {
      const p = { ...u, actionStateId: mine, percent: damage ?? u.percent, lastHitBy: 1,
        isAirborne: mine === 65, hitlagRemaining: lag };
      const t = { ...v, actionStateId: theirs, positionX: -15, hitlagRemaining: lag };
      step(p, u, t, v, i);
      u = p;
      v = t;
    }
    return events;
  }
  assert.deepEqual(sequence([[65, 14], [70, 14], [75, 44, 8]]), [["landingHit", true], ["landingPunish", null]]);
  assert.deepEqual(sequence([[65, 14], [70, 14], [14, 14], [75, 44, 8]]), [["landingHit", false]]);
  assert.deepEqual(sequence([[181, 44, 0, 5], [179, 14], [24, 14], [25, 14], [75, 65, 7]]), [["jumpHit", true], ["jumpPunish", null]]);
  assert.deepEqual(sequence([[24, 14], [25, 14], [75, 65, 7]]), []);
  assert.deepEqual(sequence([[65, 181, 0, 5], [70, 179], [70, 212], [223, 213]]),
    [["landingHit", true], ["landingPunish", null], ["shieldGrab", true]]);
  assert.deepEqual(sequence([[65, 181, 0, 5], [65, 14], [65, 212], [223, 213]]), [["shieldGrab", false]]);
});

test("L-cancel rebound can follow a warning but unpunished rolls remain silent", () => {
  const log = [];
  const s = createScheduler(defaults, item => log.push(item));
  const observe = createDetectors(s, defaults);
  for (let i = 0; i < 6; i++) observe("landing", false, i);
  assert.equal(s.select(6, true, false).category, "adaptation");
  for (let i = 0; i < 5; i++) observe("landing", true, 907 + i);
  assert.equal(s.select(912, true, false).id, "landing:recovered");
  for (let i = 0; i < 4; i++) observe("yourRoll", "outward", 2000 + i);
  assert.equal(s.select(2010, true, false), undefined);
  assert.equal(log.at(-1).reason, "fewer than two hits or grabs after rolls");
});

test("only the next completed same-match pairing with unchanged characters can reuse evidence", () => {
  function play(change, method = 2) {
    const tips = [];
    const coach = createCoach(identity, tip => tips.push(tip), () => {});
    for (const gameNumber of [1, 2]) {
      const game = structuredClone(settings);
      Object.assign(game.matchInfo, { gameNumber, tiebreakerNumber: 0 });
      if (gameNumber === 2) change(game);
      coach.start(game);
      for (let n = -39; n <= 0; n++) coach.frame(snapshot(n, 12, n === -30 || n === -20 ? 199 : 14));
      coach.end({ gameEndMethod: method }, 0);
    }
    return tips;
  }
  assert.equal(play(() => {})[0].carried, true);
  assert.equal(play(() => {}, 7).length, 0);
  assert.equal(play(g => g.players[1].userId = "new").length, 0);
  assert.equal(play(g => g.players[0].characterId++).length, 0);
  assert.equal(play(g => g.matchInfo.gameNumber++).length, 0);
});

test("playback follows actual frames including pauses, fast forward and reverse seeks", () => {
  const paints = [];
  const tick = playbackClock([{ frame: 100, duration: 300, id: "x" }], (tip, dim) =>
    paints.push(tip ? dim ? "dim" : "full" : "clear"));
  for (const n of [-39, 100, 108, 108, 390, 400, 900, 120, 0]) tick("[CURRENT_FRAME] " + n);
  assert.deepEqual(paints, ["dim", "full", "clear", "full", "clear"]);
});

import { trackPosition, trackAttacks, inside } from "../src/coaching/position.mjs";

function simulate(tracker) {
  const events = [];
  const step = tracker((...event) => events.push(event));
  const fighter = playerIndex => ({ playerIndex, actionStateId: 14, percent: 0, stocksRemaining: 4,
    positionX: playerIndex ? 0 : 40, positionY: 0, stateFlags4: 0, hurtboxCollisionState: 0 });
  let u = fighter(0), v = fighter(1), now = 0;
  function frame(mine = {}, theirs = {}) {
    const p = { ...u, ...mine }, t = { ...v, ...theirs };
    const sample = step(p, u, t, v, now++);
    u = p;
    v = t;
    return sample;
  }
  return { frame, events };
}

test("roll outcomes count delayed grabs, stop at first contact, and split consecutive rolls", () => {
  function roll(delay, hitFirst = false) {
    const { frame, events } = simulate(observe => trackPosition(80, observe));
    frame({ actionStateId: 233 });
    frame({ positionX: 70 });
    for (let i = 0; i < delay; i++) frame({ actionStateId: 14 },
      hitFirst ? { percent: 8, lastHitBy: 0 } : {});
    frame({ actionStateId: 223 }, { actionStateId: 213 });
    return events;
  }
  assert.equal(roll(12)[0][1], true);
  assert.equal(roll(13)[0][1], false);
  assert.equal(roll(3, true)[0][1], false);
  const { frame, events } = simulate(observe => trackPosition(80, observe));
  frame({ actionStateId: 234 });
  frame({ positionX: 74 });
  frame({ actionStateId: 233 });
  frame({ positionX: 41 });
  frame({ actionStateId: 75, percent: 10, lastHitBy: 1 });
  assert.deepEqual(events.filter(e => e[0] === "rollHit").map(e => e[1]), [false, true]);
  assert.deepEqual(events.filter(e => e[0] === "yourRoll").map(e => e[1]), ["outward", "toward center"]);
});

test("later offstage movement never counts as losing center when Fox already had it", () => {
  for (const cause of ["retreat", "damage", "edgeguard"]) {
    const { frame, events } = simulate(observe => trackPosition(80, observe));
    frame({ actionStateId: 233 });
    frame({ positionX: 72 });
    frame({ actionStateId: 14 });
    for (let n = 1; n <= 30; n++) frame({ positionX: 90, isAirborne: true, lastHitBy: 1,
      percent: cause === "damage" ? 10 : 0 }, { positionX: cause === "edgeguard" ? 97 : 10 });
    assert.equal(events.find(e => e[0] === "rollLoss")[1], false);
  }
});

test("center uses stage-relative spacing, ignores hitstun and requires 60 eligible frames", () => {
  const { frame, events } = simulate(observe => trackPosition(80, observe));
  assert.equal(inside({ positionX: 3 }, { positionX: -10 }, 80), 0);
  assert.equal(inside({ positionX: 3 }, { positionX: -10 }, 56), 1);
  for (let i = 0; i < 100; i++) assert.equal(frame({ stateFlags4: 2 }), undefined);
  for (let i = 0; i < 59; i++) assert.equal(frame({ stateFlags4: 0 }), -1);
  assert.equal(events.length, 0);
  frame();
  assert.deepEqual(events, [["center", -1, 159]]);
  assert.equal(frame({ positionX: 85 }), undefined);
});

test("aerial and dash outcomes ignore trades and unrelated damage and count hits only once", () => {
  const { frame, events } = simulate(trackAttacks);
  frame({ actionStateId: 66 });
  frame({ lastAttackLanded: 14 }, { percent: 10, lastHitBy: 0 });
  frame({}, { percent: 15 });
  frame({ actionStateId: 50 });
  frame({ actionStateId: 75, percent: 8, lastHitBy: 1, lastAttackLanded: 6 }, { percent: 19 });
  frame({ actionStateId: 65 });
  frame({ actionStateId: 70 }, { percent: 23 });
  frame({ actionStateId: 66 });
  frame({ actionStateId: 75, percent: 18 });
  assert.deepEqual(events.map(e => e.slice(0, 2)), [["air66", "hit"], ["dashAttack", null],
    ["air65", null], ["air66", "caught"]]);
});

import { trackOpponent } from "../src/coaching/attacks.mjs";

test("same attack counts once, including trades, and stale move IDs cannot earn hits", () => {
  const { frame, events } = simulate(trackOpponent);
  const bair = { actionStateId: 67, lastAttackLanded: 15 };
  frame({ hitlagRemaining: 0 }, bair);
  frame({ percent: 8, lastHitBy: 1, hitlagRemaining: 4 });
  frame({ percent: 10, hitlagRemaining: 6 });
  frame({ hitlagRemaining: 0 }, { actionStateId: 14 });
  frame({}, { actionStateId: 56 });
  frame({ percent: 15, hitlagRemaining: 3 }, { actionStateId: 14 });
  frame({ hitlagRemaining: 0 }, bair);
  frame({ percent: 20, hitlagRemaining: 4 }, { actionStateId: 75, lastHitBy: 0, percent: 8 });
  assert.deepEqual(events.map(e => e.slice(0, 2)), [["threat15", true], ["threat8", false], ["threat15", true]]);
});

test("miss streaks exclude distant spacing, shield contact, trades and incomplete data", () => {
  function attempt(distance, changes, target, length = 10) {
    const { frame, events } = simulate(obs => trackAttacks(obs, 80));
    frame({ actionStateId: 66, hitlagRemaining: 0, positionX: distance }, { shieldSize: 60 });
    for (let i = 1; i < length; i++) frame(i === 5 ? changes : {}, i === 5 ? target : {});
    frame({ actionStateId: 71 });
    return events.find(e => e[0] === "miss14")?.[1];
  }
  assert.equal(attempt(20), true);
  assert.equal(attempt(55), undefined);
  assert.equal(attempt(20, {}, { shieldSize: 55, actionStateId: 181 }), false);
  assert.equal(attempt(20, { hitlagRemaining: 7 }), false);
  assert.equal(attempt(20, { hitlagRemaining: undefined }), false);
  assert.equal(attempt(20, { percent: 5, lastHitBy: 1, lastAttackLanded: 14 },
    { percent: 5, lastHitBy: 0 }), false);
  assert.notEqual(attempt(20, {}, {}, 4), true);
});

test("a contrary sample preserves a strong pattern only once and cannot renew its lifetime", () => {
  const s = createScheduler(defaults);
  const observe = createDetectors(s, defaults);
  for (let i = 0; i < 12; i++) observe("center", -1, i);
  observe("center", 0, 50);
  const tip = s.select(51, true, false);
  assert.equal(tip.detail, "11 of 12 neutral samples");
  assert.equal(tip.expiresAtFrame, 11 + defaults.ttl);
  for (let i = 0; i < 12; i++) observe("center", 1, 3000 + i);
  observe("center", -1, 3020);
  observe("center", -1, 3021);
  assert.equal(s.select(3022, true, false), undefined);
  for (let i = 0; i < 5; i++) observe("threat15", true, 3100 + i);
  observe("threat15", false, 3105);
  assert.equal(s.select(3106, true, false).detail, "4 of 5 connected");
});

test("specific roll punishments outrank general warnings and stay silent through a busy finish", () => {
  function scenario() {
    const log = [];
    const s = createScheduler(defaults, item => log.push(item));
    const observe = createDetectors(s, defaults);
    const step = trackPosition(80, observe);
    let previous = snapshot(0);
    for (let n = 1; n <= 9; n++) {
      const next = snapshot(n, [14, 233, 75][n % 3], 67);
      Object.assign(next.players[0].post, { lastHitBy: 1, percent: 10 * Math.floor((n + 1) / 3) });
      next.players[1].post.lastAttackLanded = 15;
      step(next.players[0].post, previous.players[0].post, next.players[1].post, previous.players[1].post, n);
      previous = next;
    }
    for (let n = 0; n < 5; n++) observe("threat15", true, n + 10);
    return { s, log };
  }
  const { s, log } = scenario();
  assert.equal(s.select(20, true, false).id, "rollPunish:15:3");
  assert.ok(log.some(item => item.reason === "lower priority"));
  const busy = scenario();
  assert.equal(busy.s.select(400, false, false), undefined);
  busy.s.finish(420, "last stock lost");
  assert.ok(busy.log.some(item => item.id === "rollPunish:15:3" && item.reason === "last stock lost"));
});

test("session cooldown follows played frames across games without suppressing situational tips", () => {
  const session = { elapsed: 0, lastCancel: -Infinity };
  const log = [];
  function game() {
    const scheduler = createScheduler(defaults, item => log.push(item), session);
    const observe = createDetectors(scheduler, defaults);
    for (let n = 0; n < 6; n++) observe("landing", false, n);
    return { scheduler, observe };
  }
  assert.equal(game().scheduler.select(10, true, false).topic, "landing");
  session.elapsed = defaults.cancelCooldown - 1;
  const { scheduler, observe } = game();
  assert.equal(log.at(-1).reason, "session L-cancel cooldown");
  for (let n = 0; n < 5; n++) observe("threat8", true, n + 10);
  assert.equal(scheduler.select(20, true, false).message, "Watch their up tilt");
  session.elapsed++;
  assert.equal(game().scheduler.select(10, true, false).topic, "landing");
});

test("landing and jump punishments require matching move evidence", () => {
  const landing = simulate(trackPressure);
  landing.frame({ actionStateId: 65, isAirborne: true }, { actionStateId: 56 });
  landing.frame({ actionStateId: 70, isAirborne: false });
  landing.frame({ actionStateId: 75, percent: 9, lastHitBy: 1 }, { lastAttackLanded: 8 });
  assert.deepEqual(landing.events.at(-1).slice(0, 2), ["landingPunish", 8]);
  const jump = simulate(trackPressure);
  jump.frame({ actionStateId: 179, hitlagRemaining: 0 }, { positionX: 25 });
  jump.frame({ actionStateId: 181, hitlagRemaining: 5 }, { actionStateId: 67 });
  jump.frame({ actionStateId: 24 });
  jump.frame({ actionStateId: 75, percent: 8, lastHitBy: 1 }, { lastAttackLanded: 15 });
  assert.deepEqual(jump.events.at(-1).slice(0, 2), ["jumpPunish", 15]);
});

test("roll positioning needs a change of inside player and disallows credit on punish", () => {
  for (const [from, to, hit, topic, expected] of [
    [55, 14, false, "rollGain", true], [55, 14, true, "rollGain", false],
    [12, 55, false, "rollLoss", true], [35, 55, false, "rollLoss", false]
  ]) {
    const { frame, events } = simulate(o => trackPosition(80, o));
    frame({ positionX: from, actionStateId: 234 }, { positionX: 30 });
    frame({ positionX: to });
    frame({ actionStateId: 14 });
    for (let n = 0; n < 12; n++)
      frame({ percent: hit ? 7 : 0, lastHitBy: 1, positionX: 99, isAirborne: true });
    assert.deepEqual(events.filter(e => e[0] === topic).map(e => e[1]), [expected]);
  }
});

test("aerial execution keeps praise separate from a warning and shares cooldown across moves", () => {
  const session = { elapsed: 0, lastCancel: -Infinity };
  const s = createScheduler(defaults, undefined, session);
  const emit = createDetectors(s, defaults);
  for (let n = 0; n < 5; n++) emit("cancel65", false, n);
  assert.equal(s.select(10, true, true).message, "L-cancel your nair");
  for (let n = 0; n < 5; n++) {
    emit("cancel66", true, n + 1000);
    emit("cancel68", false, n + 1000);
  }
  assert.equal(s.select(1010, true, true).message, "Strong fair L-cancels");
  assert.equal(s.select(2000, true, true), undefined);
});

test("one normal attack per roll follow-up and per streak even when a move hits twice", () => {
  const { frame, events } = simulate(trackAttacks);
  let percent = 0;
  for (let n = 0; n < 3; n++) {
    frame({ positionX: 50, actionStateId: 233 });
    frame({ positionX: 20 });
    frame({ actionStateId: 57 });
    for (let i = 0; i < 2; i++) frame({ lastAttackLanded: 9 }, { percent: ++percent, lastHitBy: 0 });
    frame({ actionStateId: 14 });
  }
  assert.deepEqual(events.filter(e => e[0] === "follow9").map(e => e[1]), [true, true, true]);
  assert.deepEqual(events.filter(e => e[0] === "streak").map(e => e[1]), [3]);
  frame({ percent: 5, lastHitBy: 1 });
  frame({ actionStateId: 57 });
  frame({ lastAttackLanded: 9 }, { percent: ++percent });
  assert.equal(events.filter(e => e[0] === "streak").length, 1);
});

test("praise excludes repeated interruptions and requires an actual missed-tech follow-up", () => {
  const s = createScheduler(defaults);
  const emit = createDetectors(s, defaults);
  ["hit", "caught", "hit", "caught", "hit"].forEach((v, i) => emit("air65", v, i));
  assert.equal(s.select(10, true, false), undefined);
  for (const state of [191, 199, 194]) {
    const { frame, events } = simulate(trackAttacks);
    frame({}, { actionStateId: 191, lastHitBy: 0 });
    frame({ actionStateId: 65 }, { actionStateId: state });
    frame({ lastAttackLanded: 13 }, { actionStateId: 87, percent: 10 });
    assert.equal(events.some(e => e[0] === "techChase"), state === 191);
  }
});

test("the last hit must be credited and close to a stock loss", () => {
  for (const delay of [10, 122]) {
    const { frame, events } = simulate(trackAttacks);
    frame({ actionStateId: 50 });
    frame({ lastAttackLanded: 6 }, { actionStateId: 87, percent: 10, lastHitBy: 0 });
    for (let n = 0; n < delay; n++) frame({ actionStateId: 14 });
    frame({}, { actionStateId: 0, stocksRemaining: 3 });
    assert.equal(events.find(e => e[0] === "finisher")[1], delay === 10 ? 6 : null);
  }
});

test("pending positives survive a warning and the recap only includes unseen examples", () => {
  const s = createScheduler(defaults);
  const emit = createDetectors(s, defaults);
  for (let i = 0; i < 5; i++) emit("threat15", true, i);
  for (let i = 0; i < 4; i++) emit("dashAttack", "hit", i + 5);
  emit("techChase", true, 11);
  assert.equal(s.select(15, true, false).topic, "techChase");
  assert.equal(s.select(100, true, false), undefined);
  assert.equal(s.select(915, true, false).topic, "threat15");
  s.finish(920, "last stock lost");
  assert.deepEqual(s.recap().map(r => r.message), ["Dash attack connects"]);
});

import { liveFeed } from "../src/coaching/live.mjs";
test("complete games deliver one timestamped recap, aborted games do not", async () => {
  const notices = [];
  const feed = liveFeed({ log() {}, host: { notifications: { show: (...args) => notices.push(args) } } },
    { start() { return false; }, abort() {} }, identity);
  feed.setEnabled(true);
  for (const method of [7, 2]) {
    const game = structuredClone(settings);
    Object.assign(game.matchInfo, { gameNumber: 1, tiebreakerNumber: 0 });
    feed.handlers.start(game);
    for (let n = -39; n <= 0; n++) feed.handlers.frame(snapshot(n, 75, n % 2 ? 256 : 253));
    feed.handlers.end({ gameEndMethod: method }, 0);
    await Promise.resolve();
    assert.equal(notices.length, method === 2 ? 1 : 0);
  }
  assert.match(notices[0][1], /0:01 They/);
  assert.ok(notices[0][1].length <= 300);
});


test("avoid tips after a special and during a fast close even with a wide starting gap", () => {
  const tips = [];
  const coach = createCoach(identity, (_, now) => tips.push(now), () => {});
  coach.start(settings);
  for (let i = 0; i < 12; i++) coach.frame(snapshot(i, 75, i % 2 ? 256 : 253));
  for (let i = 12; i <= 150; i++) coach.frame(snapshot(i, 14, 344));
  for (let i = 151; i < 168; i++) coach.frame(snapshot(i));
  const closing = snapshot(168);
  closing.players[1].post.positionX = 24;
  coach.frame(closing);
  assert.deepEqual(tips, []);
  coach.frame(snapshot(169));
  assert.deepEqual(tips, [169]);
});
