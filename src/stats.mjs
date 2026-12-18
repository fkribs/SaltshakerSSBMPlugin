// Named ESM imports let the plugin bundle just the Slippi analysis it needs.
// The sandbox has no Node require, file reader or second Dolphin connection.
import { characters, ConversionComputer, Frames, GameMode, GameEndMethod, isDead } from "@slippi/slippi-js";
import { createAnalysis } from "./match-analysis.mjs";
import { createMoveAnalysis } from "./move-analysis.mjs";
import { createSignatures } from "./signatures.mjs";
import { rollbackMetrics } from "./rollbacks.mjs";
import { lastPlaced } from "./rank-overlay.js";

export const code = value => typeof value === "string" ? value.normalize("NFKC").trim().toUpperCase() : "";
export const playerIdentity = p => p.userId ? "uid:" + p.userId : "code:" + code(p.connectCode);

// Only an opponent's visible connect code can serve as a private history label.
// A UID is for matching only, even when the code is missing.
export function playerReference(player, localSlot, supportsPlayerHandles) {
  const slot = player.playerIndex;
  const ref = { slot, identity: playerIdentity(player) };
  if (supportsPlayerHandles && slot !== localSlot) {
    const handle = code(player.connectCode);
    if (handle.length <= 32 && /^[A-Z0-9]+#[0-9]+$/.test(handle)) ref.handle = handle;
  }
  return ref;
}

export function replayIdentity(user) {
  const uid = typeof user?.uid === "string" ? user.uid.trim() : "";
  const connectCode = code(user?.connectCode ?? user?.connect_code);
  return { uid, connectCode };
}
const hundredths = value => Math.round(value * 100) / 100;
const elapsed = frame => Math.max(0, Math.round((frame - Frames.FIRST_PLAYABLE) * 1000 / 60));
// Slippi's online session ID carries the queue. A ranked profile can be
// present in any queue. Preserve unknown IDs without guessing from ratings.
export function slippiMode(id) {
  if (id.startsWith("mode.ranked-")) return 1;
  if (id.startsWith("mode.unranked-")) return 2;
  if (id.startsWith("mode.direct-")) return 3;
  return 0;
}
// The bundled Slippi JS predates tauntCount. Use the same new-action rule
// for AppealL and AppealR, including a restart with no intervening idle frame.
function startsTaunt(post, previous) {
  if (post.actionStateId !== 0x108 && post.actionStateId !== 0x109) return false;
  return post.actionStateId !== previous?.actionStateId ||
    (Number.isFinite(post.actionStateCounter) && Number.isFinite(previous.actionStateCounter) &&
      post.actionStateCounter < previous.actionStateCounter);
}
const usableRating = n => Number.isFinite(n) && n <= 10000 && hundredths(n) > 0;
const ahead = (a, b) => a.stocks !== b.stocks ? a.stocks > b.stocks :
  Math.trunc(a.percent) < Math.trunc(b.percent);

const tauntMetrics = ["taunts_ahead", "taunts_tied", "taunts_behind", "taunt_swing_stocks", "taunt_swing_ms", "omitted_taunts"];

function taunt(game, player, input) {
  player.metrics.taunts++;
  if (!game.tauntLog) return;
  const actor = player.slot, target = game.players.find(p => p.slot !== actor).slot;
  // Both snapshots must come from this same finalized frame. The other
  // player's final state may still be one frame behind in the update loop.
  const score = slot => {
    const { stocksRemaining, percent } = input.players[slot].post;
    return { stocks: stocksRemaining, percent: Math.trunc(percent) };
  };
  const me = score(actor), them = score(target);
  const position = ahead(me, them) ? "ahead" : ahead(them, me) ? "behind" : "tied";
  const event = { atMs: elapsed(input.frame), kind: "taunt", actor, target, details: {
    actor_stocks: me.stocks, actor_percent: me.percent, target_stocks: them.stocks, target_percent: them.percent
  } };
  const log = game.tauntLog;
  log.total++;
  if (log.events.length < 256) log.events.push(event);
  const m = player.metrics;
  if (m.taunts === 1) Object.assign(m, { taunts_ahead: 0, taunts_tied: 0, taunts_behind: 0 });
  m["taunts_" + position]++;
  if (position === "tied") return;
  const key = actor + ":" + position;
  const gap = Math.abs(me.stocks - them.stocks);
  if (!log.best.has(key) || gap > log.best.get(key).gap) log.best.set(key, { gap, event });
}

// Keep the biggest reversal for each player even in a game with more
// animations than timeline slots. All split counts cover the full game.
function appendTaunts(log, players, events) {
  if (!log?.total) return 0;
  const selected = new Set();
  for (const player of players) {
    const position = player.outcome === "win" ? "behind" : "ahead";
    const moment = log.best.get(player.slot + ":" + position);
    if (!moment) continue;
    player.metrics.taunt_swing_stocks = moment.gap;
    player.metrics.taunt_swing_ms = moment.event.atMs;
    selected.add(moment.event);
  }
  for (const event of log.events) {
    if (events.length + selected.size >= 256) break;
    selected.add(event);
  }
  events.push(...selected);
  return log.total - selected.size;
}
// Slippi uses 6 for no attacker in real matches. Keep accepting 0xff for compatibility.
// Missing or unrecognized values aren't evidence of an untouched stock.
const unassisted = post => post.percent === 0 && (post.lastHitBy === 6 || post.lastHitBy === 255);

function winner(players, end) {
  const [a, b] = players;
  switch (end.gameEndMethod) {
    case GameEndMethod.TIME: {
      const diff = a.final.stocks - b.final.stocks ||
        Math.trunc(b.final.percent) - Math.trunc(a.final.percent);
      return diff > 0 ? a : diff < 0 ? b : null;
    }
    case GameEndMethod.GAME:
      return a.final.stocks && !b.final.stocks ? a : b.final.stocks && !a.final.stocks ? b : null;
    case GameEndMethod.RESOLVED:
      for (const player of players) {
        const placements = end.placements?.filter(p => p.playerIndex === player.slot);
        if (placements?.length !== 1 || ![0, 1].includes(placements[0].position)) return null;
        player.final.placement = placements[0].position;
      }
      if (a.final.placement === b.final.placement) return null;
      return a.final.placement === 0 ? a : b;
    default:
      return null;
  }
}

export function localPlayer(players, uid, connectCode) {
  const locals = players.filter(p => uid && p.userId ? uid === p.userId :
    code(connectCode) && code(connectCode) === code(p.connectCode));
  if (locals.length !== 1) return false;
  const local = locals[0];
  if (connectCode && local.connectCode && code(local.connectCode) !== code(connectCode)) return false;
  return local;
}

export function createStatsCollector(api, uid, connectCode, profiles) {
  let game;
  function abort() {
    game?.draft.abort();
    game = null;
  }
  function start(settings) {
    abort();
    const { matchInfo: info, players, stageId } = settings;
    if (settings.gameMode !== GameMode.ONLINE || settings.isTeams !== false || settings.startingTimerSeconds !== 480 ||
        !Number.isInteger(stageId) || players.length !== 2 || players.some(p => p.type !== 0 || p.startStocks !== 4 ||
          !Number.isInteger(p.characterId) || !p.userId && !code(p.connectCode)) ||
        !info?.matchId || !Number.isInteger(info.gameNumber) || !Number.isInteger(info.tiebreakerNumber)) return false;
    const local = localPlayer(players, uid, connectCode);
    if (!local) return false;
    const gameKey = [info.matchId, info.gameNumber, info.tiebreakerNumber].join(":");
    const draft = api.stats.begin({ schemaVersion: 1, gameKey, localSlot: local.playerIndex });
    if (!draft) return false;
    // The original v1 server rejects additional fields. Keep the 1.5 report
    // format until the active portal advertises the expanded definitions.
    const extended = ["rating_ordinal", "openings", "input_frames", "omitted_openings"]
      .every(key => draft.supportsMetric?.(key));
    const taunts = draft.supportsMetric?.("taunts") === true;
    const context = draft.supportsMetric?.("slippi_mode") && draft.supportsMetric("costume");
    const byAerial = extended && context && draft.supportsMetric("l_cancel_misses");
    game = {
      draft, extended, byAerial, stageId, next: Frames.FIRST, previous: null, partial: false,
      mode: context ? { slippi_mode: slippiMode(info.matchId) } : {},
      localSlot: local.playerIndex,
      signatures: context && draft.supportsMetric("signature_coverage") ? createSignatures(settings, local.playerIndex) : null,
      moves: draft.supportsMetric?.("move_starts") ?
        createMoveAnalysis(local.playerIndex, players.find(p => p !== local).playerIndex) : null,
      taunts, tauntLog: taunts && tauntMetrics.every(k => draft.supportsMetric(k))
        ? { events: [], best: new Map(), total: 0 } : null,
      conversions: new ConversionComputer(), analysis: createAnalysis(settings, extended, byAerial ? local.playerIndex : null),
      deaths: [], stocks: new Map(),
      players: players.map(p => ({
        ...playerReference(p, local.playerIndex, draft.supportsPlayerHandles),
        dimensions: { character: p.characterId },
        metrics: context && Number.isInteger(p.characterColor) && p.characterColor >= 0 &&
          p.characterColor < characters.getCharacterInfo(p.characterId).colors.length
          ? { costume: p.characterColor } : {}
      }))
    };
    game.conversions.setup(settings);
    if (extended && profiles) {
      for (const [i, player] of players.entries()) {
        const metrics = game.players[i].metrics;
        // Never put MMR or an earlier season into the placed rating series.
        profiles.lookup(player, info).then(user => {
          if (game?.draft !== draft || !draft.active) return;
          const current = user?.rankedNetplayProfile;
          const rating = current?.ratingOrdinal;
          if (Number.isInteger(current?.ratingUpdateCount) && current.ratingUpdateCount >= 5 && usableRating(rating))
            metrics.rating_ordinal = hundredths(rating);
          if (draft.supportsMetric("ranked_mmr") && usableRating(current?.mmr))
            metrics.ranked_mmr = hundredths(current.mmr);
          if (draft.supportsMetric("previous_rating") && draft.supportsMetric("previous_season_start")) {
            const previous = lastPlaced(user);
            const start = Date.parse(previous?.season?.startedAt);
            if (usableRating(previous?.ratingOrdinal) && start > 0 && start < Date.now()) {
              metrics.previous_rating = hundredths(previous.ratingOrdinal);
              metrics.previous_season_start = Math.floor(start / 1000);
            }
          }
        });
      }
    }
    return true;
  }

  function frame(input) {
    if (!game?.draft.active) return false;
    if (!input) {
      game.partial = true;
      game.next++;
      return true;
    }
    const number = input.frame;
    if (number < game.next) return true;
    if (number !== game.next) game.partial = true;
    game.next = number + 1;
    for (const { slot } of game.players) {
      const post = input.players[slot]?.post;
      if (!post || !Number.isInteger(post.stocksRemaining) || !Number.isFinite(post.percent)) {
        game.partial = true;
        return true;
      }
      if (!Number.isInteger(post.actionStateId)) game.partial = true;
    }
    if (!game.partial) {
      // Slippi's computers only need the preceding frame, not an entire replay.
      const previous = { [number - 1]: game.previous };
      try { game.conversions.processFrame(input, previous); }
      catch { game.partial = true; }
      try { if (game.extended) game.analysis?.frame(input, previous); }
      catch { game.analysis = null; }
      if (number >= Frames.FIRST_PLAYABLE) game.moves?.frame(input, game.previous);
      if (number >= Frames.FIRST_PLAYABLE) game.signatures?.frame(input, game.previous);
    }
    for (const player of game.players) {
      const { slot } = player;
      const { post } = input.players[slot];
      const { percent, stocksRemaining, actionStateId } = post;
      if (game.taunts && number >= Frames.FIRST_PLAYABLE) {
        player.metrics.taunts ??= 0;
        if (startsTaunt(post, game.previous?.players[slot]?.post)) taunt(game, player, input);
      }
      const prior = player.final;
      const stock = game.stocks.get(slot);
      if (prior && prior.stocks > stocksRemaining) {
        game.deaths.push({ slot, frame: number, percent: prior.percent,
          untouched: stock?.untouched && unassisted(post), start: stock?.start, animation: actionStateId });
        game.stocks.delete(slot);
      } else if (stock || !isDead(actionStateId)) {
        // Death animations can still carry the old stock's damage and attacker.
        // Start tracking the next stock on respawn, just as Slippi does.
        const active = stock ?? { start: number, untouched: true };
        if (!stock) game.stocks.set(slot, active);
        if (number >= Frames.FIRST_PLAYABLE && !unassisted(post)) active.untouched = false;
      }
      player.final = { stocks: stocksRemaining, percent };
    }
    game.previous = input;
    return true;
  }

  function end(evidence, last) {
    if (!game?.draft.active || !evidence || !Number.isInteger(last) || last < 1 ||
        game.previous?.frame !== last || game.next !== last + 1) return abort();
    const { players, draft, deaths, stageId, extended, byAerial } = game;
    let { partial } = game;
    const quit = evidence.gameEndMethod === GameEndMethod.NO_CONTEST;
    const quitSlot = evidence.lrasInitiatorIndex;
    if (quit) {
      // Only a recorded L+R+A+Start with an actual participant identifies a quitter.
      // A disconnect, missing ending or unfinished game cannot decide the outcome.
      if (partial || !players.some(p => p.slot === quitSlot) ||
          !draft.supportsMetric?.("rage_quits") || !draft.supportsMetric("opponent_quits")) return abort();
      const supported = draft.supportsMetric("quits_ahead");
      if (!supported || (elapsed(last) < 30000 && players.every(p => p.final.stocks === 4))) {
        const mode = game.mode;
        const local = game.localSlot;
        const signatures = game.signatures?.finish([], [], quitSlot, last);
        game = null;
        draft.complete({ durationMs: elapsed(last), mode: "singles",
          ...(signatures && { analysis: { signature_v1: signatures.rows, ...(byAerial && { l_cancels_v1: [] }) } }),
          ...(mode.slippi_mode != null && { metrics: mode }),
          dimensions: { stage: stageId, startingStocks: 4, timerSeconds: 480 },
          finish: { method: evidence.gameEndMethod, finalFrame: last, quitSlot },
          players: players.map(({ slot, identity, handle, dimensions, metrics }) => ({
            slot, identity, ...(handle && { handle }), dimensions, outcome: "no_contest", final: {},
            metrics: { ...(metrics.costume != null && { costume: metrics.costume }),
              ...(signatures && slot === local && { signature_coverage: signatures.coverage }),
              rage_quits: Number(slot === quitSlot), opponent_quits: Number(slot !== quitSlot) }
          })), pairs: [], events: [], partial: false });
        return;
      }
    }
    const won = quit ? players.find(p => p.slot !== quitSlot) : winner(players, evidence);
    if (!won) return abort();
    const events = [], metrics = game.mode;
    let pairs = [];
    for (const p of players) {
      p.outcome = p === won ? "win" : "loss";
      if (quit) Object.assign(p.metrics, { rage_quits: Number(p !== won), opponent_quits: Number(p === won),
        quits_ahead: Number(p !== won && ahead(p.final, won.final)) });
      p.metrics.stocks_lost = 4 - p.final.stocks;
      if (deaths.filter(d => d.slot === p.slot).length !== p.metrics.stocks_lost) partial = true;
    }
    let conversions;
    if (!partial) {
      try {
        conversions = game.conversions.fetch();
        if (!game.analysis) partial = true;
        else pairs = game.analysis.summarize(players, conversions, last);
      }
      catch { partial = true; }
    }
    if (!partial) {
      for (const death of deaths) {
        const ko = conversions.find(c => c.didKill && c.playerIndex === death.slot && c.endFrame === death.frame);
        const actor = ko?.lastHitBy ?? null;
        const kind = actor !== null ? "ko" : death.untouched && death.percent === 0 ? "sd" : "unknown";
        const details = {};
        if (death.start != null) details.start_ms = elapsed(death.start);
        if (death.animation >= 0 && death.animation <= 10) details.death_animation = death.animation;
        const move = ko?.moves.at(-1)?.moveId;
        if (Number.isInteger(move) && move > 0 && move <= 255) details.move_id = move;
        events.push({ atMs: elapsed(death.frame), kind, target: death.slot,
          actor, percent: hundredths(death.percent), ...(extended ? { details } : {}) });
      }
      for (const p of players) {
        const losses = events.filter(e => e.target === p.slot);
        if (losses.every(e => e.kind !== "unknown"))
          p.metrics.self_destructs = losses.filter(e => e.kind === "sd").length;
      }
      // Reserve room for every stock and the complete totals within the host's
      // 64 KiB limit, including unusually long games with hundreds of openings.
      const kinds = { "neutral-win": "neutral_win", "counter-attack": "counter_hit", trade: "trade" };
      for (const c of extended ? conversions.slice(0, 200) : []) {
        const details = { start_ms: elapsed(c.startFrame), start_percent: hundredths(c.startPercent),
          moves: c.moves.length, damage: hundredths(c.moves.reduce((sum, move) => sum + move.damage, 0)) };
        if (c.endFrame == null) details.unfinished = 1;
        events.push({ atMs: elapsed(c.endFrame ?? last), kind: kinds[c.openingType] ?? "opening",
          target: c.playerIndex, actor: c.lastHitBy, percent: hundredths(c.endPercent ?? c.currentPercent), details });
      }
      if (extended && conversions.length > 200) metrics.omitted_openings = conversions.length - 200;
      const omitted = appendTaunts(game.tauntLog, players, events);
      if (omitted) metrics.omitted_taunts = omitted;
      events.sort((a, b) => a.atMs - b.atMs || (a.kind === "taunt" && b.kind === "taunt" ? a.actor - b.actor : 0));
      events.forEach((e, seq) => { e.seq = seq; });
    } else {
      // Stock and player evidence must be complete to assign a forfeit.
      if (quit) return abort();
      for (const p of players) {
        p.metrics = Object.fromEntries(Object.entries(p.metrics).filter(([key]) =>
          ["stocks_lost", "costume", "rating_ordinal", "ranked_mmr", "previous_rating", "previous_season_start"].includes(key)));
      }
    }
    let analysis;
    if (!partial && draft.supportsMetric?.("rollback_frames")) {
      const local = players.find(p => p.slot === game.localSlot);
      Object.assign(local.metrics, rollbackMetrics(evidence.rollbacks, last - Frames.FIRST_PLAYABLE + 1));
    }
    if (!partial && game.moves) {
      // {} records that we checked an older replay lacking contact fields.
      // An empty measured game instead reports move_starts=0 and moves_v1=[].
      const rows = game.moves.finish();
      analysis = rows ? { moves_v1: rows } : {};
      if (rows) players.find(p => p.slot === game.localSlot).metrics.move_starts =
        rows.reduce((sum, row) => sum + row[2], 0);
    }
    if (!partial && game.signatures && analysis) {
      const signatures = game.signatures.finish(conversions, events, quit ? quitSlot : null, last, players,
        evidence.gameEndMethod === GameEndMethod.TIME);
      analysis.signature_v1 = signatures.rows;
      const local = players.find(p => p.slot === game.localSlot);
      local.metrics.signature_coverage = signatures.coverage;
      if (byAerial) analysis.l_cancels_v1 = game.analysis.cancelRows(local.metrics);
    }
    game = null;
    draft.complete({ durationMs: elapsed(last), mode: "singles", ...(analysis && { analysis }),
      dimensions: { stage: stageId, startingStocks: 4, timerSeconds: 480 },
      finish: { method: evidence.gameEndMethod, finalFrame: last, ...(quit && { quitSlot }) }, players, pairs, events, partial,
      ...(Object.keys(metrics).length && { metrics }) });
  }
  return { start, frame, end, abort };
}
