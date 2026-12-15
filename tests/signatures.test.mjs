import test from "node:test";
import assert from "node:assert/strict";
import { Frames } from "@slippi/slippi-js";
import { createSignatures } from "../src/signatures.mjs";
import { readStateFlags } from "../src/replay.mjs";

test("status extraction follows the last rollback post, excludes followers and respects the raw boundary", () => {
  const bytes = Buffer.alloc(20 + 44 * 4);
  bytes.writeUInt32BE(5 + 44 * 3, 11);
  bytes.set([0x35, 4, 0x38, 0, 43], 15);
  for (let i = 0; i < 4; ++i) {
    const offset = 20 + i * 44;
    bytes[offset] = 0x38;
    bytes.writeInt32BE(-39, offset + 1);
    bytes[offset + 5] = 3;
    bytes[offset + 6] = Number(i === 2);
    bytes.writeUInt16BE(181, offset + 8);
    bytes[offset + 0x27] = i === 1 ? 8 : 0;
    bytes[offset + 0x29] = i === 1 ? 32 : 0;
  }
  const post = { actionStateId: 181 };
  readStateFlags(bytes, { [-39]: { players: { 3: { post } } } });
  assert.equal(post.stateFlags4, 32);
  assert.equal(post.stateFlags2, 8);
  delete post.stateFlags4;
  bytes.writeUInt32BE(bytes.length + 5, 11);
  readStateFlags(bytes, { [-39]: { players: { 3: { post } } } });
  assert.equal(post.stateFlags4, undefined);
});

function track(characterId, stageId = 31, version = "3.20.0") {
  const players = [{ playerIndex: 0, characterId }, { playerIndex: 1, characterId: 2 }];
  const computer = createSignatures({ players, stageId, slpVersion: version }, 0);
  const post = () => ({ actionStateId: 14, actionStateCounter: 0, lastHitBy: 6, lastAttackLanded: 0,
    percent: 0, hitlagRemaining: 0, stocksRemaining: 4, shieldSize: 60, positionX: 0, positionY: 0 });
  let prev = { frame: Frames.FIRST_PLAYABLE - 1, players: [{ post: post() }, { post: post() }] };
  const events = [];
  function tick(me = {}, them = {}, items = [], follower) {
    const frame = prev.frame + 1;
    const input = { frame, players: [me, them].map((p, i) => {
      const prior = prev.players[i].post;
      return { post: { ...prior, hitlagRemaining: 0, actionStateCounter: prior.actionStateCounter + 1, ...p } };
    }), items, followers: follower ? { 0: { post: follower } } : {} };
    computer.frame(input, prev);
    for (const [i, p] of input.players.entries())
      if (p.post.stocksRemaining < prev.players[i].post.stocksRemaining)
        events.push({ kind: "ko", actor: 1 - i, target: i, atMs: Math.round((frame + 39) * 1000 / 60) });
    prev = input;
    return frame;
  }
  function finish(quit, conversions = [], ahead = false) {
    const final = prev.players.map((p, slot) => ({ slot, final: { stocks: p.post.stocksRemaining },
      metrics: { quits_ahead: +(slot === quit && ahead) },
      outcome: p.post.stocksRemaining === 0 ? "loss" : "win" }));
    const { rows, coverage } = computer.finish(conversions, events, quit, prev.frame, final);
    return { coverage, rows, n: id => rows.find(r => r[0] === id)?.[1] ?? 0 };
  }
  return { tick, finish };
}

