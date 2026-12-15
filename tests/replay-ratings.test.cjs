const test = require("node:test");
const assert = require("node:assert/strict");
const { replayRatings, estimate } = require("../src/replay-ratings");

const observed = Date.parse("2026-12-05T12:00:00Z");
const recent = { season: { startedAt: "2026-10-01", endedAt: null }, ratingOrdinal: 1510.238, ratingUpdateCount: 10 };
const past = { season: { startedAt: "2025-03-01", endedAt: "2025-10-01" }, ratingOrdinal: 1335, ratingUpdateCount: 7 };
const user = { fbUid: "first", rankedNetplayProfile: recent, rankedNetplayProfileHistory: [past] };

test("placed ratings take priority and retain their dates", () => {
  assert.deepEqual(estimate(user, "2025-03-01", observed), {
    rating_estimate: 1335, rating_source: 0, rating_final: 1, rating_estimated_at: Date.parse("2025-10-01") / 1000,
    rating_season_start: Date.parse("2025-03-01") / 1000
  });
  assert.deepEqual(estimate(user, "2026-10-01", observed), {
    rating_estimate: 1510.24, rating_source: 0, rating_final: 0, rating_estimated_at: observed / 1000,
    rating_season_start: Date.parse("2026-10-01") / 1000
  });
  assert.equal(estimate(user, "bad", observed), null);
  assert.equal(estimate(user, "2026-12-06", observed), null);
  assert.equal(estimate({ ...user, rankedNetplayProfileHistory: [past, past] }, "2025-03-02", observed), null);
});

test("gaps use the closest surrounding placements, then MMR or one available reference", () => {
  const unplaced = { ...recent, ratingUpdateCount: 4, mmr: 1500 };
  const lookup = (profile, history, date = "2026-11-01") => estimate({
    rankedNetplayProfile: profile, rankedNetplayProfileHistory: history
  }, date, observed);
  const older = { ...past, ratingOrdinal: 800, season: { startedAt: "2024-01-01", endedAt: "2024-06-01" } };
  assert.deepEqual(lookup({ ...recent, mmr: 1900 }, [past, older], "2025-10-01"), {
    rating_estimate: 1422.62, rating_source: 1, rating_season_start: 0,
    rating_final: 0, rating_estimated_at: observed / 1000
  });
  const blended = lookup(unplaced, [past]);
  assert.equal(blended.rating_estimate, 1417.5);
  assert.equal(blended.rating_source, 2);
  assert.equal(blended.rating_season_start, Date.parse(recent.season.startedAt) / 1000);
  assert.equal(lookup(unplaced, []).rating_estimate, 1500);
  assert.equal(lookup(unplaced, []).rating_source, 3);
  assert.equal(lookup(null, [past]).rating_estimate, 1335);
  assert.equal(lookup(recent, [], "2024-01-01").rating_source, 4);
  for (const mmr of [null, 0, -1, 10001, Infinity])
    assert.equal(lookup({ ...unplaced, mmr }, []), null);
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
  assert.match(requests[0].body.query, /rankedNetplayProfile .*mmr/);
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
