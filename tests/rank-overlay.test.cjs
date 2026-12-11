const test = require("node:test");
const assert = require("node:assert/strict");
const { createRankOverlay, playerIcons, rank } = require("../src/rank-overlay");
const badges = require("../src/rank-badges.json");
const stocks = require("../src/character-icons.json");

test("use the newest placed season and its most-played character", () => {
  const placed = { ratingUpdateCount: 8, ratingOrdinal: 1500, season: { startedAt: "2025-10-20" },
    characters: [{ character: "FALCO", gameCount: 2 }, { character: "FOX", gameCount: 9 }] };
  const current = { ratingUpdateCount: 1, characters: [{ character: "YOSHI", gameCount: 3 }] };
  const user = { rankedNetplayProfile: current, rankedNetplayProfileHistory: [
    { ...placed, ratingOrdinal: 2100, season: { startedAt: "2024-01-01" } }, placed,
    { ...current, season: { startedAt: "2026-04-20" } },
  ] };
  const images = () => playerIcons(user, 0).map(icon => icon.image);
  assert.deepEqual(images(), [badges["Gold 1"], stocks.FOX]);
  user.rankedNetplayProfile = { ...current, ratingOrdinal: 1700, ratingUpdateCount: 7 };
  assert.deepEqual(images(), [badges["Gold 3"], stocks.YOSHI]);
  user.rankedNetplayProfile.characters = [];
  assert.deepEqual(images(), [badges["Gold 3"]]);
  user.rankedNetplayProfileHistory = [];
  user.rankedNetplayProfile = current;
  assert.deepEqual(images(), [badges.Pending]);
  user.rankedNetplayProfile = null;
  assert.deepEqual(images(), [badges.Unranked]);
});

test("placement, division thresholds and leaderboard promotion", () => {
  assert.equal(rank(null), "Unranked");
  assert.equal(rank({ ratingUpdateCount: 1, ratingOrdinal: 1093 }), "Pending");
  assert.equal(rank({ ratingUpdateCount: 5, ratingOrdinal: 1054.87 }), "Silver 1");
  assert.equal(rank({ ratingUpdateCount: 10, ratingOrdinal: 2350 }), "Master 3");
  assert.equal(rank({ ratingUpdateCount: 10, ratingOrdinal: 2350, dailyGlobalPlacement: 1 }), "Grandmaster");
});

test("rank pairs flank the timer and clear a second row for doubles", () => {
  const user = { rankedNetplayProfile: { ratingOrdinal: 1500, ratingUpdateCount: 9,
    characters: [{ character: "FOX", gameCount: 12 }] } };
  const pairs = [0, 1, 2, 3].map(slot => playerIcons(user, slot));
  const left = g => g.x * (1 - g.width);
  const top = g => g.y * (1 - g.height);
  const [medal, stock] = pairs[1];
  assert.ok(Math.abs(left(pairs[0][1]) + pairs[0][1].width - 0.38) < 1e-6);
  assert.equal(left(medal), 0.62);
  assert.ok(Math.abs(left(pairs[0][0]) - (1 - left(stock) - stock.width)) < 1e-6);
  assert.ok(left(stock) >= left(medal) + medal.width);
  assert.ok(top(medal) > 0.07 && top(medal) < 0.10);
  assert.ok(top(pairs[2][0]) > top(medal) + medal.height);
  assert.ok(pairs.flat().every(g => g.aspectRatio === 4 / 3));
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