test("SHFFLs require a short hop, fast fall just before landing and successful matching aerial L-cancel", () => {
  const { tick, finish } = track(2);
  function land(id, lc, { speed = 2.1, instant = false, interrupt, ff = 8, landing = id + 5 } = {}) {
    const launch = { internalCharacterId: 1, isAirborne: true, selfInducedSpeeds: { y: speed } };
    tick({ ...launch, isAirborne: false, actionStateId: 24, stateFlags2: 0, lCancelStatus: 0 });
    tick({ ...launch, actionStateId: instant ? id : 25 });
    if (interrupt) tick({ actionStateId: interrupt });
    tick({ actionStateId: id, stateFlags2: ff });
    tick({ actionStateId: landing, lCancelStatus: lc, isAirborne: false, stateFlags2: 0 });
    tick();
  }
  for (let id = 65; id <= 69; id++) land(id, 1);
  land(65, 1, { speed: 1.87, instant: true });
  land(66, 2);
  land(67, 0);
  land(66, 1, { ff: 0 });
  land(66, 1, { speed: 3.68 });
  land(68, 1, { landing: 72 });
  land(69, 1, { interrupt: 27 });
  land(69, 1, { interrupt: 88 });
  const { n, coverage } = finish();
  assert.equal(coverage & 48, 48);
  assert.deepEqual([91, 92, 93, 94, 95, 96, 97, 98].map(n), [2, 1, 1, 1, 1, 7, 6, 12]);
});

test("missing flags or incomplete movement fields drop measurements instead of manufacturing zeroes", () => {
  const { tick, finish } = track(0);
  tick({ actionStateId: 24, selfInducedSpeeds: { y: 1.9 }, internalCharacterId: 2, stateFlags2: 0,
    isAirborne: false, lCancelStatus: 0 });
  tick({ actionStateId: 25, isAirborne: true });
  tick({ actionStateId: 38, stateFlags2: undefined });
  const { coverage, n } = finish();
  assert.equal(coverage, 19);
  assert.deepEqual([n(80), n(81), n(84), n(98)], [1, 0, 0, 0]);
  const incomplete = track(2);
  incomplete.tick({ actionStateId: 245, isAirborne: false });
  incomplete.tick({ isAirborne: undefined });
  assert.deepEqual(incomplete.finish().rows, []);
});

test("teeter, tumble and post-hitstun durations respect transitions, pauses and separate runs", () => {
  const { tick, finish } = track(17);
  tick({ actionStateId: 245, isAirborne: false, stateFlags4: 0 }, { stateFlags4: 0 });
  tick({ actionStateId: 246 });
  tick();
  tick({ actionStateId: 14 });
  tick({ actionStateId: 245 });
  tick({ actionStateId: 87, hitlagRemaining: 3, isAirborne: true, stateFlags4: 2 });
  tick();
  tick({ actionStateId: 38, stateFlags4: 0 });
  tick();
  tick({ hitlagRemaining: 1 });
  tick();
  tick({ actionStateId: 183, isAirborne: false }, { actionStateId: 242 });
  tick({}, { actionStateId: 191 });
  tick({ actionStateId: 205 });
  tick({}, { actionStateId: 205 });
  tick();
  tick({ actionStateId: 191 });
  const { n } = finish();
  assert.deepEqual([79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89].map(n), [4, 4, 3, 1, 3, 2, 1, 1, 1, 1, 2]);
  assert.equal(n(62), 4);
});

test("only a close, uninterrupted failed recovery can become a ledge hog, with shielded Marth up-B for Marth Killer", () => {
  for (const mode of ["marth", "ordinary", "far", "backwards", "landed", "hit", "regrab", "other", "late", "side"]) {
    const { tick, finish } = track(2);
    tick({ isAirborne: false, actionStateId: 181, facingDirection: 1, positionX: 68, hitlagRemaining: mode === "ordinary" ? 0 : 5 },
      { internalCharacterId: mode === "other" ? 26 : 18, actionStateId: 368, positionX: 71, positionY: -4,
        isAirborne: true, facingDirection: mode === "backwards" ? 1 : -1, stateFlags4: 0 });
    tick({ isAirborne: true, actionStateId: 252 }, { positionY: -6, positionX: mode === "far" ? 95 : 71 });
    tick({ actionStateId: 253 }, { actionStateId: 35, positionY: -9 });
    tick({ actionStateId: 29 }, { actionStateId: mode === "regrab" ? 252 : 35,
      positionY: -22, isAirborne: mode !== "landed", percent: mode === "hit" ? 10 : 0 });
    if (mode === "late") for (let i = 0; i < 90; i++) tick();
    tick({}, { actionStateId: mode === "side" ? 1 : 0, positionY: -130, stocksRemaining: 3 });
    tick();
    const { coverage, n } = finish();
    assert.equal(coverage & 64, 64);
    assert.equal(n(156), +["marth", "ordinary", "other"].includes(mode), mode);
    assert.equal(n(157), +(mode === "marth"), mode);
  }
});

