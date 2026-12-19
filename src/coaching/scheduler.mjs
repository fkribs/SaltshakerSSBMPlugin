const second = 60;
export const defaults = Object.freeze({
  history: 90 * second, opponentHistory: 180 * second, ttl: 18 * second, duration: 5 * second,
  cancelCooldown: 300 * second, interval: 15 * second, cooldown: 45 * second, maxMessages: 6,
  waitForBreak: 4 * second, quietFrames: 16
});

export function createScheduler(config, report = () => {}, session) {
  const pending = new Map(), shown = new Map(), messages = new Set();
  let last = -Infinity, total = 0;
  const log = (item, status, reason, frame) => report({
    id: item.id, message: item.message, detail: item.detail, created: item.createdAtFrame,
    frame, status, reason, carried: item.carried
  });
  function suppress(item, reason, frame = item.createdAtFrame) {
    log(item, "suppressed", reason, frame);
  }
  function update(topic, candidate, now = candidate?.createdAtFrame) {
    const old = pending.get(topic);
    const same = old && old.message === candidate?.message && old.expiresAtFrame > now;
    if (old) {
      suppress(old, same ? "refreshed" : "evidence changed", now);
      pending.delete(topic);
    }
    if (!candidate) return;
    if (topic === "landing" && session && session.elapsed - session.lastCancel < config.cancelCooldown &&
        !(candidate.id === "landing:recovered" && shown.has(topic)))
      return suppress(candidate, "session L-cancel cooldown");
    if (messages.has(candidate.message)) return suppress(candidate, "already shown");
    if (total >= config.maxMessages) return suppress(candidate, "game limit");
    pending.set(topic, { ...candidate, since: same ? old.since : now });
  }

  function select(now, stockBreak, quiet) {
    if (!pending.size) return;
    let best, score = -Infinity;
    for (const [topic, item] of pending) {
      const age = now - item.createdAtFrame;
      const elapsed = now - (shown.get(topic) ?? -Infinity);
      // A recovery is a different verdict. Still enforce the global interval.
      const recovery = item.id === "landing:recovered";
      if (now >= item.expiresAtFrame) {
        suppress(item, item.blocked ?? "expired", now);
        pending.delete(topic);
        continue;
      }
      if (now - last < Math.max(config.interval, config.duration)) item.blocked = "message interval";
      else if (elapsed < config.cooldown && !recovery) item.blocked = "topic cooldown";
      else if (!stockBreak && !quiet) item.blocked = "busy gameplay";
      else if (!stockBreak && now - item.since < config.waitForBreak) item.blocked = "waiting for break";
      else {
        const rank = item.priority + item.confidence * 2 - age / config.ttl -
          (shown.has(topic) && !recovery ? 2 : 0);
        if (rank > score) {
          best = item;
          score = rank;
        }
        item.blocked = "lower priority";
      }
    }
    if (!best) return;
    last = now;
    total++;
    messages.add(best.message);
    if (session && best.topic === "landing") session.lastCancel = session.elapsed;
    if (best.topic === "landing" && best.category === "reinforcement") messages.add("Strong L-cancels");
    shown.set(best.topic, now);
    pending.delete(best.topic);
    finish(now);
    log(best, "selected", stockBreak ? "respawn" : "neutral", now);
    return best;
  }
  function finish(now, reason) {
    for (const item of pending.values()) suppress(item, reason ?? item.blocked, now);
    pending.clear();
  }
  return { update, select, suppress, finish };
}
