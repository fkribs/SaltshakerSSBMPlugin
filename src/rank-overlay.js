const badges = require("./rank-badges.json");
const stocks = require("./character-icons.json");

const endpoint = "https://internal.slippi.gg/graphql";
const query = `query Rank($cc: String!) {
  getUser(connectCode: $cc) {
    rankedNetplayProfile { ...Badge }
    rankedNetplayProfileHistory { ...Badge season { startedAt } }
  }
}
fragment Badge on NetplayProfile {
  ratingOrdinal ratingUpdateCount dailyGlobalPlacement dailyRegionalPlacement
  characters { character gameCount }
}`;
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

function playerIcons(user, port) {
  let selected = user.rankedNetplayProfile;
  let label = rank(selected);
  if (label === "Unranked" || label === "Pending") {
    const history = [...(user.rankedNetplayProfileHistory || [])].filter(p =>
      p?.ratingUpdateCount >= 5 && Number.isFinite(p.ratingOrdinal));
    history.sort((a, b) => Date.parse(b.season.startedAt) - Date.parse(a.season.startedAt));
    if (history.length) {
      selected = history[0];
      label = rank(selected);
    }
  }
  // Preserve the original badge's left edge. Renderers express x and y as
  // fractions of the space remaining after subtracting the element's size.
  const left = (0.10 + port * 0.25) * 0.90;
  const centerY = 0.92 * (1 - 0.038) + 0.019;
  function icon(image, offset, width, height) {
    return { image, x: (left + offset) / (1 - width), y: (centerY - height / 2) / (1 - height), width, height };
  }
  const icons = [icon(badges[label], 0, 0.032, 0.045)];
  if (label === "Unranked" || label === "Pending") return icons;
  const main = (selected.characters || []).reduce((best, c) =>
    c?.gameCount > 0 && Object.hasOwn(stocks, c.character) && (!best || c.gameCount > best.gameCount) ? c : best, null);
  if (main) icons.push(icon(stocks[main.character], 0.033, 0.021, 0.029));
  return icons;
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
        if (data.errors?.length || !data.data?.getUser) return [];
        return playerIcons(data.data.getUser, player.playerIndex);
      } catch (error) {
        api.log("[SSBMPlugin] Rank lookup failed:", error.message);
        return [];
      }
    }));
    const graphics = elements.flat();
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
module.exports = { createRankOverlay, playerIcons, rank };
