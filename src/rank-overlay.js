const badges = require("./rank-badges.json");

const endpoint = "https://internal.slippi.gg/graphql";
const query = "query Rank($cc:String!){getUser(connectCode:$cc){rankedNetplayProfile{ratingOrdinal ratingUpdateCount dailyGlobalPlacement dailyRegionalPlacement}}}";
// Slippi Launcher's calculate_rank.ts, including its five-set placement period.
const thresholds = [765.43, 913.72, 1054.87, 1188.88, 1315.75, 1435.48, 1548.07, 1653.52,
  1751.83, 1843, 1927.03, 2003.92, 2073.67, 2136.28, 2191.75, 2275, 2350, Infinity];
const tiers = ["Bronze", "Silver", "Gold", "Platinum", "Diamond", "Master"];

function rank(profile) {
  if (!profile || profile.ratingUpdateCount === 0) return "Unranked";
  if (!Number.isInteger(profile.ratingUpdateCount)) throw new Error("Missing placement count.");
  if (profile.ratingUpdateCount < 5) return "Pending";
  const rating = profile.ratingOrdinal;
  if (!Number.isFinite(rating)) throw new Error("Missing Slippi rating.");
  if (rating >= 2191.75 && (profile.dailyGlobalPlacement > 0 || profile.dailyRegionalPlacement > 0)) return "Grandmaster";
  const index = thresholds.findIndex(limit => rating < limit);
  return tiers[Math.floor(index / 3)] + " " + (index % 3 + 1);
}

function createRankOverlay(api, enabled) {
  let players = [];
  let generation = 0;
  let displayed = false;
  async function refresh() {
    const current = ++generation;
    if (displayed) {
      displayed = false;
      await api.host.overlay.replace("rank", []);
    }
    if (!enabled || current !== generation) return;
    const elements = await Promise.all(players.map(async player => {
      try {
        const data = await api.host.postJson(endpoint, { query, variables: { cc: player.connectCode.normalize("NFKC") } });
        if (data.errors?.length || !data.data?.getUser) return null;
        const label = rank(data.data.getUser.rankedNetplayProfile);
        return { image: badges[label], x: 0.10 + player.playerIndex * 0.25, y: 0.92, width: 0.10, height: 0.038 };
      } catch (error) {
        api.log("[SSBMPlugin] Rank lookup failed:", error.message);
        return null;
      }
    }));
    const graphics = elements.filter(Boolean);
    if (current !== generation || !graphics.length) return;
    displayed = true;
    await api.host.overlay.replace("rank", graphics);
  }
  function update() {
    return refresh().catch(error => api.log("[SSBMPlugin] Rank overlay:", error.message));
  }
  return {
    setEnabled(value) {
      if (enabled === value) return;
      enabled = value;
      return update();
    },
    game(playersInGame = []) {
      players = playersInGame.filter(p => typeof p?.connectCode === "string" && p.connectCode &&
        Number.isInteger(p.playerIndex) && p.playerIndex >= 0 && p.playerIndex < 4);
      return update();
    },
  };
}
module.exports = { createRankOverlay, rank };
