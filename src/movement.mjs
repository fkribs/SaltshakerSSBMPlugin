// Melee internal fighter order (not CSS or Slippi external IDs). A first-frame
// aerial applies one frame of gravity before its launch speed is recorded.
const shortHopY = [1.4, 2.1, 1.9, 1.6, 1.5, 1.6, 1.5, 2.14, 1.5, 1.6, 1.4, 1.4, 1.7, 1.7,
  1.8, 1.05, 1.4, 1.4, 1.5, 1.6, 1.5, 1.4, 1.9, 1.7, 1.4, 2, 1.5];
const gravity = [.095, .23, .13, .11, .08, .13, .11, .12, .09, .08, .1, .1, .11, .066,
  .093, .064, .082, .069, .085, .073, .11, .095, .17, .11, .095, .13, .114];
const aerial = id => id >= 65 && id <= 69;
const tumble = id => id === 38 || (id >= 87 && id <= 91);
const knockedDown = (id, prior) => (id === 183 || id === 191) &&
  (tumble(prior) || (prior >= 239 && prior <= 243));

export function createMovement(add, peak) {
  let teeter = 0, tumbling = 0, free = 0, hop = false;
  let movement = true, jumps = true;

  function frame(p, u, t, v) {
    const id = p.actionStateId, prior = u.actionStateId;
    movement &&= typeof p.isAirborne === "boolean";
    if (!movement) return;
    if (id === 205 && prior !== 205) add(86);
    if (t.actionStateId === 205 && v.actionStateId !== 205) add(85);
    if (knockedDown(id, prior)) add(88);
    if (knockedDown(t.actionStateId, v.actionStateId)) add(87);

    if (id === 245 || id === 246) {
      if (!teeter) add(89);
      add(79);
      peak(83, ++teeter);
    } else teeter = 0;

    // Keep one sequence across launch -> DamageFall. Freeze frames count
    // toward neither timer and interrupt the post-hitstun streak.
    const airborne = p.isAirborne && tumble(id);
    if (!airborne) tumbling = 0;
    if (airborne && !p.hitlagRemaining) {
      if (!tumbling) add(82);
      peak(62, ++tumbling);
      add(80);
      if (!(p.stateFlags4 & 2)) {
        add(81);
        peak(84, ++free);
      } else free = 0;
    } else free = 0;

    jumps &&= Number.isInteger(p.stateFlags2) && Number.isInteger(p.lCancelStatus) &&
      Number.isFinite(p.selfInducedSpeeds?.y);
    if (!jumps) return;
    const jump = id === 25 || id === 26;
    if (prior === 24 && p.isAirborne && (jump || aerial(id))) {
      const c = p.internalCharacterId;
      if (shortHopY[c] == null) { jumps = false; return; }
      hop = Math.abs(p.selfInducedSpeeds.y - (shortHopY[c] - (jump ? 0 : gravity[c]))) < .005;
      if (hop) add(98);
    } else if (hop) {
      // Fast fall clears on landing. A matching landing animation and
      // L-cancel result exclude auto-cancels, interruptions and empty hops.
      if (!p.isAirborne && aerial(prior) && id === prior + 5 && (u.stateFlags2 & 8) &&
          (p.lCancelStatus === 1 || p.lCancelStatus === 2)) {
        add(96);
        if (p.lCancelStatus === 1) {
          add(97);
          add(91 + prior - 65);
        }
      }
      hop = p.isAirborne && (jump || (id >= 29 && id <= 31) || aerial(id));
    }
  }

  function finish(rows) {
    if (!movement) {
      rows.delete(62);
      for (let id = 79; id <= 89; ++id) rows.delete(id);
    }
    if (!movement || !jumps) for (let id = 91; id <= 98; ++id) rows.delete(id);
    return movement ? (jumps ? 48 : 16) : 0;
  }
  return { frame, finish };
}
