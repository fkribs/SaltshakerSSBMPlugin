// Named ESM imports let the plugin bundle just the Slippi analysis it needs.
// The sandbox has no Node require, file reader or second Dolphin connection.
import { ConversionComputer, Frames, GameMode, GameEndMethod } from "@slippi/slippi-js";

const code = value => String(value || "").trim().toUpperCase();
const hundredths = value => Math.round(value * 100) / 100;
const elapsed = frame => Math.max(0, Math.round((frame - Frames.FIRST_PLAYABLE) * 1000 / 60));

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

export function createStatsCollector(api, uid, connectCode) {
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
    game = {
      draft, stageId, next: Frames.FIRST, previous: null, partial: false,
      conversions: new ConversionComputer(), deaths: [], touched: new Set(),
      players: players.map(p => ({
        slot: p.playerIndex, identity: p.userId ? "uid:" + p.userId : "code:" + code(p.connectCode),
        dimensions: { character: p.characterId }, metrics: {}
      }))
    };
    game.conversions.setup(settings);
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
      // ConversionComputer only reads the preceding frame. Do not retain a replay.
      try { game.conversions.processFrame(input, { [number - 1]: game.previous }); }
      catch { game.partial = true; }
    }
    game.previous = input;
    for (const player of game.players) {
      const { slot } = player;
      const { percent, stocksRemaining, lastHitBy } = input.players[slot].post;
      const prior = player.final;
      if (!game.partial && prior && prior.stocks > stocksRemaining) {
        game.deaths.push({ slot, frame: number, percent: prior.percent, untouched: !game.touched.has(slot) });
        game.touched.delete(slot);
      }
      if (percent !== 0 || lastHitBy !== 255) game.touched.add(slot);
      player.final = { stocks: stocksRemaining, percent };
    }
    return true;
  }

  function end(evidence, last) {
    if (!game?.draft.active || !evidence || !Number.isInteger(last) || last < 1 ||
        game.previous?.frame !== last || game.next !== last + 1) return abort();
    const { players, draft, deaths, stageId } = game;
    let { partial } = game;
    const won = winner(players, evidence);
    if (!won) return abort();
    const events = [], pairs = [];
    for (const p of players) {
      p.outcome = p === won ? "win" : "loss";
      p.metrics.stocks_lost = 4 - p.final.stocks;
      if (deaths.filter(d => d.slot === p.slot).length !== p.metrics.stocks_lost) partial = true;
    }
    let conversions;
    if (!partial) {
      try { conversions = game.conversions.fetch(); }
      catch { partial = true; }
    }
    if (!partial) {
      for (const death of deaths) {
        const ko = conversions.find(c => c.didKill && c.playerIndex === death.slot && c.endFrame === death.frame);
        const actor = ko?.lastHitBy ?? null;
        const kind = actor !== null ? "ko" : death.untouched && death.percent === 0 ? "sd" : "unknown";
        events.push({ seq: events.length, atMs: elapsed(death.frame), kind, target: death.slot,
          actor, percent: hundredths(death.percent) });
      }
      for (const p of players) {
        const opponent = players.find(o => o !== p);
        const losses = events.filter(e => e.target === p.slot);
        if (losses.every(e => e.kind !== "unknown"))
          p.metrics.self_destructs = losses.filter(e => e.kind === "sd").length;
        let damage = 0;
        for (const conversion of conversions) {
          if (conversion.playerIndex !== opponent.slot) continue;
          for (const move of conversion.moves) if (move.playerIndex === p.slot) damage += move.damage;
        }
        pairs.push({ from: p.slot, to: opponent.slot, metrics: {
          damage_dealt: hundredths(damage), kos: events.filter(e => e.actor === p.slot).length
        } });
      }
    }
    game = null;
    draft.complete({ durationMs: elapsed(last), mode: "singles",
      dimensions: { stage: stageId, startingStocks: 4, timerSeconds: 480 },
      finish: { method: evidence.gameEndMethod, finalFrame: last }, players, pairs, events, partial });
  }
  return { start, frame, end, abort };
}