test("Rest quit stories distinguish who quit, the lead, the three-second window and intervening damage", () => {
  for (const [quit, ahead, delay, hit, id] of [[1, false, 180, false, 90], [0, true, 180, false, 99],
    [0, false, 10, false, 0], [0, true, 181, false, 0], [0, true, 10, true, 0], [1, false, 15, true, 0]]) {
    const { tick, finish } = track(15);
    tick({ actionStateId: 369, hitlagRemaining: 6, lastAttackLanded: 21 }, { percent: 28, lastHitBy: 0 });
    for (let i = 0; i < delay; ++i) tick(hit ? { percent: 10 } : {});
    const { n } = finish(quit, [], ahead);
    assert.deepEqual([n(27), n(90), n(99)], [1, id === 90 ? 27 : 0, +(id === 99)]);
  }
});
const item = (typeId, spawnId, state, extra) =>
  ({ typeId, spawnId, state, positionX: 3, positionY: 2, owner: 0, ...extra });

test("five consecutive eggs, one impact per explosion and a timestamped exit only by the target", () => {
  for (const quitter of [0, 1, null]) {
    const { tick, finish } = track(17);
    for (let i = 0; i < 5; i++) {
      tick({ actionStateId: 364 }, {}, [item(86, i, 0)]);
      tick({ actionStateId: 14 }, {}, [item(86, i, 1)]);
      tick({ lastAttackLanded: 20 }, { lastHitBy: 0, percent: (i + 1) * 12 }, [item(86, i, 2)]);
      tick({}, {}, [item(86, i, 2)]);
    }
    const { n, rows } = finish(quitter);
    assert.deepEqual([n(7), n(8), n(9)], [5, 5, 5]);
    assert.deepEqual(rows.find(r => r[0] === 90), quitter === 1 ? [90, 8, 18, 5] : undefined);
  }
});

test("a missed shot, incoming hit or intervening attack breaks the streak, throw lasers don't count", () => {
  for (const reason of ["miss", "damage", "attack"]) {
    const { tick, finish } = track(20);
    tick({ actionStateId: 221 }, {}, [item(55, 0, 1)]);
    tick({ actionStateId: 345 }, {}, [item(55, 1, 0)]);
    tick({ lastAttackLanded: 18 }, { percent: 3, lastHitBy: 0 });
    if (reason === "miss") tick({}, {}, [item(55, 2, 0)]);
    if (reason === "damage") tick({ percent: 1 });
    if (reason === "attack") tick({ lastAttackLanded: 2 }, { percent: 4 });
    tick({ actionStateId: 345 }, {}, [item(55, 3, 0)]);
    tick({ lastAttackLanded: 18 }, { percent: 7, lastHitBy: 0 });
    for (let i = 0; i < 181; i++) tick();
    const { n } = finish(1);
    assert.deepEqual([n(10), n(11), n(12), n(90)], [reason === "miss" ? 3 : 2, 2, 1, 0]);
  }
});

test("all eight turnips, rare item pulls, stale owners and Stitch Face contact", () => {
  const { tick, finish } = track(12);
  for (let i = 0; i < 8; i++) {
    tick({ actionStateId: 352 }, {}, [item(99, i, 0, { turnipFace: i })]);
    tick({}, {}, [item(99, i, 2, { turnipFace: i })]);
  }
  tick({ actionStateId: 14, lastAttackLanded: 1 }, { percent: 30, lastHitBy: 0 }, [item(99, 7, 1)]);
  tick({ actionStateId: 352 }, {}, [item(99, 8, 0, { owner: 1, turnipFace: 7 })]);
  tick({}, {}, [item(99, 8, 0, { turnipFace: 7 })]);
  for (const type of [6, 7, 12]) tick({}, {}, [item(type, type + 10, 0)]);
  const { n } = finish();
  for (let i = 0; i < 8; i++) assert.equal(n(110 + i), 1);
  assert.deepEqual([n(13), n(14), n(16), n(17), n(18), n(177)], [8, 1, 1, 1, 1, 1]);
});

