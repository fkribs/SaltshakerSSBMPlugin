import test from "node:test";
import assert from "node:assert/strict";
import { Character } from "@slippi/slippi-js";
import { createCoach } from "../src/coaching/engine.mjs";
import { matchupEvidence, matchupProfile } from "../src/coaching/yoshi-fox.mjs";
import { book, stockPlan } from "../src/coaching/yoshi-fox-cards.mjs";
import { trackFoxPressure, trackReturns } from "../src/coaching/fox-pressure.mjs";
import { trackYoshiPunish } from "../src/coaching/yoshi-punish.mjs";
import { defaults, createScheduler } from "../src/coaching/scheduler.mjs";

const players = [Character.YOSHI, Character.FOX].map((characterId, playerIndex) =>
  ({ playerIndex, userId: "user" + playerIndex, type: 0, characterId }));
const fighter = playerIndex => ({ playerIndex, actionStateId: 14, percent: 0, stocksRemaining: 4,
  positionX: playerIndex ? 34 : -34, positionY: 0, hitlagRemaining: 0, stateFlags4: 0,
  isAirborne: false, hurtboxCollisionState: 0, jumpsRemaining: 2 });

function simulate(factory) {
  const observations = [], cards = [];
  const step = factory({ sample: (...args) => observations.push(args), praise: (...args) => cards.push(args) }, 68);
  let now = 0, p = fighter(0), t = fighter(1);
  function frame(mine = {}, fox = {}, items = []) {
    const u = p, v = t;
    p = { ...p, ...mine };
    t = { ...t, ...fox };
    step(p, u, t, v, now++, items);
  }
  return { frame, observations, cards, wait(n) { for (let i = 0; i < n; i++) frame(); } };
}

test("only local Yoshi vs Fox gets this plan, even when Yoshi is port two", () => {
  function run(pair, mode) {
    const seen = [];
    const c = createCoach({ uid: "user1" }, tip => seen.push(tip.id), () => {});
    if (c.start({ gameMode: 8, isTeams: false, stageId: 31, matchInfo: { matchId: "mode." + mode + "-test" },
      players: pair.map((characterId, i) => ({ ...players[i], characterId })) })) {
      for (let frame = -39; frame < 80; frame++) c.frame({ frame, players: [0, 1].map(i =>
        ({ post: { ...fighter(i), frame } })) });
    }
    return seen;
  }
  assert.deepEqual(run([2, 17], "unranked"), ["yf:plan/0"]);
  assert.deepEqual(run([2, 17], "direct"), ["yf:plan/0"]);
  assert.deepEqual(run([2, 17], "ranked"), []);
  assert.deepEqual(run([17, 2], "direct"), []);
  assert.deepEqual(run([20, 17], "direct"), []);
});

test("stock goals use current Fox percent, never displace evidence or repeat on that stock", () => {
  const s = createScheduler(defaults);
  const profile = matchupProfile(players, 68, s, defaults, false);
  const p = fighter(0), t = fighter(1);
  profile.frame(p, p, t, t, 0);
  for (const [i, percent] of [0, 18, 23, 30, 40, 80].entries())
    assert.equal(stockPlan(percent, 0).id, "yf:plan/" + i);
  const fallback = profile.fallback(p, t, 1);
  s.update("roll", { topic: "roll", priority: 1, message: "real", createdAtFrame: 0,
    expiresAtFrame: 600, confidence: 1 });
  assert.equal(s.select(1, false, true, fallback), undefined);
  assert.equal(s.select(190, false, true, fallback).message, "real");
  assert.equal(s.select(2000, false, false, fallback), undefined);
  profile.selected(fallback, t, 2000);
  t.percent = 110;
  assert.equal(profile.fallback(p, t, 6000), undefined);
  t.stocksRemaining--;
  assert.equal(profile.fallback(p, t, 6001).id, "yf:plan/5");
  t.positionX = 90;
  assert.equal(profile.fallback(p, t, 6002), undefined);
});

