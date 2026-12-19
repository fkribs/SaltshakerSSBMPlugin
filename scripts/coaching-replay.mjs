import { readFileSync } from "node:fs";
import { SlippiGame, Frames, characters } from "@slippi/slippi-js";
import { readStateFlags } from "../src/replay.mjs";
import { localPlayer, replayIdentity } from "../src/stats.mjs";
import { createCoach } from "../src/coaching/engine.mjs";

export function replaySession(player) {
  let result;
  const identity = typeof player === "number" ? {} : replayIdentity(player);
  const coach = createCoach(identity, (tip, frame, duration) => {
    const seconds = Math.round((frame - Frames.FIRST_PLAYABLE) / 60);
    const elapsed = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
    result.tips.push({ elapsed, frame, duration, id: tip.id, message: tip.message,
      detail: tip.detail, category: tip.category, carried: tip.carried });
  }, () => {}, undefined, record => result.decisions.push(record));

  return file => {
    result = { file, tips: [], decisions: [] };
    const bytes = readFileSync(file);
    const replay = new SlippiGame(bytes);
    const settings = replay.getSettings();
    const players = settings?.players ?? [];
    if (typeof player === "number") {
      const slot = players.find(p => p.playerIndex === player - 1);
      Object.assign(identity, replayIdentity({ uid: slot?.userId, connectCode: slot?.connectCode }));
    }
    const me = localPlayer(players, identity.uid, identity.connectCode);
    if (!me || !coach.start(settings)) {
      coach.abort();
      return { ...result, skipped: "ineligible game or player" };
    }
    const opponent = players.find(p => p !== me);
    result.matchup = [me, opponent].map(p => characters.getCharacterName(p.characterId)).join(" vs ");
    result.port = me.playerIndex + 1;
    const frames = replay.getFrames();
    const last = replay.getLatestFrame()?.frame;
    const end = replay.getGameEnd();
    if (!end || !Number.isInteger(last) || last > 36000 || last < 1) {
      coach.abort();
      return { ...result, skipped: "incomplete replay" };
    }
    readStateFlags(bytes, frames);
    const start = performance.now();
    for (let n = Frames.FIRST_PLAYABLE; n <= last; n++) {
      if (!coach.frame(frames[n])) {
        coach.abort();
        return { ...result, skipped: "incomplete frame " + n };
      }
    }
    result.recap = coach.end(end, last) || [];
    result.engineMs = Number((performance.now() - start).toFixed(2));
    result.last = last;
    return result;
  };
}

export function runFiles(args) {
  const [port, ...files] = args.filter(arg => arg !== "--debug");
  if (!/^(auto|[1-4])$/.test(port) || !files.length)
    throw Error("Supply auto or a physical port (1-4), then replay files in chronological order.");
  const player = port === "auto" ? JSON.parse(readFileSync(
    process.env.APPDATA + "/Slippi Launcher/netplay/User/Slippi/user.json", "utf8")) : Number(port);
  return files.map(replaySession(player));
}
