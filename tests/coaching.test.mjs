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
    assert.equal(tip, undefined);
    observe(topic, rule.value, defaults.opponentHistory + size + 1);
    assert.equal(tip, undefined);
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
  assert.deepEqual(events, [["landing", true], ["grab", true], ["grab", false],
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
  assert.deepEqual(sequence([[65, 14], [70, 14], [75, 44, 8]]), [["landingHit", true]]);
  assert.deepEqual(sequence([[65, 14], [70, 14], [14, 14], [75, 44, 8]]), [["landingHit", false]]);
  assert.deepEqual(sequence([[181, 44, 0, 5], [179, 14], [24, 14], [25, 14], [75, 65, 7]]), [["jumpHit", true]]);
  assert.deepEqual(sequence([[24, 14], [25, 14], [75, 65, 7]]), []);
  assert.deepEqual(sequence([[65, 181, 0, 5], [70, 179], [70, 212], [223, 213]]),
    [["landingHit", true], ["shieldGrab", true]]);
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

test("outward rolls distinguish offstage movement from damage and an opponent offstage", () => {
  for (const cause of ["retreat", "damage", "edgeguard"]) {
    const { frame, events } = simulate(observe => trackPosition(80, observe));
    frame({ actionStateId: 233 });
    frame({ positionX: 72 });
    frame({ actionStateId: 14 });
    for (let n = 1; n <= 30; n++) frame({ positionX: 90, isAirborne: true, lastHitBy: 1,
      percent: cause === "damage" ? 10 : 0 }, { positionX: cause === "edgeguard" ? 97 : 10 });
    assert.equal(events.find(e => e[0] === "rollOutside")[1], cause === "retreat");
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
