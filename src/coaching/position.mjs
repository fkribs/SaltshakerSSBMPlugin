import { moveId } from "../move-analysis.mjs";
import { moves, closeAttempt, punishingMove } from "./attacks.mjs";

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

const onStage = (p, t, edge) => p.actionStateId >= 14 && t.actionStateId >= 14 &&
  distance(p) <= edge + 0.01 && distance(t) <= edge + 0.01 &&
  p.positionY >= -4 && t.positionY >= -4;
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
      // Freeze the comparison on the final roll frame. Do not attribute
      // later dashes, jumps beyond the ledge or knockback to this roll.
      current.after = onStage(u, v, edge) ? inside(u, v, edge) : null;
      current.direction = Math.abs(current.x) < 5 || Math.abs(dx) < 5 ? null :
        dx * current.x > 0 ? "outward" : "toward center";
    }
    if (current) {
      const age = current.end == null ? 0 : now - current.end;
      if (lost || won) current.contact = true;
      if (current.end != null && (current.contact || start || age >= 12)) {
        observe("rollHit", !!lost && !won, now);
        if (lost && !won) observe("rollPunish", lost === "hit" ? punishingMove(t, v) : null, now);
        observe("yourRoll", current.direction, now);
        if (current.before != null && current.after != null) {
          if (current.direction === "outward")
            observe("rollLoss", current.before === 1 && current.after === -1, now);
          if (current.direction === "toward center")
            observe("rollGain", !lost && current.before === -1 && current.after === 1, now);
        }
        current = null;
      }
    }
    if (start) current = { x: p.positionX, before: onStage(p, t, edge) ? inside(p, t, edge) : null };
    return position;
  };
}

const down = id => id === 183 || id === 184 || id === 191 || id === 192;

// Associate damage with the actual Slippi move ID. A shield contact,
// spacing aerial or trade is neither a clean hit nor a clean interruption.
export function trackAttacks(observe, edge) {
  let finisher;
  let downAt = -Infinity, attempt, rollX, followUntil = -Infinity, streak = 0, lastHit = -Infinity;
  return (p, u, t, v, now) => {
    if (p.stocksRemaining !== u.stocksRemaining || t.stocksRemaining !== v.stocksRemaining) {
      // Last observed hit, not a claim that recovery was impossible.
      if (t.stocksRemaining < v.stocksRemaining)
        observe("finisher", finisher && now - finisher.frame <= 120 ? finisher.move : null, now);
      finisher = null;
      streak = 0;
      downAt = -Infinity;
      attempt = rollX = null;
      followUntil = -Infinity;
      return;
    }
    const id = p.actionStateId, move = moveId(p);
    // A separate attack must start after the preceding hit. Exclude
    // multi-hit continuations, trades and any get-up already underway.
    if (t.percent > v.percent) {
      const credited = t.lastHitBy === p.playerIndex && p.lastAttackLanded === moveId(u) && moves.has(p.lastAttackLanded);
      finisher = credited ? { move: p.lastAttackLanded, frame: now } : null;
    } else if (t.isAirborne === false && t.actionStateId >= 14 && t.actionStateId <= 34) finisher = null;
    if (!down(v.actionStateId)) downAt = -Infinity;
    if ((t.actionStateId === 183 || t.actionStateId === 191) &&
        !down(v.actionStateId) && t.lastHitBy === p.playerIndex) downAt = now;
    if (roll(u.actionStateId) && id !== u.actionStateId) {
      const inward = Math.abs(rollX) >= 5 && (u.positionX - rollX) * Math.sign(rollX) <= -5;
      followUntil = inward ? now + 15 : -Infinity;
    }
    if (roll(id) && id !== u.actionStateId) rollX = p.positionX;
    if (p.percent > u.percent || contact(p, u, t) || now - lastHit > 240) streak = 0;
    if (contact(p, u, t) || roll(id) || id < 14 || id === 212 || id === 235) followUntil = -Infinity;
    if (attempt) {
      const hit = contact(t, v, p) === "hit" && p.lastAttackLanded === attempt.move;
      const interrupted = !!contact(p, u, t);
      // Treat shield impacts, clashes and incomplete hitlag data as
      // uncertain. Never label a blocked move as a miss.
      if (p.hitlagRemaining !== 0 || !Number.isFinite(t.shieldSize) || t.shieldSize < v.shieldSize ||
          t.percent > v.percent || id === 214) attempt.uncertain = true;
      if (edge && id === attempt.id && now - attempt.start >= 3 && closeAttempt(p, t, edge))
        attempt.close = true;
      if (hit || interrupted || move !== attempt.move) {
        const outcome = hit && !interrupted ? "hit" : interrupted && !hit ? "caught" : null;
        observe(attempt.topic, outcome, now);
        if (outcome === "hit") {
          if (now - downAt <= 30 && down(v.actionStateId) && attempt.start > lastHit)
            observe("techChase", true, now);
          lastHit = now;
          if (++streak >= 3 && streak <= 6) observe("streak", streak, now);
        }
        if (attempt.follow) observe("follow" + attempt.move, outcome === "hit", now);
        if (edge && (attempt.move === 6 || attempt.move >= 13) && (hit || interrupted || attempt.uncertain || attempt.close)) {
          const missed = !hit && !interrupted && !attempt.uncertain && attempt.close &&
            now - attempt.start >= 6 && (id < 75 || id > 91);
          observe("miss" + attempt.move, !!missed, now);
        }
        attempt = null;
      }
    }
    if (move != null && move !== moveId(u)) {
      if (moves.has(move)) {
        const topic = move === 6 ? "dashAttack" : move >= 13 ? "air" + (move + 52) : "normal" + move;
        attempt = { id, move, topic, follow: now <= followUntil, start: now, uncertain: p.hitlagRemaining !== 0 };
      }
      followUntil = -Infinity;
    }
  };
}
