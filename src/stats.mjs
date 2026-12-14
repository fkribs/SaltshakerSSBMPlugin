// Named ESM imports let the plugin bundle just the Slippi analysis it needs.
// The sandbox has no Node require, file reader or second Dolphin connection.
import { ConversionComputer, Frames, GameMode, GameEndMethod, isDead } from "@slippi/slippi-js";
import { createAnalysis } from "./match-analysis.mjs";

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
    const locals = players.filter(p => uid && p.userId ? uid === p.userId :
      code(connectCode) && code(connectCode) === code(p.connectCode));
    if (locals.length !== 1) return false;
    const local = locals[0];
    if (connectCode && local.connectCode && code(local.connectCode) !== code(connectCode)) return false;
    const gameKey = [info.matchId, info.gameNumber, info.tiebreakerNumber].join(":");
    const draft = api.stats.begin({ schemaVersion: 1, gameKey, localSlot: local.playerIndex });
    if (!draft) return false;
    // The original v1 server rejects additional fields. Keep the 1.5 report
    // format until the active portal advertises the expanded definitions.
    const extended = ["rating_ordinal", "openings", "input_frames", "omitted_openings"]
      .every(key => draft.supportsMetric?.(key));
    game = {
      draft, extended, stageId, next: Frames.FIRST, previous: null, partial: false,
      conversions: new ConversionComputer(), analysis: createAnalysis(settings, extended),
      deaths: [], stocks: new Map(),
      players: players.map(p => ({
        ...playerReference(p, local.playerIndex, draft.supportsPlayerHandles),
        dimensions: { character: p.characterId }, metrics: {}
      }))
    };
    game.conversions.setup(settings);
    if (extended && profiles) {
      for (const [i, player] of players.entries()) {
        const metrics = game.players[i].metrics;
        // Snapshot only a placed current-season profile. Never wait at game end,
        // carry an old season forward, or attach a late result to the next game.
        profiles.lookup(player, info).then(user => {
          if (game?.draft !== draft || !draft.active) return;
          const current = user?.rankedNetplayProfile;
          const rating = current?.ratingOrdinal;
          if (Number.isInteger(current?.ratingUpdateCount) && current.ratingUpdateCount >= 5 &&
              Number.isFinite(rating) && rating > 0 && rating <= 10000 && hundredths(rating) > 0)
            metrics.rating_ordinal = hundredths(rating);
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
    }
    game.previous = input;
    for (const player of game.players) {
      const { slot } = player;
      const { post } = input.players[slot];
      const { percent, stocksRemaining, actionStateId } = post;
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
    return true;
  }

  function end(evidence, last) {
    if (!game?.draft.active || !evidence || !Number.isInteger(last) || last < 1 ||
        game.previous?.frame !== last || game.next !== last + 1) return abort();
    const { players, draft, deaths, stageId, extended } = game;
    let { partial } = game;
    if (evidence.gameEndMethod === GameEndMethod.NO_CONTEST) {
      // Only a recorded L+R+A+Start with an actual participant identifies a quitter.
      // A disconnect, missing ending or unfinished game cannot decide the outcome.
      const quitSlot = evidence.lrasInitiatorIndex;
      if (partial || !players.some(p => p.slot === quitSlot) ||
          !draft.supportsMetric?.("rage_quits") || !draft.supportsMetric("opponent_quits")) return abort();
      game = null;
      draft.complete({ durationMs: elapsed(last), mode: "singles",
        dimensions: { stage: stageId, startingStocks: 4, timerSeconds: 480 },
        finish: { method: evidence.gameEndMethod, finalFrame: last, quitSlot },
        players: players.map(({ slot, identity, handle, dimensions }) => ({
          slot, identity, ...(handle && { handle }), dimensions, outcome: "no_contest", final: {},
          metrics: { rage_quits: Number(slot === quitSlot), opponent_quits: Number(slot !== quitSlot) }
        })), pairs: [], events: [], partial: false });
      return;
    }
    const won = winner(players, evidence);
    if (!won) return abort();
    const events = [];
    let pairs = [];
    for (const p of players) {
      p.outcome = p === won ? "win" : "loss";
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
      events.sort((a, b) => a.atMs - b.atMs);
      events.forEach((e, seq) => { e.seq = seq; });
    } else {
      // A partial game carries only final stock evidence and independent profile snapshots.
      for (const p of players) {
        const { stocks_lost, rating_ordinal } = p.metrics;
        p.metrics = { stocks_lost };
        if (rating_ordinal != null) p.metrics.rating_ordinal = rating_ordinal;
      }
    }
    game = null;
    draft.complete({ durationMs: elapsed(last), mode: "singles",
      dimensions: { stage: stageId, startingStocks: 4, timerSeconds: 480 },
      finish: { method: evidence.gameEndMethod, finalFrame: last }, players, pairs, events, partial,
      ...(extended && conversions?.length > 200 && !partial ? { metrics: { omitted_openings: conversions.length - 200 } } : {}) });
  }
  return { start, frame, end, abort };
}