test("charge is sampled at launch, once, excluding Mewtwo throws and cancelled charges", () => {
  for (const [character, kind, state] of [[16, 94, 346], [10, 112, 345]]) {
    const { tick, finish } = track(character);
    tick({}, {}, [item(kind, 0, 0, { chargeShotLaunched: 0, chargePower: 2 })]);
    tick({ actionStateId: state }, {}, [item(kind, 0, 1, { chargeShotLaunched: 1, chargePower: 7 })]);
    tick({}, {}, [item(kind, 0, 1, { chargeShotLaunched: 1, chargePower: 7 })]);
    tick({ lastAttackLanded: 18 }, { percent: 20, lastHitBy: 0 });
    tick({ actionStateId: 219 }, {}, [item(kind, 1, 1, { chargeShotLaunched: 1, chargePower: 0 })]);
    const { n } = finish();
    assert.deepEqual([n(48), n(49), n(102), n(107), n(167)], [1, 1, 0, 1, 1]);
  }
});

test("a held reflector and ground-to-air transition are one shine, jump cancels extend the string", () => {
  const { tick, finish } = track(2);
  for (let i = 0; i < 5; i++) {
    for (const actionStateId of [360, 365, 366, 24]) tick({ actionStateId });
  }
  tick({ actionStateId: 14 });
  tick({ actionStateId: 360, lastAttackLanded: 21, hitlagRemaining: 4 }, { percent: 5, lastHitBy: 0 });
  const { n } = finish();
  assert.deepEqual([n(19), n(20), n(21), n(22)], [6, 1, 5, 1]);
});

test("rapid hits accumulate within a single animation, never across separate attacks", () => {
  for (const [c, actionStateId, lastAttackLanded, key] of [[17, 69, 17, 32], [12, 64, 12, 34]]) {
    const { tick, finish } = track(c);
    let percent = 0;
    for (const hits of [5, 2]) {
      tick({ actionStateId: 14 });
      for (let i = 0; i < hits; i++) {
        tick({ actionStateId, lastAttackLanded, hitlagRemaining: 3 }, { lastHitBy: 0, percent: percent += 3.25 });
        tick();
      }
    }
    const { n, rows } = finish();
    assert.equal(n(key - 1), 2);
    assert.equal(n(key), 5);
    assert.equal(rows.find(r => r[0] === key)[3], 1625);
  }
});

test("four-stocks include flawless wins, healing is not flawless and forfeits cannot award finishes", () => {
  for (const kind of ["flawless", "healed", "quit"]) {
    const { tick, finish } = track(0);
    if (kind === "healed") { tick({ percent: 10 }); tick({ percent: 0 }); }
    for (let n = 3; n >= 0; n--) {
      tick({}, { lastHitBy: 0, percent: 40 });
      tick({}, { stocksRemaining: n, percent: 0 });
    }
    const { n } = finish(kind === "quit" ? 1 : null);
    assert.equal(n(63), kind === "quit" ? 0 : 1);
    assert.equal(n(64), kind === "flawless" ? 1 : 0);
    assert.equal(n(66), kind === "healed" ? 3 : 4);
  }
});

test("reverse four-stock needs one against four. Empty stock losses and trades aren't zero-to-deaths", () => {
  const { tick, finish } = track(2);
  tick({ stocksRemaining: 1 });
  tick({}, { stocksRemaining: 3 });
  tick({ percent: 3 }, { percent: 80, lastHitBy: 0 });
  tick({}, { stocksRemaining: 2, percent: 0 });
  tick({}, { percent: 60, lastHitBy: 0 });
  tick({}, { stocksRemaining: 1, percent: 0 });
  tick({}, { stocksRemaining: 0 });
  const { n } = finish();
  assert.equal(n(65), 1);
  assert.equal(n(66), 1);
  assert.equal(n(63), 0);
  const lost = track(2);
  lost.tick({}, { stocksRemaining: 1 });
  lost.tick({ stocksRemaining: 0 });
  assert.equal(lost.finish().n(75), 1);
});

