const test = require("node:test");
const assert = require("node:assert/strict");
const { createRankOverlay, rank } = require("../src/rank-overlay");
const badges = require("../src/rank-badges.json");

test("placement, division thresholds and leaderboard promotion", () => {
  assert.equal(rank(null), "Unranked");
  assert.equal(rank({ ratingUpdateCount: 1, ratingOrdinal: 1093 }), "Pending");
  assert.equal(rank({ ratingUpdateCount: 5, ratingOrdinal: 1054.87 }), "Silver 1");
  assert.equal(rank({ ratingUpdateCount: 10, ratingOrdinal: 2350 }), "Master 3");
  assert.equal(rank({ ratingUpdateCount: 10, ratingOrdinal: 2350, dailyGlobalPlacement: 1 }), "Grandmaster");
});

test("live toggle uses current ports and invalidates lookups across match boundaries", async () => {
  const requests = [], draws = [];
  const overlay = createRankOverlay({ log() {}, host: {
    postJson: (_, { variables }) => new Promise(resolve => requests.push({ code: variables.cc, resolve })),
    overlay: { replace: (key, elements) => draws.push({ key, elements }) },
  } }, false);
  const player = { connectCode: "FKRI＃993", playerIndex: 2 };
  const response = { data: { getUser: { rankedNetplayProfile: { ratingUpdateCount: 1 } } } };
  await overlay.game([player]);
  assert.equal(requests.length, 0);
  const first = overlay.setEnabled(true);
  assert.equal(requests[0].code, "FKRI#993");
  await overlay.game();
  requests[0].resolve(response);
  await first;
  assert.equal(draws.length, 0);
  const second = overlay.game([player]);
  requests[1].resolve(response);
  await second;
  assert.equal(draws[0].elements[0].image, badges.Pending);
  await overlay.setEnabled(false);
  assert.deepEqual(draws[1], { key: "rank", elements: [] });
});
