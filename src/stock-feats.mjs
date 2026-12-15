import { Frames, isDead } from "@slippi/slippi-js";

// Compute both sides independently. Healing cannot erase prior damage.
// A self-destruct or an unattributed stock loss never earns a zero-to-death.
function run(slot, target, base, addAt) {
  let hurtGame = false, hurtStock = false, dealt = false, oneVsFour = false;
  const clean = new Set();
  return {
    frame(p, u, t, v, frame) {
      hurtGame ||= p.percent > u.percent;
      hurtStock ||= p.percent > u.percent || p.stocksRemaining < u.stocksRemaining;
      dealt ||= t.percent > v.percent && t.lastHitBy === slot;
      if (p.stocksRemaining === 1 && t.stocksRemaining === 4 && !isDead(t.actionStateId)) oneVsFour = true;
      if (t.stocksRemaining < v.stocksRemaining) {
        if (dealt && !hurtStock) clean.add(frame);
        hurtStock = dealt = false;
      }
    },
    finish(players, events, finalFrame, quit) {
      const me = players.find(p => p.slot === slot), opponent = players.find(p => p.slot === target);
      if (!quit && me.outcome === "win" && opponent.final.stocks === 0) {
        if (me.final.stocks === 4) {
          addAt(base, finalFrame);
          if (!hurtGame) addAt(base + 1, finalFrame);
        }
        if (oneVsFour && me.final.stocks === 1) addAt(base + 2, finalFrame);
      }
      for (const frame of clean)
        if (events.some(e => e.kind === "ko" && e.actor === slot && e.target === target &&
            e.atMs === Math.round((frame - Frames.FIRST_PLAYABLE) * 1000 / 60))) addAt(base + 3, frame);
    }
  };
}

export function trackStocks(slot, other, addAt) {
  const mine = run(slot, other, 63, addAt);
  const theirs = run(other, slot, 73, addAt);
  return {
    frame(p, u, t, v, frame) {
      mine.frame(p, u, t, v, frame);
      theirs.frame(t, v, p, u, frame);
    },
    finish(...args) { mine.finish(...args); theirs.finish(...args); }
  };
}
