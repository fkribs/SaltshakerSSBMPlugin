import { matchupProfile } from "./yoshi-fox.mjs";
import { trackOpponent } from "./attacks.mjs";
import { trackAttacks, trackPosition } from "./position.mjs";
import { Frames, GameMode, GameEndMethod } from "@slippi/slippi-js";
import { trackPressure } from "./sequences.mjs";
import { playerIdentity, localPlayer, slippiMode } from "../stats.mjs";
import { edges } from "../ledge.mjs";
import { trackPlayer, calm } from "./context.mjs";
import { createDetectors } from "./detectors.mjs";
import { createScheduler, defaults } from "./scheduler.mjs";

// Fail closed for unknown queues, stages and ambiguous local identities.
export function eligible(settings, identity) {
  const { players, gameMode, stageId, isTeams, matchInfo } = settings ?? {};
  const id = matchInfo?.matchId;
  if (typeof id !== "string" || ![2, 3].includes(slippiMode(id)) ||
      gameMode !== GameMode.ONLINE || isTeams !== false || !edges.has(stageId) ||
      !Array.isArray(players) || players.length !== 2 || players.some(p =>
        p?.type !== 0 || !Number.isInteger(p.characterId) || !Number.isInteger(p.playerIndex) ||
        p.playerIndex < 0 || p.playerIndex > 3) || players[0].playerIndex === players[1].playerIndex) return;
  const me = localPlayer(players, identity.uid, identity.connectCode);
  if (me) return [me.playerIndex, players.find(p => p !== me).playerIndex];
}

function valid(post, slot, now) {
  return post?.playerIndex === slot && post.frame === now && Number.isInteger(post.actionStateId) &&
    Number.isInteger(post.stocksRemaining) && Number.isFinite(post.percent) &&
    Number.isFinite(post.positionX) && Number.isFinite(post.positionY);
}

export function createCoach(identity, display, clear, config = defaults, report) {
  let game, memory;
  // Use eligible gameplay time so replay sessions and live games agree.
  const session = { elapsed: 0, lastCancel: -Infinity, lastGoodCancel: -Infinity };
  function abort() {
    memory = null;
    if (game) {
      game.schedule.finish(game.last, "aborted");
      clear();
    }
    game = null;
    return false;
  }
  function end(result, last) {
    if (!game || !game.key || last !== game.last || !game.completeStart ||
        ![GameEndMethod.GAME, GameEndMethod.TIME, GameEndMethod.RESOLVED].includes(result?.gameEndMethod))
      return abort();
    memory = { key: game.key, next: game.number + 1, samples: game.observe.snapshot(last) };
    game.schedule.finish(last, "game ended");
    clear();
    const recap = game.schedule.recap().map(item => {
      const seconds = Math.round((item.frame - Frames.FIRST_PLAYABLE) / 60);
      return { ...item, elapsed: Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") };
    });
    game = null;
    return recap;
  }
  function start(settings) {
    const previous = memory;
    abort();
    const slots = eligible(settings, identity);
    if (!slots) return false;
    const { matchId, gameNumber: number, tiebreakerNumber } = settings.matchInfo;
    const players = slots.map(slot => settings.players.find(p => p.playerIndex === slot));
    const key = Number.isInteger(number) && tiebreakerNumber === 0 &&
      players.every(p => p.userId || p.connectCode) &&
      JSON.stringify([matchId, ...players.map(p => [playerIdentity(p), p.characterId])]);
    const carried = key && previous?.key === key && previous.next === number ? previous.samples : undefined;
    const schedule = createScheduler(config, report, session);
    const profile = matchupProfile(players, edges.get(settings.stageId), schedule, config, Boolean(carried));
    const observe = createDetectors(profile ? {
      suppress: schedule.suppress,
      update: (topic, item, now) => schedule.update(topic, profile.contextualize(item), now)
    } : schedule, config, carried);
    // The profile separates floor and platform wakeups instead of pooling them.
    const other = profile ? (topic, value, now) => {
      if (topic !== "getUp") observe(topic, value, now);
    } : observe;
    game = { key, number, observe, profile, position: trackPosition(edges.get(settings.stageId), observe),
      opponent: trackOpponent(observe, profile?.absorbed), attacks: trackAttacks(observe, edges.get(settings.stageId)), pressure: trackPressure(observe), slots, edge: edges.get(settings.stageId), schedule, quiet: 0,
      mine: trackPlayer(true, observe), theirs: trackPlayer(false, other) };
    return true;
  }

  function frame(input) {
    if (!game) return false;
    const now = input?.frame;
    if (!Number.isInteger(now)) return abort();
    if (now < Frames.FIRST_PLAYABLE || now <= game.last) return true;
    if (game.last != null && now !== game.last + 1) return abort();
    const [local, opponent] = game.slots;
    const me = input.players?.[local]?.post, them = input.players?.[opponent]?.post;
    if (!valid(me, local, now) || !valid(them, opponent, now)) return abort();
    if (game.last == null) game.completeStart = now === Frames.FIRST_PLAYABLE;
    if (game.terminal || me.stocksRemaining <= 0 || them.stocksRemaining <= 0) {
      if (!game.terminal) {
        game.schedule.finish(now, "last stock lost");
        clear();
      }
      game.terminal = true;
      game.last = now;
      return true;
    }
    session.elapsed++;
    if (game.last != null) {
      game.opponent(me, game.me, them, game.them, now);
      game.position(me, game.me, them, game.them, now);
      game.attacks(me, game.me, them, game.them, now);
      game.pressure(me, game.me, them, game.them, now);
      game.mine(me, game.me, them, now);
      game.theirs(them, game.them, me, now);
      game.profile?.frame(me, game.me, them, game.them, now, input.items);
    }
    game.last = now;
    game.me = me;
    game.them = them;
    const gap = Math.abs(me.positionX - them.positionX);
    if (them.actionStateId >= 341) game.lastSpecial = now;
    const safe = calm(me, game.edge) && calm(them, game.edge) && gap > 24;
    game.quiet = safe ? game.quiet + 1 : 0;
    const respawn = me.actionStateId === 12 || me.actionStateId === 13 ||
      ((them.actionStateId === 12 || them.actionStateId === 13) && calm(me, game.edge));
    // Reject fast approaches even when both players briefly look idle.
    const closing = Math.max(0, (game.gap ?? gap) - gap);
    game.gap = gap;
    const jumping = me.actionStateId === 24 || them.actionStateId === 24;
    const quiet = now - (game.lastSpecial ?? -Infinity) >= 18 && (game.quiet >= config.quietFrames || (game.quiet >= 6 && gap >= 60)) &&
      gap - closing * 8 > (jumping || me.actionStateId === 42 || them.actionStateId === 42 ? 50 : 32);
    const plan = quiet && game.profile?.fallback(me, them, now);
    const tip = game.schedule.select(now, respawn, quiet, plan);
    if (tip) {
      game.profile?.selected(tip, them, now);
      display(tip, now, config.duration);
    }
    return true;
  }
  return { start, frame, abort, end };
}
