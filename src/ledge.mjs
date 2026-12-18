// Ground edges for the six standard Slippi stages. The origin of a
// hanging fighter moves during the catch animation, so using its X/Y as
// the ledge would bias detection toward particular characters.
// https://github.com/altf4/libmelee/blob/master/melee/stages.py
export const edges = new Map([[2, 63.35], [3, 87.75], [8, 56], [28, 77.27], [31, 68.4], [32, 85.57]]);
const cliff = id => id >= 252 && id <= 263;
const position = p => Number.isFinite(p.positionX) && Number.isFinite(p.positionY) &&
  typeof p.isAirborne === "boolean" && Number.isFinite(p.facingDirection);

// Slippi has no "would have grabbed" flag. Only flag a possible denial
// when the opponent passes close to an occupied edge on their way down
// and falls through the bottom without taking another hit or recovering.
export function createLedgePlay(stage, add) {
  const edge = edges.get(stage), height = stage === 8 ? -3.5 : 0;
  let available = edge != null, blocked = -Infinity, snap = false, side = 0, denial;
  function frame(p, u, t, v, now) {
    if (!available) return;
    if (!position(p) || !position(t) || !Number.isInteger(t.stateFlags4)) {
      available = false;
      return;
    }
    const me = p.actionStateId, them = t.actionStateId;
    const slash = t.internalCharacterId === 18 && them === 368;
    if (p.percent > u.percent || p.stocksRemaining !== u.stocksRemaining || t.percent > v.percent ||
        (!t.isAirborne && them > 10) || cliff(them)) {
      denial = null;
      blocked = -Infinity;
      snap = false;
    }
    if (slash && (me === 181 || (p.internalCharacterId === 14 && me === 344)) &&
        p.hitlagRemaining > u.hitlagRemaining && p.percent === u.percent &&
        Math.abs(Math.abs(p.positionX) - edge) < 5 && Math.abs(p.positionX - t.positionX) < 14) {
      blocked = now;
    }
    if (me === 252 && u.actionStateId !== 252) {
      side = Math.sign(p.positionX);
      snap = now - blocked <= 24;
      blocked = -Infinity;
    }
    if (!cliff(me)) side = 0;
    const x = t.positionX * side - edge, y = t.positionY - height;
    if (side && x >= -1 && x <= 9 && y >= -12 && y <= 1 && t.isAirborne &&
        t.facingDirection === -side && !t.hitlagRemaining && !(t.stateFlags4 & 2) &&
        ((them >= 27 && them <= 37) || them >= 341) && (t.positionY <= v.positionY || (snap && slash))) {
      denial = { at: now, marth: snap && t.internalCharacterId === 18 };
    }
    if (denial && (now - denial.at > 90 || t.positionY > height + 4 || t.positionX * Math.sign(v.positionX) < 0))
      denial = null;
    if (t.stocksRemaining < v.stocksRemaining) {
      if (them === 0 && denial) {
        add(156);
        if (denial.marth) add(157);
      }
      denial = null;
      blocked = -Infinity;
      snap = false;
    }
  }
  function finish(rows) {
    if (available) return 64;
    rows.delete(156);
    rows.delete(157);
    return 0;
  }
  return { frame, finish };
}
