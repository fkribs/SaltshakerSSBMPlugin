import { moveId } from "../move-analysis.mjs";

// Standard dash attack, tilts, smashes and aerials, keyed by Slippi move ID.
// Exclude jabs, throws and specials with ambiguous animation chains.
export const moves = new Map([
  [6, "dash attack"], [7, "forward tilt"], [8, "up tilt"], [9, "down tilt"],
  [10, "forward smash"], [11, "up smash"], [12, "down smash"],
  [13, "nair"], [14, "fair"], [15, "bair"], [16, "up air"], [17, "down air"]
]);

// A trade may end the attack on the contact frame. Require both the
// previous animation and the credited move, not a stale lastAttackLanded.
export function punishingMove(t, v) {
  const move = moveId(v);
  return moves.has(move) && move === t.lastAttackLanded ? move : null;
}

export function trackOpponent(observe, absorbed) {
  let active;
  return (p, u, t, v, now) => {
    if (p.stocksRemaining !== u.stocksRemaining || t.stocksRemaining !== v.stocksRemaining) {
      active = null;
      return;
    }
    const move = moveId(t);
    if (active) {
      const hit = p.percent > u.percent && p.lastHitBy === t.playerIndex &&
        t.lastAttackLanded === active.move && p.hitlagRemaining > u.hitlagRemaining;
      if (hit || move !== active.move) {
        // An armored contact with no hitstun is not evidence of a clean
        // opening for Fox. Keep it out of both sides of the fraction.
        if (!hit || !absorbed?.(p, u)) observe("threat" + active.move, hit, now);
        active = null;
      }
    }
    // Group angle changes, multi-hit moves and smash charge frames.
    if (moves.has(move) && move !== moveId(v)) active = { move };
  };
}

// A proximity check filters distant spacing attempts. It cannot tell
// whether an attack was intended to hit, or whether a hitbox was active.
export function closeAttempt(p, t, edge) {
  return Math.abs(p.positionX) < edge && Math.abs(t.positionX) < edge &&
    t.hurtboxCollisionState === 0 && t.actionStateId >= 14 &&
    (p.positionX - t.positionX) ** 2 + (p.positionY - t.positionY) ** 2 <= 30 ** 2;
}
