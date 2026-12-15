// Only keep item identity while it is in play. An item can appear on many
// successive frames, change owner or be caught. A new observation is not a pull.
const between = (n, a, b) => n >= a && n <= b;
const level = n => Number.isInteger(n) && between(n, 0, 7);
const near = (it, t) => (it.positionX - t.positionX) ** 2 + (it.positionY - t.positionY) ** 2 <= 36 ** 2;

export function projectiles(c, slot, add, impact) {
  if (![2, 5, 10, 12, 16, 17, 20].includes(c)) return () => {};
  let live = new Map(), sequence = 0;
  const laser = c === 2 ? 54 : c === 20 ? 55 : -1;
  const charge = c === 16 ? 94 : c === 10 ? 112 : -1;

  function launch(kind, id, variant) {
    add(id);
    return { kind, order: ++sequence, variant };
  }

  function spawn(it, id, prev) {
    const type = it.typeId;
    if (it.owner !== slot) return;
    if (type === 86 && c === 17 && (id === 364 || id === 365)) return launch(8, 7);
    // Throw animations also spawn blaster bolts. Only count neutral B.
    if (type === laser && it.state === 0 && [342, 345].some(x => x === id || x === prev))
      return launch(11, 10);
    if (c === 12 && (id === 352 || id === 353)) {
      if (type === 99) {
        const face = level(it.turnipFace) ? it.turnipFace : null;
        if (face != null) add(110 + face);
        return launch(14, 13, face);
      }
      if (type === 6) add(16); // Bob-omb
      if (type === 7) add(17); // Mr. Saturn
      if (type === 12) add(18); // Beam Sword
    }
    if (type === 100 && c === 5 && between(id, 341, 346)) {
      add(53);
      return { kind: 47 };
    }
  }

  return function frame(items, p, u, t, dealt, damage) {
    if (!items?.length && !live.size) return;
    const next = new Map(), id = p.actionStateId;
    const candidates = [];
    for (const it of items ?? []) {
      if (!Number.isInteger(it.spawnId) || next.has(it.spawnId)) continue;
      const prior = live.get(it.spawnId);
      let shot = prior ? prior.shot : spawn(it, id, u.actionStateId);
      // Track the transition to fired, even when charging started much earlier.
      // Mewtwo's forward throw produces unrelated Shadow Balls.
      if (it.typeId === charge && it.owner === slot && it.chargeShotLaunched === 1 &&
          prior?.item.chargeShotLaunched !== 1 &&
          (c === 16 ? id === 346 || id === 348 : id === 345 || id === 350)) {
        const power = level(it.chargePower) ? it.chargePower : null;
        if (power != null) add(100 + power);
        shot = launch(49, 48, power);
      }
      if (it.owner !== slot) shot = null;
      next.set(it.spawnId, { item: it, shot });
    }
    if (dealt) {
      for (const [key, { item, shot }] of live) {
        if (!shot || shot.hit || item.owner !== slot) continue;
        const after = next.get(key)?.item;
        if (after && after.owner !== slot) continue;
        const move = p.lastAttackLanded;
        // An egg enters its explosion state, a turnip bounces, and a laser
        // disappears. Never infer a hit from an item despawning on its own.
        const matched = shot.kind === 8 ? move === 20 && item.state === 1 && after?.state === 2 :
          shot.kind === 14 ? move === 1 && item.state !== 1 && after?.state === 1 :
          move === 18 && (!after || shot.kind === 47);
        if (matched && (near(item, t) || (after && near(after, t)))) candidates.push(shot);
      }
      // Don't attribute a charge, face or streak to an ambiguous projectile.
      if (candidates.length === 1) {
        const shot = candidates[0];
        shot.hit = true;
        if (shot.variant != null) add((shot.kind === 14 ? 170 : 160) + shot.variant);
        impact(shot.kind, shot.order, shot.kind === 47 ? damage : 1);
      } else if (c === 5 && candidates.length && p.lastAttackLanded === 18) {
        // Several flames can overlap. Count the observed damage just once.
        impact(47, undefined, damage);
      }
    }
    live = next;
  };
}
