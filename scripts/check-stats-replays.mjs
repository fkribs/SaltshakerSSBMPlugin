// Offline comparison against Slippi's full-replay path. No network access,
// profile lookup, writes, names, identifiers or report bodies in the output.
import assert from "node:assert/strict";
import { SlippiGame, Frames } from "@slippi/slippi-js";
import dolphinFrames from "../../SaltshakerClient/bridges/dolphinFrames.js";
import { createStatsCollector } from "../src/stats.mjs";

function check(file) {
  const replay = new SlippiGame(file);
  const settings = replay.getSettings();
  const end = replay.getGameEnd();
  if (!settings || !end || ![1, 2, 3].includes(end.gameEndMethod) || settings.gameMode !== 8 ||
      settings.isTeams || settings.players.length !== 2 || settings.startingTimerSeconds !== 480 ||
      !settings.matchInfo?.matchId || settings.players.some(p => p.type !== 0 || p.startStocks !== 4)) return null;
  const expected = replay.getStats();
  const frames = replay.getFrames();
  const local = settings.players[0];
  let report;
  const stats = { begin: () => ({ active: true, supportsMetric: () => true, abort() {}, complete(data) { report = data; } }) };
  const feed = dolphinFrames();
  feed.watchFrames(createStatsCollector({ stats }, local.userId, local.connectCode), () => true, true);
  feed.settings(settings);
  for (let i = Frames.FIRST; i <= expected.lastFrame; i++) feed.frame(frames[i]);
  assert.equal(report, undefined);
  feed.end(end, expected.lastFrame);
  assert.ok(report, "No report for completed singles replay");
  assert.equal(report.partial, false);
  for (const { slot, metrics } of report.players) {
    const action = expected.actionCounts.find(p => p.playerIndex === slot);
    const overall = expected.overall.find(p => p.playerIndex === slot);
    const pair = report.pairs.find(p => p.from === slot).metrics;
    const checks = {
      inputs: overall.inputCounts.total, digital_inputs: overall.inputCounts.buttons, input_frames: expected.playableFrameCount,
      l_cancels: action.lCancelCount.success, l_cancel_attempts: action.lCancelCount.success + action.lCancelCount.fail,
      wavedashes: action.wavedashCount, wavelands: action.wavelandCount, ledge_grabs: action.ledgegrabCount,
      dash_dances: action.dashDanceCount, rolls: action.rollCount, spot_dodges: action.spotDodgeCount,
      damage_dealt: Math.round(overall.totalDamage * 100) / 100, kos: overall.killCount,
      openings: overall.conversionCount, successful_conversions: overall.successfulConversions.count,
      neutral_wins: overall.neutralWinRatio.count, counter_hits: overall.counterHitRatio.count,
      beneficial_trades: overall.beneficialTradeRatio.count, trades: overall.beneficialTradeRatio.total
    };
    for (const [key, value] of Object.entries(checks)) assert.equal(metrics[key] ?? pair[key], value, key);
    const losses = report.events.filter(e => e.target === slot && ["ko", "sd", "unknown"].includes(e.kind));
    const stocks = expected.stocks.filter(s => s.playerIndex === slot && s.endFrame != null);
    assert.equal(losses.length, stocks.length);
    for (const [i, stock] of stocks.entries()) {
      const event = losses[i];
      assert.equal(event.details.start_ms, Math.max(0, Math.round((stock.startFrame - Frames.FIRST_PLAYABLE) * 1000 / 60)));
      assert.equal(event.percent, Math.round(stock.endPercent * 100) / 100);
      if (stock.deathAnimation <= 10) assert.equal(event.details.death_animation, stock.deathAnimation);
    }
  }
  const size = Buffer.byteLength(JSON.stringify(report));
  assert.ok(size < 64000 && report.events.length <= 256, "Insufficient room for the report envelope");
  return size;
}

const files = process.argv.slice(2);
if (!files.length) throw new Error("Pass one or more local .slp replay paths.");
const sizes = files.map(check).filter(Boolean);
assert.ok(sizes.length, "No completed online singles replays in this sample");
console.log("Matched Slippi for both players in", sizes.length, "games. Skipped", files.length - sizes.length,
  "other replays. Largest report before envelope:", Math.max(...sizes), "bytes.");
