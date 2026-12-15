import { Frames, isDead } from "@slippi/slippi-js";
import { projectiles } from "./projectiles.mjs";
import { moveId } from "./move-analysis.mjs";
import { trackStocks } from "./stock-feats.mjs";
import { defense } from "./defense.mjs";
import { createMovement } from "./movement.mjs";
import { createLedgePlay } from "./ledge.mjs";

// A row holds an action, its total (or best run), a playable-frame offset
// and optional context. IDs are stable in the signature_v1 table. Never
// submit player names, per-frame inputs or unbounded item histories.
const external = [8, 2, 0, 1, 4, 5, 6, 19, 11, 12, 14, 14, 13, 16, 17, 15, 10, 7, 9, 18, 21, 22, 20, 24, 3, 25, 23];
const inRange = (x, low, high) => x >= low && x <= high;
const shine = id => id === 360 || id === 365;
const judge = id => inRange(id, 355, 372);
const milk = id => id === 342 || id === 343 || id === 264 || id === 265;
const complete = p => Number.isInteger(p?.actionStateId) && Number.isFinite(p.actionStateCounter) &&
  Number.isInteger(p.lastHitBy) && Number.isInteger(p.lastAttackLanded) && Number.isFinite(p.hitlagRemaining);

export function createSignatures(settings, slot) {
  const c = settings.players.find(p => p.playerIndex === slot).characterId;
  const other = settings.players.find(p => p.playerIndex !== slot).playerIndex;
  const [major, minor] = (settings.slpVersion || "").split(".").map(Number);
  let coverage = major > 3 || (major === 3 && minor >= 6) ? 3 : 1;
  let at = 0;
  const rows = new Map();
  function add(id, n = 1) {
    const row = rows.get(id) ?? [id, 0, at, 0];
    row[1] += n;
    rows.set(id, row);
  }
  function peak(id, n, detail = 0) {
    const r = rows.get(id);
    if (!r || n > r[1] || (n === r[1] && detail > r[3])) rows.set(id, [id, n, at, detail]);
  }

  let last, previousHit, exitHit, shieldGrab, shineAt, chain = 0, jumped = false;
  let hits = 0, damage = 0, swings = 0, startedGuard = -100;
  const lastStockHits = new Map();
  const streak = { 8: 9, 11: 12, 14: 15 };
  function impact(id, order, amount = 1) {
    add(id, amount);
    const run = streak[id] && previousHit?.id === id && previousHit.order + 1 === order &&
      at - previousHit.at <= 240 ? previousHit.run + 1 : 1;
    if (streak[id]) peak(streak[id], run);
    last = exitHit = { id, at, order, run };
  }
  const trackItems = projectiles(c, slot, add, impact);
  const guardPlay = defense(c, slot, other, add, peak);
  const movement = createMovement(add, peak);
  const ledge = createLedgePlay(settings.stageId, add);
  let hasFlags = true;
  const stocks = trackStocks(slot, other, (id, frame) => {
    at = frame - Frames.FIRST_PLAYABLE;
    add(id);
  });
  let glance;

  function frame(input, prev) {
    if (!coverage) return;
    const p = input.players[slot].post, t = input.players[other].post;
    const u = prev?.players[slot]?.post, v = prev?.players[other]?.post;
    if (!complete(p) || !complete(t) || !complete(u) || !complete(v)) { coverage = 0; return; }
    at = input.frame - Frames.FIRST_PLAYABLE;
    if (!at && !Array.isArray(input.items)) coverage &= ~2;
    const id = p.actionStateId, prior = u.actionStateId, move = p.lastAttackLanded;
    const change = id !== prior;
    const start = change || p.actionStateCounter < u.actionStateCounter;
    const dealt = t.percent > v.percent && t.lastHitBy === slot;
    const took = p.percent > u.percent;
    const delta = Math.round((t.percent - v.percent) * 100);
    const contact = dealt && p.hitlagRemaining > u.hitlagRemaining;
    stocks.frame(p, u, t, v, input.frame);
    movement.frame(p, u, t, v);
    ledge.frame(p, u, t, v, input.frame);
    hasFlags &&= Number.isInteger(p.stateFlags4) && Number.isInteger(t.stateFlags4);
    guardPlay(input, prev, p, u, t, v);
    // A mutual rebound is the observable subset of clanks. Count entry
    // once, never the following recoil animation or a unilateral rebound.
    if (id === 237 && prior !== 237 && t.actionStateId === 237 && v.actionStateId !== 237 &&
        p.percent === u.percent && t.percent === v.percent) add(67);

    // Slippi has no glancing-blow flag. Require defender-only hitlag,
    // unchanged defender animation, then delayed damage on release. The
    // attacker ID can clear on release, so check it at initial contact.
    if (p.hitlagRemaining || took || t.actionStateId !== v.actionStateId || c === 14 ||
        input.items?.length || prev.items?.length || !(coverage & 2)) glance = null;
    else {
      if (t.hitlagRemaining > 0 && !v.hitlagRemaining && t.lastHitBy === slot && t.percent === v.percent) {
        const attack = moveId(p) ?? ((c === 2 || c === 20) && shine(id) ? 21 : null);
        glance = attack ? { at, attack } : null;
      }
      if (glance && !t.hitlagRemaining && v.hitlagRemaining === 1 && at - glance.at <= 30 &&
          move === glance.attack && delta > 0 && delta <= 1500) add(68);
      if (!t.hitlagRemaining || delta !== 0) glance = null;
    }
    if (t.stocksRemaining < v.stocksRemaining) {
      if (last && at - last.at <= 180) lastStockHits.set(input.frame, last);
      last = null;
    }
    if (p.stocksRemaining < u.stocksRemaining || t.stocksRemaining < v.stocksRemaining) {
      previousHit = null;
      if (p.stocksRemaining < u.stocksRemaining) swings = 0;
    } else previousHit = took ? null : last;
    if (took || t.percent > v.percent) exitHit = null;
    if (t.percent > v.percent || took) last = null;
    if (start) hits = damage = 0;

    const guard = x => inRange(x, 178, 182) || (c === 17 && inRange(x, 341, 345));
    if (change && id === 212) {
      shieldGrab = guard(prior);
      if (shieldGrab) add(58);
    }
    if (shieldGrab && id !== 212) {
      if (id === 213 && inRange(t.actionStateId, 223, 232)) add(1);
      shieldGrab = false;
    }
    if (coverage & 2) trackItems(input.items, p, u, t, dealt, delta);

    if (c === 21 && milk(id) && (!milk(prior) || (!change && start))) add(3);
    if (c === 17) {
      if (t.actionStateId === 277 && v.actionStateId === 276 && (id === 349 || id === 354)) impact(5);
      if (change && (id === 341 || id === 345)) startedGuard = at;
      // A candidate only. Slippi doesn't expose a confirmed Yoshi parry.
      if ((id === 341 || id === 345) && at - startedGuard <= 5 && !took && t.hitlagRemaining > v.hitlagRemaining &&
          p.shieldSize === u.shieldSize && p.hitlagRemaining === 0 && t.percent === v.percent) {
        add(6);
        startedGuard = -100;
      }
    }
    if ((c === 17 && id === 69 && move === 17 || c === 12 && id === 64 && move === 12) && contact) {
      const yoshi = c === 17;
      if (!hits) impact(yoshi ? 31 : 33);
      else exitHit = last = { id: yoshi ? 31 : 33, at, run: 1 };
      damage += delta;
      add(yoshi ? 50 : 51, delta);
      peak(yoshi ? 32 : 34, ++hits, damage);
    }

    if (c === 2 || c === 20) {
      if (inRange(id, 24, 28)) jumped = true;
      else if (!inRange(id, 360, 369)) shineAt = null;
      if (shine(id) && !shine(prior)) {
        add(19);
        chain = shineAt != null && jumped && at - shineAt <= 24 ? chain + 1 : 1;
        if (chain === 2) add(22);
        if (chain >= 2) peak(21, chain);
        shineAt = at;
        jumped = false;
      }
      if (contact && shine(id) && move === 21) {
        impact(20);
        last.airborne = v.isAirborne === true;
      }
    }
    if (c === 9) {
      if (start && inRange(id, 58, 62)) add(61);
      if ((id === 370 || id === 372) && prior !== 370 && prior !== 372) add(78);
      if (contact && move === 10 && inRange(id, 58, 62)) impact(24);
      if (contact && move === 21 && (id === 370 || id === 372)) impact(25);
    }
    if (c === 0) {
      if (id === 347 || id === 348) {
        if (prior !== 347 && prior !== 348) add(59);
        if (contact && move === 18) impact(26);
      }
      if (contact && id === 69 && move === 17) impact(28);
      if (contact && id === 66 && move === 14 && p.actionStateCounter <= 16) {
        impact(29);
        if (previousHit?.id === 28 && at - previousHit.at <= 90) {
          knees.set(input.frame, previousHit.at + Frames.FIRST_PLAYABLE);
        }
      }
    }
    if (c === 15 && inRange(id, 369, 372)) {
      if (!inRange(prior, 369, 372)) add(60);
      if (contact && move === 21) impact(27);
    }
    if (c === 1) {
      if ((id === 370 || id === 375) && !change && start) swings = Math.min(9, swings + 1);
      const punch = x => x === 372 || x === 377 || x === 373 || x === 378;
      if (punch(id)) {
        const full = id === 373 || id === 378;
        if (!punch(prior)) {
          add(35);
          if (full) add(52);
          add(180 + (full ? 10 : swings));
          swings = 0;
        }
        if (contact && move === 18) {
          impact(36);
          if (full) add(37);
        }
      }
    }
    if (c === 7) {
      if (change && [347, 348, 353, 354].includes(id)) {
        add(39);
        if (id === 348 || id === 354) add(38);
      }
      if (contact && (id === 264 || id === 265)) impact(4);
    }
    if (c === 3 && judge(id)) {
      if (!judge(prior)) {
        add(56);
        add(121 + (id - 355) % 9);
      }
      if (contact && move === 19 && hits === 0) {
        hits++;
        impact(57);
      }
    }
    if (c === 4 && (id === 367 || id === 378) && dealt && move === 18 &&
        (t.actionStateId === 292 || v.actionStateId === 289 || t.actionStateId === 291)) {
      const swallowed = external[t.internalCharacterId];
      if (swallowed != null) impact(130 + swallowed);
    }
    if (c === 14) {
      // The follower can be either climber. Use the internal ID, not the port.
      const follower = input.followers?.[slot]?.post;
      if (follower) coverage |= 4;
      for (const [x, before] of [[p, u], [follower, prev.followers?.[slot]?.post]]) {
        if (x && before && isDead(x.actionStateId) && !isDead(before.actionStateId)) {
          if (x.internalCharacterId === 11) add(44);
          if (x.internalCharacterId === 10) add(45);
        }
      }
    }
    if (c === 24 && took && !p.hitlagRemaining && !t.hitlagRemaining &&
        ([62, 63, 64, 66, 69, 74, 217, 219].includes(id) || inRange(id, 341, 366))) {
      // A lower bound. Skip trades and unrelated damage during hitstun.
      const amount = Math.round(p.percent - u.percent);
      if (inRange(amount, 1, 4) && Math.abs(p.percent - u.percent - amount) < .001) add(46, amount);
    }
    if ((c === 8 || c === 22) && dealt && move === 19 && (id === 345 || id === 346)) impact(54);
    if (c === 10 && dealt && move === 19 && (id === 351 || id === 352)) impact(55);
    if (took) exitHit = last = null;
  }

  const knees = new Map();
  function finish(conversions, events, quitSlot, finalFrame, players, timeout = false) {
    if (!coverage) return { rows: [], coverage: 0 };
    coverage |= movement.finish(rows) | ledge.finish(rows);
    if (hasFlags) coverage |= 8;
    else for (const id of [69, 71, 72, 77, 81, 84]) rows.delete(id);
    for (const combo of conversions) {
      if (combo.lastHitBy !== slot || combo.playerIndex !== other) continue;
      const moves = combo.moves;
      for (let i = 1; i < moves.length; i++) {
        const knee = moves[i], stomp = moves[i - 1];
        if (c === 0 && knee.moveId === 14 && stomp.moveId === 17 && knees.get(knee.frame) === stomp.frame) {
          at = knee.frame - Frames.FIRST_PLAYABLE;
          add(30);
        }
      }
      if (!combo.didKill) continue;
      at = combo.endFrame - Frames.FIRST_PLAYABLE;
      const move = moves.at(-1)?.moveId;
      if (c === 7 && move === 20) add(40);
      if (c === 23 && move === 20) add(41);
    }
    for (const [frame, hit] of lastStockHits) {
      at = frame - Frames.FIRST_PLAYABLE;
      if (hit.id === 54) add(42);
      if (hit.id === 55 && settings.stageId === 31) add(43);
      if (c === 2 && hit.id === 20 && hit.airborne && events.some(e => e.kind === "ko" && e.actor === slot &&
          e.details?.death_animation === 0 && e.details.move_id === 21 && e.atMs === Math.round(at * 1000 / 60))) add(23);
    }
    if (players) stocks.finish(players, events, finalFrame, quitSlot != null || timeout);
    if (quitSlot === other && exitHit && finalFrame - Frames.FIRST_PLAYABLE - exitHit.at <= 180)
      rows.set(90, [90, exitHit.id, exitHit.at, exitHit.run]);
    if (quitSlot === slot && exitHit?.id === 27 && finalFrame - Frames.FIRST_PLAYABLE - exitHit.at <= 180 &&
        players?.find(p => p.slot === slot)?.metrics?.quits_ahead === 1)
      rows.set(99, [99, 1, exitHit.at, 0]);
    return { rows: [...rows.values()].sort((a, b) => a[0] - b[0]), coverage };
  }
  return { frame, finish };
}
