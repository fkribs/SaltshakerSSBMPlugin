import { book } from "./yoshi-fox-cards.mjs";
import { moves } from "./attacks.mjs";
import { Frames } from "@slippi/slippi-js";

// A topic owns one rolling window and one cooldown, even if its verdict flips.
// Keep strong trends through one exception while their window still qualifies.
const rule = (value, minimum, category, message, evidence, priority) =>
  ({ value, minimum, category, message, evidence, priority });

const directions = ["toward center", "outward"];
const techs = [...directions, "in place"];
const ledge = ["stand", "attack", "roll", "jump", "aerial"];
function habit(topic, options, verb, opponent) {
  return {
    topic: (opponent ? "their" : "your") + topic, size: topic === "Ledge" ? 5 : 4,
    persistent: opponent && topic !== "Roll",
    rules: options.map(option => rule(option, opponent && topic === "Tech" ? 3 : 4, opponent ? "opponent" : "adaptation",
      option === "aerial" ? (opponent ? "Expect a ledge aerial" : "You attack from ledge") :
      (opponent ? "They " : "You ") + verb + " " + option + (topic === "Ledge" ? "s" : ""),
      topic === "Ledge" ? (option === "aerial" ? "exits into aerials" : "ledge exits") : topic === "Roll" ? "rolls" : "ground techs", opponent ? 7 : 6))
  };
}

const rises = { stand: "stand on get-up", roll: "roll on get-up", attack: "use get-up attacks" };

const contexts = [
  ["rollPunish", "rolls", "punished rolls"],
  ["landingPunish", "landings", "punished landings"],
  ["jumpPunish", "jumps", "intercepted jumps"]
];

export const detectors = [
  { topic: "techChase", size: 1, rules: [
    rule(true, 1, "reinforcement", "Nice missed-tech punish", "Hit before their get-up", 10)
  ] },
  { topic: "streak", size: 1, rules: [3, 4, 5, 6].map(n =>
    rule(n, 1, "reinforcement", "Unanswered hits", n + " hits with no damage taken", 10))
  },
  { topic: "finisher", size: 2, lifetime: 240 * 60,
    rules: Array.from(moves, ([move, label]) => rule(move, 2, "reinforcement",
      label[0].toUpperCase() + label.slice(1) + " was the last hit", "recent KOs", 10))
  },
  ...Array.from(moves, ([move, label]) => ({
    topic: "threat" + move, size: 5, persistent: true, rules: [
      rule(true, 4, "warning", "Watch their " + label, "connected", 11)
    ]
  })),
  ...contexts.map(([topic, action, evidence]) => ({
    topic, size: 3, lifetime: 150 * 60,
    rules: Array.from(moves, ([move, label]) => rule(move, 3, "warning",
      label[0].toUpperCase() + label.slice(1) + " catches your " + action, evidence, 15))
  })),
  ...[6, 13, 14, 15, 16, 17].map(move => ({
    topic: "miss" + move, size: 4, rules: [
      rule(true, 4, "adaptation", "Check " + moves.get(move) + " spacing", "nearby swings missed", 8)
    ]
  })),
  { topic: "landing", size: 6, rules: [
    rule(true, 6, "reinforcement", "Strong L-cancels", "L-cancels landed", 4),
    rule(false, 4, "adaptation", "Check your L-cancels", "L-cancels missed", 4)
  ] },
  { topic: "landingHit", size: 6, rules: [
    rule(true, 4, "warning", "They catch your landings", "landings hit or grabbed", 12)
  ] },
  { topic: "jumpHit", size: 4, rules: [
    rule(true, 3, "warning", "They catch your jumps", "escape jumps hit", 12)
  ] },
  { topic: "shieldGrab", size: 4, rules: [
    rule(true, 3, "warning", "Watch their shield grab", "blocked aerials grabbed", 13)
  ] },
  { topic: "floor", size: 5, rules: [
    rule(false, 3, "adaptation", "Watch your tech timing", "ground techs missed", 8)
  ] },
  { topic: "grab", size: 5, rules: [
    rule(true, 4, "reinforcement", "Your grabs connect", "grabs connected", 6),
    rule(false, 4, "adaptation", "Your grabs are missing", "grabs failed to connect", 6)
  ] },
  { topic: "rollHit", size: 4, rules: [
    rule(true, 3, "warning", "Watch your rolls", "rolls into hits or grabs", 10)
  ] },
  { topic: "rollGain", size: 4, rules: [
    rule(true, 3, "reinforcement", "You won inside position", "rolls toward center", 9)
  ] },
  { topic: "rollLoss", size: 4, rules: [
    rule(true, 3, "adaptation", "You gave up inside position", "rolls toward the edge", 9)
  ] },
  ...[65, 66, 67, 68, 69].map(id => ({
    topic: "cancel" + id, size: 5, rules: [
      rule(false, 4, "adaptation", "L-cancel your " + moves.get(id - 52), "L-cancels missed", 8),
      rule(true, 4, "reinforcement", "Strong " + moves.get(id - 52) + " L-cancels", "L-cancels landed", 9)
    ]
  })),
  ...Array.from(moves, ([move, label]) => ({
    topic: "follow" + move, size: 4, lifetime: 150 * 60, rules: [
      rule(true, 3, "reinforcement", "Roll in to " + label, "follow-ups hit", 12)
    ]
  })),
  ...[7, 8, 9, 10, 11, 12].map(move => ({
    topic: "normal" + move, size: 4, rules: [
      rule("hit", 3, "reinforcement", moves.get(move)[0].toUpperCase() + moves.get(move).slice(1) + " connects", "clean hits", 9)
    ]
  })),
  { topic: "center", size: 12, persistent: true, lifetime: 60 * 60, rules: [
    rule(-1, 8, "opponent", "They hold center", "neutral samples", 7),
    rule(1, 8, "reinforcement", "You hold center", "neutral samples", 5)
  ] },
  { topic: "dashAttack", size: 4, rules: [
    rule("hit", 3, "reinforcement", "Dash attack connects", "clean hits", 9),
    rule("caught", 3, "warning", "Dash attack interrupted", "hit or grabbed", 11)
  ] },
  ...["Nair", "Fair", "Bair", "Up air", "Down air"].map((move, i) => ({
    topic: "air" + (65 + i), size: 5, persistent: true, rules: [
      rule("hit", 3, "reinforcement", move + " is connecting", "clean hits", 9),
      rule("caught", 3, "warning", move + " gets interrupted", "hit or grabbed", 11)
    ]
  })),
  { topic: "spotHit", size: 4, rules: [
    rule(true, 3, "warning", "Watch your spot dodges", "spot dodges hit on exit", 10)
  ] },
  ...[false, true].flatMap(other => [
    habit("Tech", techs, "tech", other),
    habit("Roll", directions, "roll", other),
    habit("Ledge", ledge, "use ledge", other)
  ]),
  { topic: "getUp", size: 4, rules: ["stand", "roll", "attack"].map(option =>
    rule(option, 4, "opponent", "They " + rises[option], "get-up options", 7)) }
];

