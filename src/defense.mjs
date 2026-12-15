// Interpret post-frame flags only in the relevant states. The powershield
// bit can persist long after the window in which a shield was raised.
const guard = id => id >= 178 && id <= 182;
const throwState = id => id >= 219 && id <= 222;
const captured = id => id >= 223 && id <= 232;
const thrown = id => id >= 239 && id <= 243;

export function defense(c, slot, other, add, peak) {
  let guardStart = -100, lastPower = -100;
  let grabbing = false, pending = false, chain = 0;
  const shielding = id => guard(id) || c === 17 && id >= 341 && id <= 345;
  return function frame(input, previous, p, u, t, v) {
    const id = p.actionStateId, prior = u.actionStateId, now = input.frame;
    // Pass is the platform traversal state. Crouch -> Pass is an ordinary
    // platform drop, and walking off an edge doesn't enter Pass.
    if (id === 244 && shielding(prior)) add(70);
    if (shielding(id) && !shielding(prior)) guardStart = now;
    const blocking = id === 181 || c === 17 && id === 344;
    const reflecting = id === 182 || c === 17 && id === 345;
    if ((p.stateFlags4 & 0x20) && now - lastPower > 5 && p.percent === u.percent) {
      const caught = blocking && id !== prior && p.hitlagRemaining > 0 && now - guardStart <= 4;
      const reflected = reflecting && input.items?.some(item => item.owner === slot &&
        previous.items?.some(old => old.spawnId === item.spawnId && old.typeId === item.typeId && old.owner === other));
      if (caught || reflected) {
        add(69);
        lastPower = now;
      }
    }

    // Only link actual catches. Limit regrabs to uninterrupted throw
    // hitstun, excluding tech chases, escapes, pummels and neutral resets.
    const caught = (id === 213 || id === 215) && prior !== id && captured(t.actionStateId);
    if (caught) {
      const linked = pending && (v.stateFlags4 & 2) && p.percent === u.percent;
      chain = linked ? chain + 1 : 1;
      if (linked) {
        add(71);
        if (chain === 2) add(77);
        peak(72, chain);
      }
      pending = false;
      grabbing = true;
    } else if (grabbing && throwState(id)) {
      pending = true;
      grabbing = false;
    } else if (grabbing && !captured(t.actionStateId)) {
      grabbing = false;
    }
    if (pending && (p.percent > u.percent || p.stocksRemaining !== u.stocksRemaining ||
        t.stocksRemaining !== v.stocksRemaining || (!throwState(id) && !thrown(t.actionStateId) &&
          (!(t.stateFlags4 & 2) || t.percent > v.percent)))) pending = false;
  };
}
