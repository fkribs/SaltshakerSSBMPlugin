import { ledgeSequence } from "./sequences.mjs";
import { State } from "@slippi/slippi-js";
import { landingAerial } from "../match-analysis.mjs";

const roll = id => id === State.ROLL_FORWARD || id === State.ROLL_BACKWARD;
const tech = id => id >= State.NEUTRAL_TECH && id <= State.BACKWARD_TECH;
const grab = id => id === State.GRAB || id === State.DASH_GRAB;
const rises = ["stand", "attack", "roll", "roll"];

// Use actual travel, since facing can flip during a roll. Center starts,
// interrupted moves and ambiguous exits still count against a pattern.
function direction(start, end) {
  if (Math.abs(start) < 5 || Math.abs(end - start) < 5) return null;
  return (end - start) * start < 0 ? "toward center" : "outward";
}

export function trackPlayer(local, observe) {
  const prefix = local ? "your" : "their";
  const ledge = ledgeSequence(prefix + "Ledge", observe);
  let travel;
  return function frame(p, prior, other, now) {
    ledge(p, prior, now);
    const id = p.actionStateId, was = prior.actionStateId;
    if (p.stocksRemaining !== prior.stocksRemaining) {
      travel = null;
      return;
    }
    if (id === was) return;

    if (travel) {
      const hit = p.percent > prior.percent && p.lastHitBy === other.playerIndex &&
        (id >= State.DAMAGE_START && id <= State.DAMAGE_END || (p.stateFlags4 & 2));
      if (local && travel.kind === "Spot") observe("spotHit", Boolean(hit), now);
      if (travel.kind !== "Spot")
        observe(prefix + travel.kind, direction(travel.x, prior.positionX), now);
      travel = null;
    }
    if ((!local && roll(id)) || (local && id === State.SPOT_DODGE) || id === State.FORWARD_TECH || id === State.BACKWARD_TECH)
      travel = { x: p.positionX, kind: roll(id) ? "Roll" : tech(id) ? "Tech" : "Spot" };
    if (id === State.NEUTRAL_TECH) observe(prefix + "Tech", "in place", now);

    if (!local) {
      // DownStand, DownAttack, DownForward, DownBack for face up/down.
      if ((id >= 186 && id <= 189) || (id >= 194 && id <= 197))
        observe("getUp", rises[(id - 186) % 8], now);
      return;
    }
    if (tech(id) || id === State.TECH_MISS_UP || id === State.TECH_MISS_DOWN)
      observe("floor", tech(id), now);
    const aerial = landingAerial(p, prior);
    if (aerial != null) {
      observe("landing", p.lCancelStatus === 1, now);
      observe("cancel" + aerial, p.lCancelStatus === 1, now);
    }
    if (grab(was) && !grab(id)) {
      // CatchPull / CatchDashPull. Count only normal and dash grabs.
      observe("grab", id === 213 || id === 215, now);
    }
  };
}

export function calm(p, edge) {
  const id = p.actionStateId;
  return Math.abs(p.positionX) < edge - 2 && p.positionY >= -4 &&
    !p.hitlagRemaining && !(p.stateFlags4 & 2) &&
    ((id >= 14 && id <= 34) || (id >= 39 && id <= 42) || id === 178 || id === 179);
}
