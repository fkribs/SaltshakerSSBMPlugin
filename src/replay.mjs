import { SlippiGame, Frames, GameEndMethod } from "@slippi/slippi-js";
import { code, createStatsCollector, playerReference, replayIdentity } from "./stats.mjs";

// slippi-js 6.7 skips state flags. Walk the raw block by its declared
// message sizes only after duplicate preflight. Last write wins for rolled
// back posts, just like the finalized player frames.
export function readStateFlags(bytes, frames) {
  if (bytes.length < 17 || bytes[15] !== 0x35 || bytes[16] < 4 || (bytes[16] - 1) % 3) return;
  const end = 15 + bytes.readUInt32BE(11), first = 16 + bytes[16];
  if (end > bytes.length || first >= end) return;
  const sizes = new Uint32Array(256);
  for (let i = 17; i < first; i += 3) sizes[bytes[i]] = 1 + bytes.readUInt16BE(i + 1);
  if (sizes[0x38] <= 0x29) return;
  for (let i = first; i < end;) {
    const command = bytes[i], size = sizes[command];
    if (!size || i + size > end) return;
    if (command === 0x38 && !bytes[i + 6]) {
      const frame = bytes.readInt32BE(i + 1);
      const post = frames[frame]?.players?.[bytes[i + 5]]?.post;
      if (post && post.actionStateId === bytes.readUInt16BE(i + 8)) {
        post.stateFlags2 = bytes[i + 0x27];
        post.stateFlags4 = bytes[i + 0x29];
      }
    }
    i += size;
  }
}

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
  if (metrics.includes("signature_coverage")) readStateFlags(bytes, frames);
  // An explicit empty item list distinguishes a supported feed from older
  // desktop bridges which forwarded player posts alone.
  if (frames[Frames.FIRST_PLAYABLE]) frames[Frames.FIRST_PLAYABLE].items ??= [];
  const last = replay.getLatestFrame()?.frame;
  if (!Number.isInteger(last) || last < 1 || last > 36000) return null;
  for (let i = Frames.FIRST; i <= last; ++i) collector.frame(frames[i]);
  const { count, lengths } = replay.getRollbackFrames();
  collector.end({ ...replay.getGameEnd(), rollbacks: { count, lengths } }, last);
  return result ?? null;
}
