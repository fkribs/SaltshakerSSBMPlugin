const badges = require("./rank-badges.json");
const stocks = require("./character-icons.json");

const endpoint = "https://internal.slippi.gg/graphql";
const query = `query Rank($cc: String!) {
  getUser(connectCode: $cc) {
    rankedNetplayProfile { ...Badge mmr }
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

function lastPlaced(user) {
  return (user?.rankedNetplayProfileHistory || []).filter(p =>
    p?.ratingUpdateCount >= 5 && Number.isFinite(p.ratingOrdinal) && Number.isFinite(Date.parse(p.season?.startedAt)))
    .sort((a, b) => Date.parse(b.season.startedAt) - Date.parse(a.season.startedAt))[0];
}

function playerIcons(user, slot) {
  let selected = user.rankedNetplayProfile;
  let label = rank(selected);
  if (label === "Unranked" || label === "Pending") {
    const previous = lastPlaced(user);
    if (previous) {
      selected = previous;
      label = rank(selected);
    }
  }
  const main = label !== "Unranked" && label !== "Pending" && (selected.characters || []).reduce((best, c) =>
    c?.gameCount > 0 && Object.hasOwn(stocks, c.character) && (!best || c.gameCount > best.gameCount) ? c : best, null);
  const groupWidth = main ? 0.054 : 0.032;
  // Keep each pair just outside the center timer, clear of broadcast side borders.
  const left = slot % 2 === 0 ? 0.38 - groupWidth : 0.62;
  const centerY = 0.10 + Math.floor(slot / 2) * 0.055;
  function icon(image, offset, width, height) {
    return { image, x: (left + offset) / (1 - width), y: (centerY - height / 2) / (1 - height),
      width, height, aspectRatio: 4 / 3 };
  }
  const icons = [icon(badges[label], 0, 0.032, 0.045)];
  if (main) icons.push(icon(stocks[main.character], 0.033, 0.021, 0.029));
  return icons;
}

// GameStart and the local frame feed can arrive in either order. Share the same
// request within that game only, so a rematch gets a fresh rating.
function createProfileLookup(api) {
  const pending = new Map();
  let current;
  async function request(cc) {
    try {
      const result = await api.host.postJson(endpoint, { query, variables: { cc } });
      return result.errors?.length ? null : result.data?.getUser ?? null;
    } catch (error) {
      api.log("[SSBMPlugin] Rank lookup failed:", error.message);
      return null;
    }
  }
  function clear() {
    pending.clear();
    current = undefined;
  }
  function lookup(player, info) {
    const cc = typeof player.connectCode === "string" && player.connectCode.normalize("NFKC").trim().toUpperCase();
    if (!cc) return Promise.resolve(null);
    if (!info?.matchId) return request(cc);
    const key = JSON.stringify([info.matchId, info.gameNumber, info.tiebreakerNumber]);
    if (current !== key) {
      clear();
      current = key;
    }
    if (!pending.has(cc)) pending.set(cc, request(cc));
    return pending.get(cc);
  }
  return { lookup, clear };
}

function createRankOverlay(api, enabled, profiles = createProfileLookup(api)) {
  let players = [];
  let matchInfo;
  let generation = 0;
  let displayed = false;
  async function refresh() {
    const current = ++generation;
    if (displayed) {
      displayed = false;
      await api.host.overlay.replace("rank", []);
    }
    if (!enabled || current !== generation) return;
    const elements = await Promise.all(players.map(async (player, slot) => {
      if (typeof player.connectCode !== "string" || !player.connectCode) return [];
      try {
        const user = await profiles.lookup(player, matchInfo);
        return user ? playerIcons(user, slot) : [];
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
    game(playersInGame = [], info) {
      matchInfo = info;
      if (!playersInGame.length) profiles.clear();
      players = playersInGame.filter(p => Number.isInteger(p?.playerIndex) && p.playerIndex >= 0 && p.playerIndex < 4)
        .sort((a, b) => a.playerIndex - b.playerIndex);
      return update();
    },
  };
}
module.exports = { createProfileLookup, createRankOverlay, playerIcons, rank, endpoint, lastPlaced };
