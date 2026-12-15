import { State, isGrabbed, isCommandGrabbed, isDamaged, isDead } from "@slippi/slippi-js";

const special = new Map([[State.GNW_JAB1, 2], [State.GNW_JABM, 5], [State.GNW_DTILT, 9],
  [State.GNW_FSMASH, 10], [State.GNW_NAIR, 13], [State.GNW_BAIR, 15], [State.GNW_UAIR, 16]]);

export function moveId({ actionStateId: id, internalCharacterId: character }) {
  if (id >= State.ATTACK_JAB1 && id <= State.ATTACK_JABM) return id - State.ATTACK_JAB1 + 2;
  if (id === State.ATTACK_DASH) return 6;
  if (id >= State.ATTACK_FTILT_START && id <= State.ATTACK_FTILT_END) return 7;
  if (id === State.ATTACK_UTILT || id === State.ATTACK_DTILT) return id - State.ATTACK_UTILT + 8;
  if (id >= State.ATTACK_FSMASH_START && id <= State.ATTACK_FSMASH_END) return 10;
  if (id >= State.ATTACK_USMASH && id <= State.AERIAL_DAIR) return id - State.ATTACK_USMASH + 11;
  if (character === 0x18) return special.get(id);
  if (character === 0x09 && id >= State.PEACH_FSMASH1 && id <= State.PEACH_FSMASH3) return 10;
}

export function outcome(a) {
  if (a.damageEvents) return "damage";
  if (a.shield) return "likelyShield";
  // 47 is the rapid-jab start. Its later looping animation isn't an
  // independently measurable attack using this simple state mapping.
  if (a.move === 5 || a.sameIdOnRestart || a.ambiguous || !a.end) return "uncertain";
  const state = a.end.actionStateId;
  if (isDamaged(state) || isDead(state) || isGrabbed(state) || isCommandGrabbed(state)) return "interrupted";
  // Aerial landing and landing-lag states can cut an attack short.
  if (a.move >= 13 && (state === 42 || state === 43 || (state >= 70 && state <= 74))) return "landing";
  return "noContactSeen";
}

// One reporter, up to 16 attack types × 3 score positions. Only the totals
// leave the plugin. A start can have several hits but only one outcome.
const columns = { damage: 3, likelyShield: 4, interrupted: 5, landing: 6, uncertain: 7 };
const hasContactFields = p => Number.isFinite(p?.hitlagRemaining) && Number.isFinite(p.shieldSize) &&
  Number.isInteger(p.lastHitBy) && Number.isInteger(p.actionStateId) && Number.isFinite(p.percent);

export function createMoveAnalysis(slot, other) {
  const rows = new Map(), windows = [];
  let active, unavailable = false;

  function close(end, number) {
    if (!active || (active.move === 6 && end?.actionStateId === State.DASH_GRAB)) return;
    const { move, position } = active;
    const key = move * 3 + position;
    // Move ID, lead, starts, damage, likely shield, interruption, landing,
    // uncertain, complete 30-frame windows after no contact, hit in window.
    const row = rows.get(key) ?? [move, position, 0, 0, 0, 0, 0, 0, 0, 0];
    rows.set(key, row);
    row[2]++;
    active.end = end;
    const result = outcome(active);
    if (result === "noContactSeen") windows.push({ row, last: number + 29, hit: false });
    else row[columns[result]]++;
  }

  function frame(input, previous) {
    if (unavailable) return;
    const p = input.players[slot].post, t = input.players[other].post;
    const prev = previous?.players[slot]?.post, prevT = previous?.players[other]?.post;
    if (!hasContactFields(p) || !hasContactFields(t) || !hasContactFields(prev) || !hasContactFields(prevT) ||
        !Number.isInteger(p.internalCharacterId) || !Number.isInteger(p.lastAttackLanded) ||
        !Number.isFinite(p.actionStateCounter) || !Number.isFinite(prev.actionStateCounter)) {
      unavailable = true;
      return;
    }
    const tookDamage = p.percent > prev.percent;
    const hit = t.percent > prevT.percent && t.lastHitBy === slot;
    const targetHitlag = t.hitlagRemaining > prevT.hitlagRemaining;
    const restart = p.actionStateId === prev.actionStateId && p.actionStateCounter < prev.actionStateCounter;
    if (p.actionStateId !== prev.actionStateId || restart) {
      // A trade can force the attacker out of their animation on the hit frame.
      if (active && hit && tookDamage && targetHitlag && p.lastAttackLanded === active.move)
        active.damageEvents = 1;
      // Counter resets count as starts in Slippi. Without instance IDs, we
      // cannot tell whether the same underlying attack continued across one.
      if (active && restart) active.ambiguous = true;
      close(p, input.frame);
      const move = moveId(p);
      const position = Math.sign(p.stocksRemaining - t.stocksRemaining ||
        Math.trunc(t.percent) - Math.trunc(p.percent));
      active = move ? { move, position, ambiguous: restart } : null;
    }
    if (active) {
      const hitlag = p.hitlagRemaining > prev.hitlagRemaining;
      if (hit && p.lastAttackLanded === active.move && hitlag) active.damageEvents = 1;
      const guard = t.actionStateId >= State.GUARD_START && t.actionStateId <= State.GUARD_END;
      if (guard && hitlag && targetHitlag && (t.actionStateId === 181 || t.shieldSize < prevT.shieldSize))
        active.shield = true;
      else if (hitlag || t.percent > prevT.percent) active.ambiguous = true;
    }
    // Count only fully observed windows, including the animation exit frame.
    if (tookDamage && p.lastHitBy === other) for (const w of windows) w.hit = true;
    while (windows.length && windows[0].last <= input.frame) {
      const w = windows.shift();
      w.row[8]++;
      if (w.hit) w.row[9]++;
    }
  }

  return { frame, finish() {
    if (unavailable) return null;
    close(null);
    active = null;
    return [...rows.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  } };
}
