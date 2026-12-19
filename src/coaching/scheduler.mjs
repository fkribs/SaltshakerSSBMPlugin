const second = 60;
export const defaults = Object.freeze({
  history: 90 * second, opponentHistory: 180 * second, ttl: 22 * second, duration: 5 * second,
  cancelCooldown: 300 * second, interval: 15 * second, cooldown: 45 * second, maxMessages: 10,
  waitForBreak: 2 * second, quietFrames: 12
});

export function createScheduler(config, report = () => {}, session) {
  const pending = new Map(), shown = new Map(), messages = new Set();
  // Store at most one historical window per topic. Never send stale evidence
  // back to the live queue, or include expired candidates as current advice.
  const missed = new Map();
  const cancel = topic => topic === "landing" || topic.startsWith("cancel");
  const family = topic => ({ rollHit: "rollPunish", jumpHit: "jumpPunish", landingHit: "landingPunish" })[topic] ?? topic;
  let last = -Infinity, total = 0, lastPraise = -Infinity;
  const log = (item, status, reason, frame) => report({
    id: item.id, message: item.message, detail: item.detail, created: item.createdAtFrame,
    frame, status, reason, carried: item.carried, evidenceStart: item.evidenceStart
  });
  function suppress(item, reason, frame = item.createdAtFrame) {
    // A window that later changed may still be useful as a timestamped
    // example. Omit transient patterns and never revive one on screen.
    const historical = reason === "evidence changed" && frame - item.createdAtFrame >= 6 * second;
    if ((historical || ["busy gameplay", "waiting for break", "message interval", "game limit", "last stock lost",
        "game ended", "lower priority"].includes(reason)) && !shown.has(item.topic) && !cancel(item.topic))
      missed.set(item.topic, item);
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
    const praise = candidate.category === "reinforcement";
    const lastSimilar = praise ? session?.lastGoodCancel : session?.lastCancel;
    if (cancel(topic) && session && session.elapsed - lastSimilar < config.cancelCooldown &&
        !(candidate.id === "landing:recovered" && shown.has(topic)))
      return suppress(candidate, "session L-cancel cooldown");
    if (messages.has(candidate.message)) return suppress(candidate, "already shown");
    if (total >= config.maxMessages) return suppress(candidate, "game limit");
    pending.set(topic, { ...candidate, since: same ? old.since : now });
  }

  function select(now, stockBreak, quiet, fallback) {
    if (total >= config.maxMessages) {
      if (pending.size) finish(now, "game limit");
      return;
    }
    if (!pending.size && !fallback) return;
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
        // Prefer an earned positive when there has been none for a minute.
        const bonus = item.category === "reinforcement" && now - lastPraise >= 60 * second ? 2 : 0;
        const rank = bonus + item.priority + item.confidence * 2 - age / config.ttl -
          (shown.has(topic) && !recovery ? 2 : 0);
        if (rank > score) {
          best = item;
          score = rank;
        }
        item.blocked = "lower priority";
      }
    }
    if (!best && !pending.size && fallback && quiet &&
        now - last >= Math.max(config.interval, config.duration) &&
        now - (shown.get(fallback.topic) ?? -Infinity) >= config.cooldown) best = fallback;
    if (!best) return;
    last = now;
    total++;
    messages.add(best.message);
    const positive = best.category === "reinforcement";
    if (positive) lastPraise = now;
    if (session && cancel(best.topic)) session[positive ? "lastGoodCancel" : "lastCancel"] = session.elapsed;
    if (best.topic === "landing" && best.category === "reinforcement") messages.add("Strong L-cancels");
    shown.set(best.topic, now);
    pending.delete(best.topic);
    missed.delete(best.topic);
    if (best.replaces) {
      shown.set(best.replaces, now);
      missed.delete(best.replaces);
    }
    for (const [topic, item] of pending) {
      // Keep unrelated tips alive until their own deadlines.
      const sameThreat = best.topic.endsWith("Punish") && topic === "threat" + best.id.split(":")[1];
      if (topic === best.replaces || item.replaces === best.topic || sameThreat || family(topic) === family(best.topic) || (cancel(topic) && cancel(best.topic))) {
        suppress(item, "lower priority", now);
        missed.delete(topic);
        pending.delete(topic);
      }
    }
    log(best, "selected", stockBreak ? "respawn" : "neutral", now);
    return best;
  }
  function finish(now, reason) {
    for (const item of pending.values()) suppress(item, reason ?? item.blocked, now);
    pending.clear();
  }
  function recap() {
    const covered = new Set([...shown.keys()].map(family));
    const pool = [...missed.values()].filter(item => !covered.has(family(item.topic)))
      .sort((a, b) => b.priority - a.priority || b.confidence - a.confidence || b.createdAtFrame - a.createdAtFrame);
    const positive = pool.find(item => item.category === "reinforcement");
    const picks = positive ? [positive, ...pool] : pool;
    const result = [];
    for (const item of picks) {
      if (covered.has(family(item.topic)) || (item.replaces && covered.has(family(item.replaces)))) continue;
      if (item.replaces) covered.add(family(item.replaces));
      covered.add(family(item.topic));
      result.push({ frame: item.createdAtFrame, message: item.message, detail: item.detail, category: item.category });
      if (result.length === 3) break;
    }
    return result;
  }
  return { update, select, suppress, finish, recap };
}
