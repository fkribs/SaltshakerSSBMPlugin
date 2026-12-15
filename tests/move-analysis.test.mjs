import test from "node:test";
import assert from "node:assert/strict";
import { createMoveAnalysis } from "../src/move-analysis.mjs";

function play(...updates) {
  const detector = createMoveAnalysis(3, 1);
  let previous, frame = -40;
  for (const [state, me, opponent] of [[14], ...updates]) {
    const post = { actionStateId: 14, actionStateCounter: frame + 100, internalCharacterId: 1, stocksRemaining: 4,
      lastAttackLanded: 0, percent: 0, hitlagRemaining: 0, shieldSize: 60, lastHitBy: 6 };
    const input = { frame: frame++, players: {
      3: { post: { ...post, actionStateId: state, ...me } }, 1: { post: { ...post, ...opponent } }
    } };
    if (previous) detector.frame(input, previous);
    previous = input;
  }
  return detector.finish();
}

test("one outcome per start including multi-hit, charge, trading on exit and dash grab", () => {
  const hit = percent => ({ percent, lastHitBy: 3, hitlagRemaining: 4 });
  const rows = play([63], [63, { hitlagRemaining: 3, lastAttackLanded: 11 }, hit(4)],
    [63, { hitlagRemaining: 4, lastAttackLanded: 11 }, hit(8)], [14], [63],
    [75, { lastAttackLanded: 11, percent: 10 }, hit(12)], [50], [214], [14], [63]);
  assert.deepEqual(rows, [[11, 0, 3, 2, 0, 0, 0, 1, 0, 0]]);
});

test("score at start, counter resets, uncertain, shield, landing and interrupted stay separate", () => {
  const rows = play([63, { percent: 30.8 }, { percent: 30.1 }], [63, { hitlagRemaining: 4 },
    { actionStateId: 181, hitlagRemaining: 4, shieldSize: 45 }], [14], [63, { stocksRemaining: 3 }], [75],
    [66, { percent: 50 }, { stocksRemaining: 3 }], [71], [63, { percent: 4 }],
    [63, { actionStateCounter: 1 }], [63, { hitlagRemaining: 1 }], [14], [47], [14]);
  assert.deepEqual(rows, [
    [5, 0, 1, 0, 0, 0, 0, 1, 0, 0],
    [11, -1, 2, 0, 0, 1, 0, 1, 0, 0],
    [11, 0, 2, 0, 1, 0, 0, 1, 0, 0],
    [14, 1, 1, 0, 0, 0, 1, 0, 0, 0]
  ]);
});

test("only complete 30-frame windows contribute, even after an early reply", () => {
  const window = (frames, hitFrame, lastHitBy = 1) => play([63], ...Array.from({ length: frames },
    (_, i) => [14, { percent: i >= hitFrame ? 5 : 0, lastHitBy }]))[0].slice(-2);
  assert.deepEqual(window(29, 1), [0, 0]);
  assert.deepEqual(window(30, 0), [1, 1]);
  assert.deepEqual(window(30, 29), [1, 1]);
  assert.deepEqual(window(31, 30), [1, 0]);
  assert.deepEqual(window(30, 20, 6), [1, 0]);
});

test("measured zero differs from incomplete frame coverage", () => {
  assert.deepEqual(play([14]), []);
  assert.equal(play([63], [14, {}, { hitlagRemaining: null }]), null);
});