function insight(detector, rule, count) {
  return {
    id: detector.topic + ":" + rule.value + ":" + count,
    topic: detector.topic, category: rule.category, message: rule.message,
    detail: detector.size === 1 ? rule.evidence : count + " of " + detector.size + " " + rule.evidence,
    priority: rule.priority, confidence: count / detector.size, sampleSize: detector.size
  };
}

// Enumerate the finite vocabulary for the offline PNG generator.
export function cards() {
  const base = detectors.flatMap(d => d.rules.flatMap(r => Array.from({ length: d.size - r.minimum + 1 },
    (_, i) => insight(d, r, r.minimum + i))));
  return [recovery, ...base, ...base.filter(c => opponent(c.topic)).map(withRematch), ...book.values()];
}

const recovery = {
  topic: "landing", id: "landing:recovered", category: "reinforcement",
  message: "L-cancels back on track", detail: "Last 5 L-cancels landed",
  priority: 5, confidence: 1, sampleSize: 5
};
const opponent = topic => topic.startsWith("their") || topic === "getUp";

function withRematch(item) {
  const counts = item.detail.split(" ").slice(0, 3).join(" ");
  const label = { theirTech: "techs", theirRoll: "rolls", theirLedge: "exits", getUp: "get-ups" }[item.topic];
  return { ...item, id: item.id + ":rematch", detail: counts + " " + label + " across 2 games" };
}

export function createDetectors(schedule, config, previous = new Map()) {
  const histories = new Map(detectors.map(d => [d.topic, {
    detector: d, samples: previous.get(d.topic) ?? []
  }]));
  let slump = -Infinity;
  function observe(topic, value, now) {
    const history = histories.get(topic);
    const { detector, samples } = history;
    const lifetime = detector.lifetime ?? (opponent(topic) ? config.opponentHistory : config.history);
    samples.push({ value, now });
    while (samples.length > detector.size || samples[0].now <= now - lifetime) samples.shift();
    // Allow a single contrary sample only if the original threshold
    // still holds. Recompute the evidence without extending its expiry.
    const trend = history.trend;
    const exception = trend && trend.rule.value !== value && now < trend.until &&
      !(topic.startsWith("air") && value === "caught");
    const rule = exception ? trend.rule : detector.rules.find(r => r.value === value);
    history.trend = undefined;
    let candidate;
    if (rule && samples.length === detector.size) {
      const count = samples.filter(sample => sample.value === rule.value).length;
      // Do not praise a move that also gets interrupted twice in this window.
      const costly = rule.value === "hit" && samples.filter(s => s.value === "caught").length >= 2;
      if (!costly && count >= rule.minimum && (topic !== "theirTech" || exception || samples.at(-2).value === value)) {
        candidate = insight(detector, rule, count);
        if (exception) candidate.expiresAtFrame = trend.until;
        else if (detector.persistent) history.trend = { rule, until: now + config.ttl };
      }
    }
    if (topic === "landing") {
      if (candidate && !value) slump = now;
      if (now - slump < lifetime && samples.length >= 5 && samples.slice(-5).every(s => s.value))
        candidate = recovery;
    }
    if (candidate) {
      const first = samples[samples.length - candidate.sampleSize];
      if (first.carried) candidate = withRematch(candidate);
      candidate = { ...candidate, createdAtFrame: now, carried: !!first.carried,
        expiresAtFrame: Math.min(candidate.expiresAtFrame ?? now + config.ttl, first.now + lifetime) };
      if (topic === "yourRoll" && histories.get("rollHit").samples.filter(s => s.value && s.now >= first.now).length < 2) {
        schedule.suppress(candidate, "fewer than two hits or grabs after rolls");
        candidate = undefined;
      }
    }
    schedule.update(topic, candidate, now);
  }

  // At least two fresh observations are needed in a rematch. Age carried
  // samples using gameplay frames and never forward them a second time.
  observe.snapshot = last => {
    const saved = new Map();
    for (const [topic, { detector, samples }] of histories) {
      if (opponent(topic)) saved.set(topic, samples.filter(s => !s.carried)
        .slice(2 - detector.size).map(s => ({ ...s, carried: true, now: s.now - last + Frames.FIRST_PLAYABLE - 1 })));
    }
    return saved;
  };
  return observe;
}
