// Tactics are options from https://www.theyoshiguide.com/matchups/fox.
// Counts and cutoffs are coaching heuristics, not guaranteed combo windows.
// This finite vocabulary is also used by the offline card generator.
export const book = new Map();

function card(key, message, detail, category, priority, replaces, sampleSize = 1, count = 1) {
  const id = "yf:" + key;
  book.set(key, { id, topic: id.split("/")[0], message, detail, category, priority,
    replaces, sampleSize, confidence: count / sampleSize });
}

const plans = [
  [18, "Make Fox commit", "Try down tilt on a retreat"],
  [23, "Watch the high jump", "Look for up air from below"],
  [30, "Look for a knockdown", "Nair, then watch Fox land"],
  [40, "Stay under Fox", "Look for another up air"],
  [80, "Carry Fox toward the edge", "Down smash if he lands in reach"],
  [Infinity, "Send Fox offstage", "Look for nair toward the edge"]
];
plans.forEach(([, title, detail], i) => card("plan/" + i, title, detail, "opponent", 0));

export function stockPlan(percent, now) {
  const tip = book.get("plan/" + plans.findIndex(([max]) => percent < max));
  return { ...tip, createdAtFrame: now, carried: false };
}

function praise(key, title, detail, replaces) {
  card(key, title, detail, "reinforcement", 14, replaces);
}
praise("rollFinish", "You caught the roll", "Nair → get-up roll → down smash", "techChase");
praise("rollCatch", "You caught the get-up roll", "Hit or grab at the end of the roll", "techChase");
praise("techCatch", "Nice tech chase", "Caught Fox at the end of a tech", "techChase");
praise("platformEgg", "Great platform coverage", "Two up airs → tech → egg", "air68");
praise("upFinish", "You carried the punish", "Up air into down smash", "air68");
praise("antiAir", "You met the drill", "Up air caught Fox from below");
praise("eggGuard", "Nice egg interception", "Caught Fire Fox offstage");
praise("armor", "Double-jump reversal", "Hit back before landing");
praise("armorNair", "Nice nair out of double jump", "Hit back before landing");

for (const count of [3, 4]) {
  card("techRead/" + count, "Cover in place first", count + " of 4 techs across 2 games",
    "opponent", 8, "theirTech", 4, count);
}

function pattern(key, message, detail, replaces, size = 4) {
  for (let count = 3; count <= size; count++)
    card(key + "/" + count, message, count + " of " + size + " " + detail,
      "opponent", 12, replaces, size, count);
}
pattern("wakeRoll", "Wait for the roll", "floor get-ups were rolls", "getUp");
pattern("wakeAttack", "Bait the get-up attack", "floor get-ups attacked", "getUp");
pattern("platRoll", "Follow the platform roll", "platform get-ups rolled", "getUp");
pattern("platAttack", "Wait out the swing", "platform get-ups attacked", "getUp");
pattern("inPlace", "Cover in place first", "floor techs stayed put", "theirTech");
pattern("high", "Try up air from below", "high drills hit", "threat17");
pattern("low", "Try retreating fair", "low approaches hit");
pattern("bair", "Wait out the bair", "retreating bairs hit", "threat15");
pattern("shield", "Try Egg Lay on shield", "close descents met shield");
pattern("lasers", "Take space between lasers", "volleys backed away");
pattern("shine", "Try SDI away on shine", "drills led to shine", "threat17", 5);
pattern("side", "Cover the side-B landing", "returns used side-B to stage");
pattern("fire", "Stay under high Fire Fox", "returns used up-B high");
pattern("lowFire", "Try an egg from ledge", "low returns used Fire Fox");
for (const [key, title] of [["high", "Better high drill defense"], ["low", "Safer vs. low approaches"],
  ["bair", "Better bair spacing"], ["shine", "Fewer follow-ups after shine"]]) {
  for (const count of [0, 1])
    card(key + "Better/" + count, title, count + " of 4 " +
      (key === "shine" ? "shines led to another hit" : "recent attempts hit"), "reinforcement", 15,
      book.get(key + "/3").replaces, 4, 4 - count);
}