test("roll punish starts on nair and ends on down smash, excluding jumps and slide-offs", () => {
  const { frame, wait, cards, observations } = simulate(trackYoshiPunish);
  frame({ actionStateId: 65 });
  frame({ lastAttackLanded: 13 }, { actionStateId: 88, percent: 40, lastHitBy: 0 });
  frame({}, { actionStateId: 183 });
  frame({}, { actionStateId: 197 });
  wait(30);
  frame({ actionStateId: 64 });
  frame({ lastAttackLanded: 12 }, { actionStateId: 89, percent: 54 });
  assert.deepEqual(cards, [["rollFinish", 35, 1]]);
  frame({}, { actionStateId: 183, positionY: 27 });
  frame({}, { actionStateId: 29, isAirborne: true });
  frame({}, { actionStateId: 191, isAirborne: false });
  frame({}, { actionStateId: 195 });
  assert.deepEqual(observations.filter(o => o[1]).map(o => o[0]), ["wakeRoll", "platAttack"]);
});

test("two different up airs and a Yoshi egg catch the platform tech only in one continuous sequence", () => {
  for (const variant of ["route", "reset", "stock", "floor", "missing", "other"]) {
    const { frame, wait, cards } = simulate(trackYoshiPunish);
    frame({ actionStateId: 68 });
    frame({ lastAttackLanded: 16 }, { percent: 77, lastHitBy: 0, actionStateId: 90 });
    frame({ actionStateId: 73 }, { actionStateId: variant === "reset" ? 14 : 90 });
    frame({ actionStateId: 68, stocksRemaining: variant === "stock" ? 3 : 4 });
    frame({}, { percent: 88, actionStateId: 90 });
    wait(50);
    frame({}, { actionStateId: 199, positionY: variant === "floor" ? 0 : 54 });
    wait(24);
    frame({ lastAttackLanded: 20 }, { percent: 100, actionStateId: 91 },
      variant === "missing" ? [] : [{ typeId: 86, owner: variant === "other" ? 1 : 0, positionX: 34, positionY: 66 }]);
    assert.deepEqual(cards, variant === "route" ? [["platformEgg", 80, 1]] : []);
  }
});

test("a ledge jump and a drop through a platform never add evidence for a high jump", () => {
  const { frame, observations } = simulate(trackFoxPressure);
  for (const state of [27, 244, 25]) {
    frame({}, { actionStateId: 24, positionX: 5, positionY: 0, isAirborne: false });
    frame({}, { actionStateId: state, positionX: 3, positionY: 3, isAirborne: true });
    frame({}, { actionStateId: 69, positionX: -5, positionY: 26 });
    frame({}, { actionStateId: 74, isAirborne: false });
  }
  assert.deepEqual(observations.map(o => o.slice(0, 2)), [["high", false]]);
});

test("a drill counts once and the damaging moves before and after shine are separate", () => {
  const { frame, wait, observations } = simulate(trackFoxPressure);
  frame({}, { actionStateId: 69, lastAttackLanded: 17 });
  for (const percent of [2, 4, 6]) frame({ percent, lastHitBy: 1 });
  frame({}, { actionStateId: 74 });
  wait(12);
  frame({ percent: 11 }, { actionStateId: 360, lastAttackLanded: 21 });
  wait(45);
  assert.deepEqual(observations.map(o => o.slice(0, 2)), [["shine", true], ["afterShine", false]]);
  frame({}, { actionStateId: 69, lastAttackLanded: 17 });
  frame({ percent: 13 });
  frame({ stocksRemaining: 3 });
  wait(50);
  assert.equal(observations.length, 2);
});

test("a damage-free break after shine prevents unnecessary SDI advice", () => {
  for (const costly of [false, true]) {
    const s = createScheduler(defaults), e = matchupEvidence(s, defaults);
    for (let n = 0; n < 5; n++) {
      e.sample("shine", true, n * 100);
      e.sample("afterShine", costly, n * 100 + 10);
    }
    assert.equal(s.select(500, true, false)?.id, costly ? "yf:shine/5" : undefined);
  }
});

test("praise for improved defense requires a shown warning and four fresh examples", () => {
  for (const shown of [false, true]) {
    const s = createScheduler(defaults), e = matchupEvidence(s, defaults);
    for (let n = 0; n < 4; n++) e.sample("high", true, n);
    if (shown) e.selected(s.select(5, true, false), 5);
    for (let n = 0; n < 3; n++) e.sample("high", false, 1000 + n);
    assert.equal(s.select(1010, true, false), undefined);
    e.sample("high", false, 1011);
    assert.equal(s.select(1012, true, false)?.id, shown ? "yf:highBetter/0" : undefined);
  }
});

