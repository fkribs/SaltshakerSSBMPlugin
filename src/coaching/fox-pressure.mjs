import { contact } from "./position.mjs";
import { punishingMove } from "./attacks.mjs";

const inside = (p, edge) => Math.abs(p.positionX) < edge && p.positionY >= -4 && p.actionStateId >= 14;
const guard = id => id >= 178 && id <= 181;
const jump = id => id === 25 || id === 26;
const laser = id => id === 342 || id === 345;
const ledge = id => id === 252 || id === 253;
const shine = t => t.lastAttackLanded === 21 && (t.actionStateId === 360 || t.actionStateId === 365);
const gap = (p, t) => Math.abs(p.positionX - t.positionX);

export function retainedJump(p, u) {
  return (p.actionStateId === 27 || p.actionStateId === 28) && p.actionStateId === u.actionStateId &&
    p.isAirborne === true && p.hitlagRemaining > 0 && Number.isInteger(p.stateFlags4) && !(p.stateFlags4 & 2);
}

// Jump height is measured from takeoff. Avoid guessing full-hop inputs,
// and exclude double jumps, platform drops, ledge jumps and combo hits.
function approach(p, t, launch, edge) {
  if (!launch || !inside(p, edge) || !inside(t, edge) || p.hurtboxCollisionState !== 0 ||
      p.hitlagRemaining || !Number.isInteger(p.stateFlags4) || (p.stateFlags4 & 2)) return;
  const height = t.positionY - launch.y;
  const distance = gap(p, t);
  const travel = (t.positionX - launch.x) * launch.toward;
  const id = t.actionStateId;
  if (id === 67 && travel < -2 && distance <= 42) return "bair";
  if (travel < 3 || distance > 42) return;
  if (id === 69 && height >= 20 && t.positionY - p.positionY >= 14) return "high";
  if ((id === 69 || id === 65) && height > 0 && height <= 12 &&
      Math.abs(t.positionY - p.positionY) <= 15) return "low";
}

// Count one drill regardless of hit count. The first damaging exchange
// after its last hit decides drill -> shine. The next one decides whether
// shine led to another hit. An interrupted or uncertain sample is omitted.
function drillSequence({ sample }) {
  let drill, flash;
  return (p, u, t, v, now, reset) => {
    if (reset) { drill = flash = null; return; }
    const lost = contact(p, u, t), won = contact(t, v, p);
    const damage = lost === "hit" && !won;
    if (lost && retainedJump(p, u)) { drill = flash = null; return; }
    if (flash != null && (lost || won || now - flash >= 45)) {
      if (!(lost && won)) sample("afterShine", damage && now - flash <= 45, now, "", flash);
      flash = null;
    }
    const drilling = damage && v.actionStateId === 69 && t.lastAttackLanded === 17;
    if (drill && (drill.ended || !drilling)) {
      if (lost || won || now - drill.at >= 25) {
        const followed = damage && shine(t) && now - drill.at <= 25;
        if (!(lost && won)) sample("shine", followed, now);
        if (followed) flash = now;
        drill = null;
      }
    }
    if (drilling) drill = { at: now };
    if (drill && t.actionStateId !== 69) drill.ended = true;
  };
}

