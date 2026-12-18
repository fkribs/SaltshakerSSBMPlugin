// Absolute replay frame numbers allow pause, fast-forward and backward seek.
export function playbackClock(tips, paint) {
  let previous;
  return line => {
    const match = /\[CURRENT_FRAME\]\s+(-?\d+)/.exec(line);
    if (!match) return;
    const frame = Number(match[1]);
    const tip = tips.find(t => frame >= t.frame && frame < t.frame + t.duration);
    const dim = tip && (frame - tip.frame < 7 || frame - tip.frame >= tip.duration - 9);
    const key = tip && tip.id + ":" + dim;
    if (key !== previous) {
      previous = key;
      paint(tip, dim, frame);
    }
    return frame;
  };
}
