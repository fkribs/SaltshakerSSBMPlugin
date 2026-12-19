import { closeAttempt, punishingMove } from "./attacks.mjs";

// Positive = local player closer to the stage midpoint. A dead band
// avoids calling small spacing differences "control".
const distance = p => Math.abs(p.positionX);
export function inside(p, t, edge) {
  const delta = distance(t) - distance(p);
  return delta > edge * 0.1 ? 1 : delta < -edge * 0.1 ? -1 : 0;
}

// Proxy for open play, not a claim that both players are actionable.
// Include ordinary attacks and jumps, but exclude recovery and forced states.
export function openPlay(p, edge) {
  const id = p.actionStateId;
  return p.stocksRemaining > 0 && distance(p) < edge && p.positionY >= -4 && p.positionY <= 40 &&
    p.hurtboxCollisionState === 0 && Number.isInteger(p.stateFlags4) && !(p.stateFlags4 & 2) &&
    !p.hitlagRemaining && id >= 14 && !(id >= 35 && id <= 38) && !(id >= 75 && id <= 91) &&
    id !== 181 && !(id >= 183 && id <= 204) && !(id >= 212 && id <= 236) &&
    !(id >= 239 && id <= 243) && !(id >= 252 && id <= 263) &&
    !(p.internalCharacterId === 14 && id === 344);
}

const roll = id => id === 233 || id === 234;
const held = id => id >= 223 && id <= 232;
export function contact(p, u, t) {
  if (held(p.actionStateId) && !held(u.actionStateId) &&
      (t.actionStateId === 213 || t.actionStateId === 215)) return "grab";
  if (p.percent > u.percent && p.lastHitBy === t.playerIndex) return "hit";
}

// Emit one observation per second of qualifying frames. A long interruption
// must not stitch together fragments of unrelated neutral exchanges.
export function trackPosition(edge, observe) {
  let lastContact = -Infinity, lastSample = -Infinity, count = 0, mine = 0, theirs = 0;
  let current;
  return function frame(p, u, t, v, now) {
    if (p.stocksRemaining !== u.stocksRemaining || t.stocksRemaining !== v.stocksRemaining) {
      current = null;
      count = mine = theirs = 0;
      lastContact = now;
      return;
    }
    const lost = contact(p, u, t), won = contact(t, v, p);
    if (lost || won) lastContact = now;
    let position;
    if (now - lastContact > 45 && openPlay(p, edge) && openPlay(t, edge)) {
      if (now - lastSample > 300) count = mine = theirs = 0;
      lastSample = now;
      position = inside(p, t, edge);
      if (position > 0) mine++;
      if (position < 0) theirs++;
      if (++count === 60) {
        observe("center", mine >= 36 ? 1 : theirs >= 36 ? -1 : 0, now);
        count = mine = theirs = 0;
      }
    }

    // Follow the first exchange only. A second roll supersedes the first
    // even on a direct forward -> backward transition.
    const id = p.actionStateId;
    const start = roll(id) && id !== u.actionStateId;
    if (current && current.end == null && id !== u.actionStateId) {
      current.end = now;
      const dx = u.positionX - current.x;
      current.direction = Math.abs(current.x) < 5 || Math.abs(dx) < 5 ? null :
        dx * current.x > 0 ? "outward" : "toward center";
    }
    if (current) {
      const age = current.end == null ? 0 : now - current.end;
      if (lost || won) current.contact = true;
      if (current.end != null && !current.resolved && (current.contact || start || age >= 12)) {
        observe("rollHit", !!lost && !won, now);
        if (lost && !won) observe("rollPunish", lost === "hit" ? punishingMove(t, v) : null, now);
        observe("yourRoll", current.direction, now);
        current.resolved = true;
      }
      if (current.end != null && (start || age >= 30)) {
        if (current.direction === "outward") {
          // Count all outward rolls in the denominator. Exclude knockback,
          // potential edgeguards and stock transitions from the numerator.
          observe("rollOutside", !start && !current.contact && current.onStage &&
            t.actionStateId >= 14 && distance(t) < edge && p.isAirborne === true &&
            distance(p) > edge, now);
        }
        current = null;
      }
    }
    if (start) current = { x: p.positionX, onStage: t.actionStateId >= 14 && distance(t) < edge };
    return position;
  };
}

const aerial = id => id >= 65 && id <= 69;
// Associate damage with the actual Slippi move ID. A shield contact,
// spacing aerial or trade is neither a clean hit nor a clean interruption.
export function trackAttacks(observe, edge) {
  let attempt;
  return (p, u, t, v, now) => {
    if (p.stocksRemaining !== u.stocksRemaining || t.stocksRemaining !== v.stocksRemaining) {
      attempt = null;
      return;
    }
    const id = p.actionStateId;
    if (attempt) {
      const hit = contact(t, v, p) === "hit" && p.lastAttackLanded === attempt.move;
      const interrupted = !!contact(p, u, t);
      // Treat shield impacts, clashes and incomplete hitlag data as
      // uncertain. Never label a blocked move as a miss.
      if (p.hitlagRemaining !== 0 || !Number.isFinite(t.shieldSize) || t.shieldSize < v.shieldSize ||
          t.percent > v.percent || id === 214) attempt.uncertain = true;
      if (edge && id === attempt.id && now - attempt.start >= 3 && closeAttempt(p, t, edge))
        attempt.close = true;
      if (hit || interrupted || id !== attempt.id) {
        const outcome = hit && !interrupted ? "hit" : interrupted && !hit ? "caught" : null;
        observe(attempt.id === 50 ? "dashAttack" : "air" + attempt.id, outcome, now);
        if (edge && (hit || interrupted || attempt.uncertain || attempt.close)) {
          const missed = !hit && !interrupted && !attempt.uncertain && attempt.close &&
            now - attempt.start >= 6 && (id < 75 || id > 91);
          observe("miss" + attempt.move, !!missed, now);
        }
        attempt = null;
      }
    }
    if ((aerial(id) || id === 50) && id !== u.actionStateId)
      attempt = { id, move: id === 50 ? 6 : id - 52, start: now, uncertain: p.hitlagRemaining !== 0 };
  };
}
