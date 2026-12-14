import { SlippiGame, Frames, GameEndMethod } from "@slippi/slippi-js";
import { code, createStatsCollector, playerReference, replayIdentity } from "./stats.mjs";

// Match the configured account, never an arbitrary player from the first file.
// A missing or contradictory identifier cannot downgrade a UID check to a code check.
export function ownsReplay(players, identity) {
  const { uid, connectCode } = replayIdentity(identity);
  if (!uid && !connectCode) return false;
  const matches = players.filter(p => (uid && p.userId === uid) ||
    (connectCode && code(p.connectCode) === connectCode));
  return matches.length === 1 && (!uid || matches[0].userId === uid) &&
    (!connectCode || code(matches[0].connectCode) === connectCode);
}

// Both phases run in the import worker with no profile service or filesystem access.
// Check the header, terminal event and metadata before decoding thousands of frames.
export function readReplay(bytes, { uid, connectCode }, metrics, preview, supportsPlayerHandles = false) {
  const replay = new SlippiGame(bytes);
  const end = replay.getGameEnd({ skipProcessing: true });
  const settings = replay.getSettings();
  const start = replay.getMetadata()?.startAt;
  if (!end || !settings || typeof start !== "string" || !Number.isFinite(Date.parse(start)) ||
      !ownsReplay(settings.players, { uid, connectCode })) return null;
  if (end.gameEndMethod === GameEndMethod.NO_CONTEST) {
    if (!metrics.includes("rage_quits") || !metrics.includes("opponent_quits") ||
        !settings.players.some(p => p.playerIndex === end.lrasInitiatorIndex)) return null;
  } else if (![GameEndMethod.TIME, GameEndMethod.GAME, GameEndMethod.RESOLVED].includes(end.gameEndMethod)) return null;

  let initial, result;
  const stats = {
    begin(fields) {
      initial = fields;
      return {
        active: true, supportsPlayerHandles, supportsMetric: key => metrics.includes(key), abort() {},
        complete(body) {
          if (!body.partial) result = { ...body, ...initial, startedUtc: new Date(start).toISOString() };
        }
      };
    }
  };
  const collector = createStatsCollector({ stats }, uid, connectCode);
  if (!collector.start(settings) || initial.gameKey.startsWith("local:")) return null;
  if (preview) return {
    gameKey: initial.gameKey, startedUtc: new Date(start).toISOString(),
    players: settings.players.map(p => playerReference(p, initial.localSlot, supportsPlayerHandles))
  };
  const frames = replay.getFrames();
  const last = replay.getLatestFrame()?.frame;
  if (!Number.isInteger(last) || last < 1 || last > 36000) return null;
  for (let i = Frames.FIRST; i <= last; ++i) collector.frame(frames[i]);
  collector.end(replay.getGameEnd(), last);
  return result ?? null;
}