test("simultaneous rebounds count once. Delayed defender-only hitlag is a possible phantom", () => {
  const { tick, finish } = track(9);
  tick({ actionStateId: 237 }, { actionStateId: 237 });
  tick(); tick({ actionStateId: 238 }, { actionStateId: 238 });
  tick({ actionStateId: 237 }, { actionStateId: 14 });
  tick({ actionStateId: 69 }, { hitlagRemaining: 2, lastHitBy: 0 });
  tick({}, { hitlagRemaining: 1 });
  tick({ lastAttackLanded: 17 }, { percent: 6.5, lastHitBy: 6 });
  tick({ hitlagRemaining: 2 }, { hitlagRemaining: 2, lastHitBy: 0 });
  tick({}, { hitlagRemaining: 1 });
  tick({}, { percent: 19.5 });
  const { n } = finish();
  assert.deepEqual([n(67), n(68)], [1, 1]);
});

test("shield drop must enter Pass from shield, power shields require actual contact and don't repeat", () => {
  for (const c of [17, 20]) {
    const { tick, finish } = track(c);
    tick({ actionStateId: 39, stateFlags4: 0 }, { stateFlags4: 0 });
    tick({ actionStateId: 244 });
    tick({ actionStateId: c === 17 ? 345 : 182, stateFlags4: 32 });
    tick({ actionStateId: c === 17 ? 344 : 181, hitlagRemaining: 5 });
    tick({ hitlagRemaining: 4 });
    tick({ actionStateId: 244 });
    tick({ actionStateId: c === 17 ? 342 : 179 });
    tick({ actionStateId: 212 });
    tick({ actionStateId: 213 }, { actionStateId: 223 });
    const { n, coverage } = finish();
    assert.equal(coverage, 11);
    assert.deepEqual([n(69), n(70), n(1), n(58)], [1, 1, 1, 1]);
  }
});

test("regrabs during throw hitstun chain. Regaining control between grabs breaks the chain", () => {
  const { tick, finish } = track(9);
  const grab = () => {
    tick({ actionStateId: 212, stateFlags4: 0 }, { stateFlags4: 2, actionStateId: 90 });
    tick({ actionStateId: 213 }, { stateFlags4: 0, actionStateId: 223 });
    tick({ actionStateId: 216 }, { actionStateId: 224 });
    tick({ actionStateId: 221 }, { actionStateId: 241 });
    tick({ actionStateId: 14 }, { stateFlags4: 2, actionStateId: 90 });
  };
  grab(); grab(); grab();
  tick({}, { actionStateId: 14, stateFlags4: 0 });
  grab();
  const { n } = finish();
  assert.deepEqual([n(71), n(72), n(77)], [2, 3, 1]);
});

test("Judge uses 1–9 once per roll, and one milk taunt earns one quart", () => {
  const g = track(3);
  for (let i = 0; i < 9; ++i) {
    g.tick({ actionStateId: 364 + i });
    g.tick({ actionStateId: 355 + i });
    g.tick({ actionStateId: 14 });
  }
  const { n } = g.finish();
  assert.equal(n(56), 9);
  for (let i = 0; i < 9; ++i) assert.equal(n(121 + i), 1);
  const y = track(21);
  y.tick({ actionStateId: 342 }); y.tick(); y.tick();
  y.tick({ actionStateId: 14 }); y.tick({ actionStateId: 343 });
  assert.equal(y.finish().n(3), 2);
});

test("Stomp to knee requires two verified hits in one conversion, and a weak knee doesn't count", () => {
  for (const converted of [false, true]) {
    const { tick, finish } = track(0);
    const stomp = tick({ actionStateId: 69, lastAttackLanded: 17, hitlagRemaining: 3 }, { lastHitBy: 0, percent: 16 });
    tick({ actionStateId: 14 });
    const knee = tick({ actionStateId: 66, actionStateCounter: 14, lastAttackLanded: 14, hitlagRemaining: 3 },
      { lastHitBy: 0, percent: 34 });
    tick();
    tick({ actionStateCounter: 20, hitlagRemaining: 1 }, { percent: 40 });
    const { n } = finish(null, converted ? [{ lastHitBy: 0, playerIndex: 1, moves:
      [{ frame: stomp, moveId: 17 }, { frame: knee, moveId: 14 }] }] : []);
    assert.deepEqual([n(28), n(29), n(30)], [1, 1, Number(converted)]);
  }
});