export function trackFoxPressure(evidence, edge) {
  const { sample, praise } = evidence;
  const follow = drillSequence(evidence);
  let launch, attack, volley, descending = false, armor;
  return (p, u, t, v, now) => {
    const id = t.actionStateId;
    const reset = t.stocksRemaining !== v.stocksRemaining || p.stocksRemaining !== u.stocksRemaining ||
      id < 14 || p.actionStateId < 14;
    follow(p, u, t, v, now, reset);
    if (reset) {
      launch = attack = volley = armor = undefined;
      descending = false;
      return;
    }
    const hit = contact(p, u, t) === "hit", counter = contact(t, v, p) === "hit";
    if (attack) {
      const connected = hit && t.lastAttackLanded === attack.id - 52;
      const contested = counter && !hit && attack.kind === "high" &&
        punishingMove(p, u) === 16 && u.positionY < v.positionY;
      if (contested) praise("antiAir", now, attack.at);
      if (connected || id !== attack.id) {
        if (!(hit && counter) && !(connected && retainedJump(p, u)) && (!hit || connected))
          sample(attack.kind, connected, now);
        attack = undefined;
      }
    }
    if (jump(id) && v.actionStateId === 24 && v.isAirborne === false && inside(v, edge)) {
      launch = { x: v.positionX, y: v.positionY, toward: Math.sign(u.positionX - v.positionX) };
    } else if (!jump(id)) {
      if (launch && jump(v.actionStateId)) {
        const kind = approach(p, t, launch, edge);
        if (kind) attack = { id, kind, at: now };
      }
      launch = undefined;
    }

    // Credit a double-jump reversal only with retained jump state after
    // impact and an immediate airborne answer. Never infer a failed input.
    if (counter && !hit && armor != null && now - armor <= 30 && u.isAirborne === true &&
        punishingMove(p, u) >= 13) praise(p.lastAttackLanded === 13 ? "armorNair" : "armor", now, armor);
    if (hit || counter || p.isAirborne !== true || now - armor > 30) armor = undefined;
    if (hit && !counter && t.lastAttackLanded !== 18 && retainedJump(p, u)) armor = now;

    // One observation per close descent, with the shield already up.
    if (!p.isAirborne || p.actionStateId >= 75 && p.actionStateId <= 91) descending = false;
    if (!descending && p.isAirborne === true && t.isAirborne === false && p.positionY < u.positionY &&
        p.positionY >= t.positionY && p.positionY - t.positionY < 16 && gap(p, t) < 18 &&
        inside(p, edge) && inside(t, edge) && !hit && !counter && !p.hitlagRemaining &&
        (p.actionStateId <= 34 || p.actionStateId >= 65 && p.actionStateId <= 69)) {
      descending = true;
      sample("shield", guard(id), now);
    }
    // Merge close laser shots into one volley. Measure Fox's own travel.
    if ((hit && t.lastAttackLanded !== 18) || counter || !inside(t, edge)) volley = undefined;
    if (laser(id) && id !== v.actionStateId && inside(p, edge) && inside(t, edge) && gap(p, t) > 35) {
      volley ??= { x: v.positionX, away: Math.sign(v.positionX - u.positionX) };
      volley.at = now;
    }
    if (volley && now - volley.at >= 25) {
      sample("lasers", (t.positionX - volley.x) * volley.away >= 8, now);
      volley = undefined;
    }
  };
}

// Classify the actual return only after Fox reaches the stage or ledge.
// Use separate height and jump buckets. Never assume that an offstage Fox
// was forced to pick a particular route.
export function trackReturns({ sample, praise }, edge) {
  let route;
  return (p, u, t, v, now, items) => {
    const id = t.actionStateId;
    if (t.stocksRemaining !== v.stocksRemaining || p.stocksRemaining !== u.stocksRemaining ||
        id < 14 || p.actionStateId < 14) { route = undefined; return; }
    if (route && now - route.at > 150) route = undefined;
    const outside = Math.abs(t.positionX) - edge;
    if (route && (t.percent > v.percent || p.percent > u.percent)) {
      if (p.percent === u.percent && route.fire && outside > 0 && (v.actionStateId === 354 || v.actionStateId === 356) &&
          t.lastHitBy === p.playerIndex && p.lastAttackLanded === 20 &&
          items?.some(item => item.typeId === 86 && item.owner === p.playerIndex &&
            Math.hypot(item.positionX - t.positionX, item.positionY - t.positionY) <= 25))
        praise("eggGuard", now, route.at);
      route = undefined;
      return;
    }
    if (!route && (id === 350 || id === 354) && id !== v.actionStateId && outside > 5 &&
        outside <= 65 && t.isAirborne === true && Number.isInteger(t.jumpsRemaining) && inside(p, edge)) {
      route = { at: now, fire: id === 354, low: t.positionY < -12, high: false,
        bucket: t.jumpsRemaining > 0 ? "jump" : "spent" };
    }
    if (!route) return;
    if (route.fire && id === 356 && outside <= 0 && t.positionY >= 18) route.high = true;
    const landed = t.isAirborne === false && outside <= 0.01;
    if (ledge(id) || landed) {
      if (route.low) sample("lowFire", route.fire, now, route.bucket);
      else {
        sample("side", !route.fire && landed, now, route.bucket);
        sample("fire", route.high && landed, now, route.bucket);
      }
      route = undefined;
    }
  };
}
