import { punishingMove } from "./attacks.mjs";
import { State } from "@slippi/slippi-js";

const aerial = id => id >= State.AERIAL_NAIR && id <= State.AERIAL_DAIR;
const captured = id => id >= 223 && id <= 232;
const guard = p => p.actionStateId >= 178 && p.actionStateId <= 182 ||
  p.internalCharacterId === 14 && p.actionStateId >= 341 && p.actionStateId <= 345;
const blocked = p => p.actionStateId === 181 || p.internalCharacterId === 14 && p.actionStateId === 344;
const damaged = (p, u, t) => p.percent > u.percent && p.lastHitBy === t.playerIndex &&
  (p.actionStateId >= 75 && p.actionStateId <= 91 || !!(p.stateFlags4 & 2));

// A drop can be a setup for another ledge catch. Wait for commitment
// before counting the exit. Never infer a follow-up after a long reset.
export function ledgeSequence(topic, observe) {
  const exits = ["stand", "stand", "attack", "attack", "roll", "roll", "jump", "jump"];
  let drop;
  return (p, prior, now) => {
    const id = p.actionStateId, was = prior.actionStateId;
    if (p.stocksRemaining !== prior.stocksRemaining) {
      drop = null;
      return;
    }
    if (id === 252 || id === 253) {
      drop = null;
      return;
    }
    if (was === 252 || was === 253) {
      if (id === 29) drop = { start: now, option: null };
      else observe(topic, exits[id - 254] ?? null, now);
    }
    if (!drop) return;
    const age = now - drop.start;
    if (age <= 45 && aerial(id)) drop.option = "aerial";
    if (p.isAirborne === false || p.percent > prior.percent || captured(id) || id <= 10 || age >= 90) {
      observe(topic, drop.option, now);
      drop = null;
    }
  };
}

// Require direct transitions and short windows. These measure outcomes,
// not intent, controller inputs or whether an escape was guaranteed.
export function trackPressure(observe) {
  let landing, jump, shield, lastPressure = -Infinity;
  function reset() {
    landing = jump = shield = null;
    lastPressure = -Infinity;
  }
  return (p, u, t, v, now) => {
    if (p.stocksRemaining !== u.stocksRemaining || t.stocksRemaining !== v.stocksRemaining ||
        p.actionStateId < 14 || t.actionStateId < 14) return reset();
    const id = p.actionStateId, was = u.actionStateId;
    const hit = damaged(p, u, t);
    const caught = captured(id) && !captured(was) && (t.actionStateId === 213 || t.actionStateId === 215);
    const contact = hit || caught;
    const landingLag = id === 42 || id === 43 || (id >= 70 && id <= 74);
    if (landing != null && (contact || !landingLag || now - landing > 30)) {
      observe("landingHit", contact && now - landing <= 30, now);
      if (contact && now - landing <= 30)
        observe("landingPunish", hit && t.percent === v.percent ? punishingMove(t, v) : null, now);
      landing = null;
    }
    if (landingLag && id !== was && u.isAirborne && !p.isAirborne) landing = now;

    // Only follow a close-range jump immediately after shield pressure or hitstun.
    if ((blocked(p) && p.hitlagRemaining > u.hitlagRemaining) ||
        ((u.stateFlags4 & 2) && !(p.stateFlags4 & 2) && u.lastHitBy === t.playerIndex)) lastPressure = now;
    if (id === 24 && was !== 24 && Math.abs(p.positionX - t.positionX) <= 32 &&
        ((guard(u) && now - lastPressure <= 30) || now - lastPressure <= 10)) jump = now;
    if (jump != null && (contact || now - jump >= 15 || !(id >= 24 && id <= 28))) {
      observe("jumpHit", hit, now);
      if (hit) observe("jumpPunish", t.percent === v.percent ? punishingMove(t, v) : null, now);
      jump = null;
    }

    // Simultaneous hitlag on the aerial and the shield excludes distant
    // projectiles. Merge multi-hit contacts until the defender leaves guard.
    if (aerial(id) && blocked(t) && t.hitlagRemaining > v.hitlagRemaining &&
        p.hitlagRemaining > u.hitlagRemaining && p.percent === u.percent &&
        Math.abs(p.positionX - t.positionX) < 35) {
      shield = now;
    }
    if (shield != null) {
      const direct = t.actionStateId === 213 && v.actionStateId === 212 && caught;
      if (now - shield > 36 || contact || (!guard(t) && t.actionStateId !== 212) ||
          (t.actionStateId === 212 && v.actionStateId !== 212 && !guard(v))) {
        observe("shieldGrab", direct && now - shield <= 36, now);
        shield = null;
      }
    }
  };
}