test("separate climber deaths use internal IDs, not controller slots, with no repeated death animation counts", () => {
  const { tick, finish } = track(14);
  tick({ internalCharacterId: 11 }, {}, [], { internalCharacterId: 10, actionStateId: 14 });
  tick({ internalCharacterId: 11, actionStateId: 0 }, {}, [], { internalCharacterId: 10, actionStateId: 1 });
  tick({}, {}, [], { internalCharacterId: 10, actionStateId: 1 });
  const { n, coverage } = finish();
  assert.deepEqual([n(44), n(45), coverage], [1, 1, 7]);
});

test("unsupported versions and missing flags leave unavailable counters unset", () => {
  const { tick, finish } = track(17, 31, "3.5.0");
  tick({ actionStateId: 364 }, {}, [item(86, 1, 0)]);
  const { n, coverage } = finish();
  assert.deepEqual([n(7), n(69), coverage], [0, 0, 1]);
});

test("special hits require the character and matching action. Counters can trigger without hitting", () => {
  for (const [c, state, move, key] of [[0, 347, 18, 26], [15, 369, 21, 27], [7, 264, 1, 4],
    [9, 60, 10, 24], [9, 370, 21, 25], [1, 373, 18, 37], [8, 345, 19, 54]]) {
    const { tick, finish } = track(c);
    tick({ actionStateId: state });
    tick({ lastAttackLanded: move, hitlagRemaining: 2 }, { lastHitBy: 0, percent: 5 });
    tick({ actionStateId: 14 });
    tick({ actionStateId: state });
    const { n } = finish();
    assert.equal(n(key), 1);
    if (key === 25) assert.equal(n(78), 2);
  }
});

test("Battlefield-only last-hit evidence expires and cannot credit a cape after another attack", () => {
  for (const stage of [31, 32]) {
    const { tick, finish } = track(10, stage);
    tick({ actionStateId: 351, lastAttackLanded: 19 }, { lastHitBy: 0, percent: 9 });
    tick({}, { stocksRemaining: 3 });
    assert.equal(finish().n(43), Number(stage === 31));
  }
  const { tick, finish } = track(22);
  tick({ actionStateId: 345, lastAttackLanded: 19 }, { lastHitBy: 0, percent: 8 });
  tick({ actionStateId: 44, lastAttackLanded: 2 }, { lastHitBy: 0, percent: 11 });
  tick({}, { stocksRemaining: 3 });
  assert.equal(finish().n(42), 0);
});

test("misfires, recoil, egg captures and Kirby digests use distinct evidence", () => {
  const luigi = track(7);
  for (const actionStateId of [349, 354, 354, 351, 352, 14, 343, 347]) luigi.tick({ actionStateId });
  const g = luigi.finish();
  assert.deepEqual([g.n(38), g.n(39)], [1, 2]);
  const pichu = track(24);
  pichu.tick({ actionStateId: 356, percent: 1 });
  pichu.tick({ actionStateId: 357, percent: 4 });
  pichu.tick({ actionStateId: 88, percent: 8, hitlagRemaining: 5 });
  assert.equal(pichu.finish().n(46), 4);
  const yoshi = track(17);
  yoshi.tick({ actionStateId: 347 }, { actionStateId: 276 });
  yoshi.tick({ actionStateId: 349 }, { actionStateId: 277 });
  assert.equal(yoshi.finish().n(5), 1);
  const kirby = track(4);
  kirby.tick({ actionStateId: 358 }, { actionStateId: 289 });
  kirby.tick({ actionStateId: 367, lastAttackLanded: 18 },
    { actionStateId: 292, internalCharacterId: 14, lastHitBy: 0, percent: 8 });
  assert.equal(kirby.finish().n(147), 1);
});
