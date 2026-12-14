const { endpoint } = require("./rank-overlay");

// Request only publicly visible season information. A stable UID follows the
// same player even if their connect code has changed since the replay.
const query = `query ReplayRatings($uid: String, $cc: String) {
  getUser(fbUid: $uid, connectCode: $cc) {
    fbUid
    rankedNetplayProfile { ...Estimate }
    rankedNetplayProfileHistory { ...Estimate }
  }
}
fragment Estimate on NetplayProfile {
  ratingOrdinal ratingUpdateCount season { startedAt endedAt }
}`;

function estimate(user, startedUtc, observed) {
  const played = Date.parse(startedUtc);
  if (!user || !Number.isFinite(played) || played > observed) return null;
  function match(profile, final) {
    const start = Date.parse(profile?.season?.startedAt);
    const end = profile?.season?.endedAt;
    const stop = end == null && !final ? Infinity : Date.parse(end);
    if (!(start <= played && played < stop) || final !== (stop <= observed)) return null;
    const value = Math.round(profile.ratingOrdinal * 100) / 100;
    if (!Number.isInteger(profile.ratingUpdateCount) || profile.ratingUpdateCount < 5 ||
        !Number.isFinite(profile.ratingOrdinal) || !(value > 0 && value <= 10000)) return null;
    return {
      rating_estimate: value, rating_season_start: Math.floor(start / 1000),
      rating_estimated_at: Math.floor((final ? stop : observed) / 1000), rating_final: Number(final)
    };
  }
  const history = user.rankedNetplayProfileHistory;
  const matches = [match(user.rankedNetplayProfile, false),
    ...(Array.isArray(history) ? history.map(p => match(p, true)) : [])].filter(Boolean);
  // Don't guess across a missing season or conflicting date ranges.
  return matches.length === 1 ? matches[0] : null;
}

function replayRatings(api) {
  return {
    metrics: ["rating_estimate", "rating_season_start", "rating_estimated_at", "rating_final"],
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
