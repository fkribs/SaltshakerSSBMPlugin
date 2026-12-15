// Slippi counts consecutive re-simulated frames on the recording machine.
// Network latency and packet loss cannot be reconstructed from these counts.
export function rollbackMetrics(sample, frames) {
  if (!sample || !Number.isSafeInteger(sample.count) || sample.count < 0 ||
      sample.count > frames * 64 || !Array.isArray(sample.lengths)) return;
  let remaining = sample.count, bursts = 0, longest = 0, severe = 0;
  function observe(length) {
    bursts++;
    if (length >= 4) severe++;
    longest = Math.max(longest, length);
  }
  for (const length of sample.lengths) {
    if (!Number.isSafeInteger(length) || length < 1 || length > remaining) return;
    remaining -= length;
    observe(length);
  }
  // The parser only closes a burst on the next non-rollback frame. The
  // game can end while the last burst is still in progress.
  if (remaining) observe(remaining);
  return { rollback_frames: sample.count, rollback_bursts: bursts,
    rollback_longest: longest, rollback_severe: severe };
}