test("a stage return differs from a shorten to ledge and an intercepted Fire Fox", () => {
  const { frame, observations, cards } = simulate(trackReturns);
  for (const id of [43, 252]) {
    frame({}, { actionStateId: 350, isAirborne: true, jumpsRemaining: 0, positionX: 100 });
    frame({}, { actionStateId: 351, positionX: 80 });
    frame({}, { actionStateId: id, positionX: 66, isAirborne: id === 252 });
  }
  assert.deepEqual(observations.filter(o => o[0] === "side").map(o => o[1]), [true, false]);
  frame({}, { actionStateId: 354, positionX: 88, positionY: -20 });
  frame({ lastAttackLanded: 20 }, { actionStateId: 87, percent: 12, lastHitBy: 0 },
    [{ owner: 0, typeId: 86, positionX: 88, positionY: -19 }]);
  assert.equal(cards[0][0], "eggGuard");
  assert.equal(observations.length, 4);
});

test("the scheduler keeps a tactical card and its generic counterpart out of the same recap", () => {
  const s = createScheduler(defaults);
  s.update("threat17", { topic: "threat17", priority: 11, message: "Watch drill",
    confidence: 1, createdAtFrame: 0, expiresAtFrame: 600 });
  const tip = book.get("high/3");
  s.update(tip.topic, { ...tip, createdAtFrame: 10, expiresAtFrame: 600 });
  s.finish(200, "game ended");
  assert.deepEqual(s.recap().map(t => t.message), ["Try up air from below"]);
});

test("a protected jump contact does not count against Yoshi and requires a real airborne answer", () => {
  for (const landing of [true, false]) {
    const { frame, cards } = simulate(trackFoxPressure);
    frame({ actionStateId: 27, isAirborne: true }, { actionStateId: 67 });
    frame({ percent: 12, lastHitBy: 1, hitlagRemaining: 6 }, { lastAttackLanded: 15 });
    if (landing) frame({ isAirborne: false, actionStateId: 42 });
    frame({ isAirborne: true, actionStateId: 65, hitlagRemaining: 0 });
    frame({ lastAttackLanded: 13 }, { lastHitBy: 0, percent: 10, actionStateId: 90 });
    assert.equal(cards.some(c => c[0] === "armorNair"), !landing);
  }
});

test("a single descent or laser volley cannot generate multiple observations", () => {
  const { frame, wait, observations } = simulate(trackFoxPressure);
  frame({ actionStateId: 29, isAirborne: true, positionY: 20, positionX: 25 }, { actionStateId: 179 });
  for (let y = 15; y > 0; y--) frame({ positionY: y });
  frame({ actionStateId: 14, isAirborne: false, positionX: -24 }, { actionStateId: 345 });
  frame({}, { actionStateId: 346 });
  frame({}, { actionStateId: 345 });
  frame({}, { actionStateId: 14, positionX: 48 });
  wait(28);
  assert.deepEqual(observations.map(o => o.slice(0, 2)), [["shield", true], ["lasers", true]]);
});

test("recovery history must match jump availability and age out", () => {
  const s = createScheduler(defaults), e = matchupEvidence(s, defaults);
  for (let n = 0; n < 4; n++) e.sample("side", true, n, n % 2 ? "spent" : "jump");
  assert.equal(s.select(10, true, false), undefined);
  e.sample("side", true, 11, "spent");
  e.sample("side", true, defaults.opponentHistory + 11, "spent");
  assert.equal(s.select(defaults.opponentHistory + 12, true, false), undefined);
});

test("the game cap applies even when several tips were pending", () => {
  const s = createScheduler({ ...defaults, maxMessages: 1 });
  const e = matchupEvidence(s, defaults);
  e.praise("armor", 0);
  e.praise("eggGuard", 1);
  assert.ok(s.select(2, true, false));
  assert.equal(s.select(903, true, false), undefined);
  assert.equal(s.recap().length, 1);
});
