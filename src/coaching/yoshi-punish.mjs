import { punishingMove } from "./attacks.mjs";
import { contact } from "./position.mjs";

const missed = id => id === 183 || id === 191;
const down = id => missed(id) || id === 184 || id === 192;
const tech = id => id >= 199 && id <= 201;
const action = id => id >= 186 && id <= 189 || id >= 194 && id <= 197;
const surface = t => t.isAirborne !== false ? null :
  Math.abs(t.positionY) <= 5 ? "floor" : t.positionY >= 10 ? "platform" : null;

// Count decisions, not frames. A missed tech followed by a slide-off is
// neither a get-up choice nor a dropped punish. Track genuine tech rolls
// separately. Restrict route praise to one continuous advantage sequence.
export function trackYoshiPunish({ sample, praise }) {
  let opener, chase, fall, platformTech, airCount = 0;
  function clear() {
    opener = chase = fall = platformTech = undefined;
    airCount = 0;
  }
  return (p, u, t, v, now, items) => {
    const id = t.actionStateId, was = v.actionStateId;
    if (t.stocksRemaining !== v.stocksRemaining || p.stocksRemaining !== u.stocksRemaining ||
        p.percent > u.percent || contact(p, u, t) || id < 14 || p.actionStateId < 14) return clear();
    const dealt = contact(t, v, p);
    if (opener?.move === 16 && p.actionStateId !== 68) opener.exited = true;
    if (opener && now - opener.at > 90) clear();
    if (chase && id !== chase.id && !dealt) {
      // Permit the end of the animation and up to three grounded idle frames.
      if (id !== 14 || now - (chase.exit ??= now) > 3) chase = undefined;
    }
    if (id !== was) {
      if (missed(id)) fall = { floor: surface(t), source: opener?.move, first: opener?.at };
      if (tech(id)) {
        const where = surface(t);
        if (where === "floor") sample("inPlace", id === 199, now);
        if (where === "platform" && airCount >= 2) platformTech = now;
        if (where) chase = { id, at: now, tech: true };
      }
      if (action(id) && down(was) && fall?.floor && surface(t) === fall.floor) {
        const option = (id - 186) % 8;
        const key = fall.floor === "floor" ? "wake" : "plat";
        sample(key + "Roll", option >= 2, now);
        sample(key + "Attack", option === 1, now);
        if (option >= 2) chase = { id, at: now, source: fall.source, first: fall.first };
      }
      if (!down(id)) fall = undefined;
    }
    if (dealt) {
      const move = dealt === "hit" ? punishingMove(p, u) : null;
      const egg = dealt === "hit" && p.lastAttackLanded === 20 &&
        items?.some(item => item.typeId === 86 && item.owner === p.playerIndex &&
          Math.hypot(item.positionX - t.positionX, item.positionY - t.positionY) <= 25);
      if (egg && platformTech != null && now - platformTech <= 45 && tech(was)) {
        praise("platformEgg", now, opener.first);
      } else if (chase && now - chase.at <= 55 && now - chase.at >= 10 &&
          (chase.id === was || (was === 14 && now - chase.exit <= 3)) && (move || dealt === "grab")) {
        const key = chase.tech ? "techCatch" : chase.source === 13 && move === 12 ? "rollFinish" : "rollCatch";
        praise(key, now, key === "rollFinish" ? chase.first : chase.at);
      } else if (move === 12 && opener?.move === 16 && now - opener.at <= 75) {
        praise("upFinish", now, opener.at);
      }
      const chained = move === 16 && opener?.move === 16 && opener.exited && now - opener.at <= 80;
      const first = chained ? opener.at : now;
      clear();
      if (move) {
        opener = { at: now, move, first };
        airCount = move === 16 ? (chained ? 2 : 1) : 0;
      }
    } else if (!chase && !down(id) && !tech(id) && (id <= 34 || id >= 178 && id <= 182 ||
        id >= 44 && id <= 69 || id >= 233 && id <= 236 || id >= 341)) clear();
  };
}
