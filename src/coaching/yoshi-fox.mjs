import { Character } from "@slippi/slippi-js";
import { book, stockPlan } from "./yoshi-fox-cards.mjs";
import { trackFoxPressure, trackReturns, retainedJump } from "./fox-pressure.mjs";
import { trackYoshiPunish } from "./yoshi-punish.mjs";

const prefix = "yf:";
const second = 60;

// Keep bounded samples by situation. Only start measuring improvement after
// the underlying advice was actually selected. Separate post-shine hits from
// the drills that led to shine.
export function matchupEvidence(schedule, config) {
  const windows = new Map(), trials = new Map();
  function send(key, now, first = now, life = config.opponentHistory) {
    const card = book.get(key);
    schedule.update(card.topic, { ...card, createdAtFrame: now, evidenceStart: first,
      carried: false, expiresAtFrame: Math.min(now + config.ttl, first + life) }, now);
  }
  function retract(key, now) {
    schedule.update(prefix + key, undefined, now);
  }
  function sample(key, success, now, bucket = "", started = now) {
    const group = key + bucket;
    let samples = windows.get(group);
    if (!samples) windows.set(group, samples = []);
    const size = key === "shine" ? 5 : 4;
    samples.push({ now, success });
    while (samples.length > size || now - samples[0].now >= config.opponentHistory) samples.shift();

    const trial = trials.get(key);
    if (trial && started > trial.start) {
      if (now - trial.start >= config.opponentHistory) trials.delete(key);
      else {
        trial.count++;
        if (success) trial.hits++;
        if (trial.count === 4) {
          if (trial.hits <= 1) send(trial.name + "Better/" + trial.hits, now, trial.start);
          trials.delete(key);
        }
      }
    }
    if (success && (key === "high" || key === "low" || key === "bair" || key === "afterShine"))
      retract((key === "afterShine" ? "shine" : key) + "Better", now);
    if (key === "afterShine") return;
    const count = samples.filter(s => s.success).length;
    if (success && samples.length === size && count >= 3) {
      // A shine that consistently ends the exchange needs no escape advice.
      const after = windows.get("afterShine") ?? [];
      if (key !== "shine" || after.filter(s => s.now >= samples[0].now && s.success).length >= 2)
        return send(key + "/" + count, now, samples[0].now);
    }
    retract(key, now);
  }
  function selected(tip, now) {
    const key = tip.topic.slice(prefix.length);
    if (key === "high" || key === "low" || key === "bair" || key === "shine") {
      const metric = key === "shine" ? "afterShine" : key;
      const baseline = (windows.get(metric) ?? []).filter(s => s.now >= tip.evidenceStart);
      if (baseline.length >= 3 && baseline.filter(s => s.success).length / baseline.length >= 0.6)
        trials.set(metric, { name: key, start: now, hits: 0, count: 0 });
    }
  }
  return { sample, praise: send, selected };
}

export function matchupProfile(players, edge, schedule, config, rematch) {
  if (players[0].characterId !== Character.YOSHI || players[1].characterId !== Character.FOX) return;
  const evidence = matchupEvidence(schedule, config);
  const trackers = [trackYoshiPunish(evidence), trackFoxPressure(evidence, edge), trackReturns(evidence, edge)];
  let lastTip, plans = 0, lastPlanStock, opening = !rematch;
  const used = new Set();
  function frame(p, u, t, v, now, items) {
    if (lastTip == null) lastTip = now;
    if (p.percent !== u.percent || t.percent !== v.percent || p.stocksRemaining !== u.stocksRemaining ||
        t.stocksRemaining !== v.stocksRemaining) opening = false;
    for (const track of trackers) track(p, u, t, v, now, items);
  }
  // A stock goal is produced only on a free display slot. It can never
  // become stale in the queue or appear in a post-game recap.
  function fallback(p, t, now) {
    if (plans >= 2 || lastPlanStock === t.stocksRemaining || lastTip == null ||
        t.actionStateId < 14 || p.actionStateId < 14 || p.stocksRemaining < 1 || t.stocksRemaining < 1 ||
        Math.abs(t.positionX) >= edge || Math.abs(p.positionX) >= edge ||
        (now - lastTip < 35 * second && !(opening && now >= 0 && now < 4 * second))) return;
    const tip = stockPlan(t.percent, now);
    if (!used.has(tip.id)) return tip;
  }
  function selected(tip, t, now) {
    lastTip = now;
    opening = false;
    if (tip.topic === "yf:plan") {
      lastPlanStock = t.stocksRemaining;
      plans++;
      used.add(tip.id);
    } else if (tip.topic.startsWith(prefix)) evidence.selected(tip, now);
  }
  // Keep the existing rematch evidence rules. A mixed-surface sample
  // can suggest watching in place, never a guaranteed punish or move.
  function contextualize(item) {
    if (item?.topic === "theirTech" && item.carried && item.id.includes(":in place:")) {
      const alternate = book.get("techRead/" + Math.round(item.confidence * item.sampleSize));
      return { ...item, message: alternate.message, id: alternate.id };
    }
    return item;
  }
  return { frame, fallback, selected, contextualize, absorbed: retainedJump };
}
