import test from "node:test";
import assert from "node:assert/strict";
import { Frames, State } from "@slippi/slippi-js";
import { moveId, countPlayer } from "../scripts/validate-move-usage.mjs";

// Only the offline study is exercised here. Neither side is a production report.
function analyze(...updates) {
  const frames = {};
  let n = Frames.FIRST_PLAYABLE - 1;
  let previous = null, instance = 0;
  for (const [state, me = {}, them = {}] of [[14], ...updates]) {
    if (previous !== state) instance++;
    previous = state;
    const post = { actionStateId: state, actionStateCounter: n + 100, percent: 0, hitlagRemaining: 0,
      ref: { instance }, ...me };
    const target = { actionStateId: 14, percent: 0, shieldSize: 60, hitlagRemaining: 0,
      ref: { hitBy: 0 }, ...them };
    frames[n++] = { players: { 1: { post }, 3: { post: target } } };
  }
  return countPlayer(frames, n - 1, 1, 3);
}

test("character-dependent animations and tilted smashes map to the right attack", () => {
  const id = (actionStateId, internalCharacterId) => moveId({ actionStateId, internalCharacterId });
  assert.equal(id(State.PEACH_FSMASH1, 9), 10);
  assert.equal(id(State.GNW_UAIR, 24), 16);
  assert.equal(id(State.GNW_UAIR, 1), undefined);
  for (let i = 58; i <= 62; i++) assert.equal(id(i, 1), 10);
  assert.equal(id(70), undefined);
});

test("one multi-hit move, a repeated move and a boost grab remain distinct", () => {
  const hit = percent => ({ percent, lastHitBy: 1, ref: { defender: true, hitBy: 2 } });
  const r = analyze([63], [63, { hitlagRemaining: 3, lastAttackLanded: 11 }, hit(3)],
    [63, { hitlagRemaining: 4, lastAttackLanded: 11 }, hit(12)],
    [63, { actionStateCounter: 0, ref: { instance: 3 } }, hit(12)], [14], [50], [214]);
  assert.equal(r.usmash.starts, 2);
  assert.equal(r.usmash.damage, 1);
  assert.equal(r.usmash.multiDamage, 1);
  assert.equal(r.usmash.liveDetected, 1);
  assert.equal(r.dash.starts, 0);
});

test("blocked attacks, interruptions and landing cancellations stay out of no-contact counts", () => {
  const r = analyze([63], [63, { hitlagRemaining: 4 },
    { actionStateId: 181, hitlagRemaining: 4, shieldSize: 48 }], [14], [63], [75], [66], [71], [63], [14], [63]);
  assert.equal(r.usmash.likelyShield, 1);
  assert.equal(r.usmash.interrupted, 1);
  assert.equal(r.fair.landing, 1);
  assert.equal(r.usmash.noContactSeen, 1);
  assert.equal(r.usmash.uncertain, 1);
});

test("a trade on the exit frame is credited to the preceding attack, never counted twice", () => {
  const r = analyze([63], [75, { percent: 9, lastAttackLanded: 11 },
    { percent: 12, lastHitBy: 1, ref: { defender: true, hitBy: 2 }, hitlagRemaining: 3 }]).usmash;
  assert.equal(r.damage, 1);
  assert.equal(r.exitFrameHit, 1);
  assert.equal(r.interrupted, 0);
  assert.equal(r.referenceOnly, 1);
  assert.equal(r.stillMissing, 0);
});
