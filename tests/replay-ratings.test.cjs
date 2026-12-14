const test = require("node:test");
const assert = require("node:assert/strict");
const { replayRatings, estimate } = require("../src/replay-ratings");

const observed = Date.parse("2026-12-05T12:00:00Z");
const recent = { season: { startedAt: "2026-10-01", endedAt: null }, ratingOrdinal: 1510.238, ratingUpdateCount: 10 };
const past = { season: { startedAt: "2025-03-01", endedAt: "2025-10-01" }, ratingOrdinal: 1335, ratingUpdateCount: 7 };
const user = { fbUid: "first", rankedNetplayProfile: recent, rankedNetplayProfileHistory: [past] };

test("season estimates are dated, placement gated, and do not leak across gaps and boundaries", () => {
  assert.deepEqual(estimate(user, "2025-03-01", observed), {
    rating_estimate: 1335, rating_final: 1, rating_estimated_at: Date.parse("2025-10-01") / 1000,
    rating_season_start: Date.parse("2025-03-01") / 1000
  });
  assert.deepEqual(estimate(user, "2026-10-01", observed), {
    rating_estimate: 1510.24, rating_final: 0, rating_estimated_at: observed / 1000,
    rating_season_start: Date.parse("2026-10-01") / 1000
  });
  for (const date of ["2025-02-28", "2025-10-01", "2026-09-01", "bad", "2026-12-06"])
    assert.equal(estimate(user, date, observed), null);
  for (const change of [{ ratingUpdateCount: 4 }, { ratingOrdinal: null }, { ratingOrdinal: 0 },
    { ratingOrdinal: 10001 }, { season: {} }, { season: { startedAt: "2025-03-01", endedAt: "2025-04-02" } }])
    assert.equal(estimate({ ...user, rankedNetplayProfile: { ...recent, ...change } }, "2026-11-01", observed), null);
  for (const history of [[past, past], [{ ...past, season: { startedAt: "2025-03-01" } }], []])
    assert.equal(estimate({ ...user, rankedNetplayProfileHistory: history }, "2025-03-02", observed), null);
});

test("uses only the player ID, reuses a dated profile across seasons and isolates the live lookup", async t => {
  t.mock.method(Date, "now", () => observed);
  const requests = [];
  const lookup = replayRatings({ host: { async postJson(endpoint, body) {
    requests.push({ endpoint, body });
    return { data: { getUser: user } };
  } } }).create(() => true);
  assert.equal((await lookup("uid:first", "2025-04-02")).rating_estimate, 1335);
  assert.equal((await lookup("uid:first", "2026-11-01")).rating_estimate, 1510.24);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].endpoint, "https://internal.slippi.gg/graphql");
  assert.deepEqual(requests[0].body.variables, { uid: "first", cc: null });
  assert.doesNotMatch(JSON.stringify(requests), /2025-04-02|2026-11-01/);
});

test("mismatched players, rate limiting and cancellation leave ratings absent", async t => {
  let now = observed, calls = 0;
  t.mock.method(Date, "now", () => now += 1000);
  const provider = replayRatings({ host: { async postJson(endpoint, { variables }) {
    calls++;
    if (variables.cc) throw Error("JSON request failed (429).");
    return { data: { getUser: user } };
  } } });
  const lookup = provider.create(() => true);
  assert.equal(await lookup("uid:different", "2025-04-01"), null);
  assert.equal(await lookup("code:TEST#3", "2025-04-01"), null);
  assert.equal(await lookup("uid:another", "2025-04-01"), null);
  assert.equal(await provider.create(() => false)("uid:first", "2025-04-01"), null);
  assert.equal(calls, 2);
});
