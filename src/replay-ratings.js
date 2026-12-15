const { endpoint } = require("./rank-overlay");

// Request only publicly visible season information. A stable UID follows the
// same player even if their connect code has changed since the replay.
const query = `query ReplayRatings($uid: String, $cc: String) {
  getUser(fbUid: $uid, connectCode: $cc) {
    fbUid
    rankedNetplayProfile { ...Estimate mmr }
    rankedNetplayProfileHistory { ...Estimate }
  }
}
fragment Estimate on NetplayProfile {
  ratingOrdinal ratingUpdateCount season { startedAt endedAt }
}`;

// rating_source is private replay metadata. Never export a fallback as a
// measured game-start rating or claim that a missing season ended today.
function estimate(user, startedUtc, observed) {
  const played = Date.parse(startedUtc);
  if (!user || !Number.isFinite(played) || !Number.isFinite(observed) || played > observed) return null;
  const usable = n => Number.isFinite(n) && n > 0 && n <= 10000 && Math.round(n * 100) > 0;
  const current = user.rankedNetplayProfile;
  const history = Array.isArray(user.rankedNetplayProfileHistory) ? user.rankedNetplayProfileHistory : [];
  const seasons = [];
  for (const p of [...history, current]) {
    const start = Date.parse(p?.season?.startedAt);
    const end = p === current && p?.season?.endedAt == null ? Infinity : Date.parse(p?.season?.endedAt);
    if (!(start > 0 && start <= observed && end > start)) continue;
    const placed = Number.isInteger(p.ratingUpdateCount) && p.ratingUpdateCount >= 5 && usable(p.ratingOrdinal);
    seasons.push({ start, end, rating: placed ? p.ratingOrdinal : null });
  }
  seasons.sort((a, b) => a.start - b.start);
  const matches = seasons.filter(s => s.start <= played && played < s.end);
  if (matches.length > 1) return null;
  const season = matches[0];
  function result(value, source) {
    const final = source === 0 && season.end <= observed;
    return {
      rating_estimate: Math.round(value * 100) / 100,
      rating_season_start: season ? Math.floor(season.start / 1000) : 0,
      rating_estimated_at: Math.floor((final ? season.end : observed) / 1000),
      rating_final: Number(final), rating_source: source
    };
  }
  if (season?.rating) return result(season.rating, 0);
  const before = seasons.findLast(s => s.rating && s.end <= played)?.rating;
  const after = seasons.find(s => s.rating && s.start > played)?.rating;
  if (before && after) return result((before + after) / 2, 1);
  const mmr = usable(current?.mmr) ? current.mmr : null;
  if (before && mmr) return result((before + mmr) / 2, 2);
  if (before || after) return result(before || after, 4);
  return mmr ? result(mmr, 3) : null;
}

function replayRatings(api) {
  return {
    metrics: ["rating_estimate", "rating_season_start", "rating_estimated_at", "rating_final", "rating_source"],
    create(active) {
      // Sequential worker, one cache per folder session. Don't let an outage
      // or a rate limit turn a large folder into repeated five-second waits.
      const profiles = new Map();
      let nextRequest = 0, failures = 0, retryAfter = 0;
      return async (identity, startedUtc) => {
        const uid = identity.startsWith("uid:") ? identity.slice(4) : null;
        const cc = identity.startsWith("code:") ? identity.slice(5) : null;
        if ((!uid && !cc) || identity.length > 128 || /[\x00-\x1f]/.test(identity)) return null;
        if (!profiles.has(identity)) {
          if (Date.now() < retryAfter) return null;
          if (Date.now() < nextRequest) await new Promise(resolve => setTimeout(resolve, nextRequest - Date.now()));
          if (!active()) return null;
          nextRequest = Date.now() + 400;
          try {
            const result = await api.host.postJson(endpoint, { query, variables: { uid, cc } });
            if (result?.errors?.length || !result?.data) throw Error("Profile unavailable");
            const user = result.data.getUser;
            if (profiles.size >= 4096) profiles.delete(profiles.keys().next().value);
            profiles.set(identity, { user: uid && user?.fbUid !== uid ? null : user, observed: Date.now() });
            failures = 0;
          } catch (error) {
            if (++failures >= 3 || /429/.test(error?.message)) retryAfter = Date.now() + 60000;
            return null;
          }
        }
        const { user, observed } = profiles.get(identity);
        return estimate(user, startedUtc, observed);
      };
    }
  };
}

module.exports = { estimate, replayRatings };
