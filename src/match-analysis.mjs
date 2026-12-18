import { ActionsComputer, InputComputer, Frames, State, generateOverallStats } from "@slippi/slippi-js";

export function landingAerial(post, prior) {
  const aerial = post.actionStateId - 5;
  return (post.lCancelStatus === 1 || post.lCancelStatus === 2) &&
    aerial >= State.AERIAL_NAIR && aerial <= State.AERIAL_DAIR && prior?.actionStateId === aerial ? aerial : null;
}

const sample = (pre, frame) => pre?.frame === frame && Number.isInteger(pre.physicalButtons) &&
  [pre.joystickX, pre.joystickY, pre.cStickX, pre.cStickY, pre.physicalLTrigger, pre.physicalRTrigger].every(Number.isFinite);

// Keep source counts so a season's rates can be computed from all opportunities,
// even if some recordings lack controller samples or have no L-cancel attempts.
export function createAnalysis(settings, extended, cancelSlot) {
  let actions = extended ? new ActionsComputer() : null;
  let inputs = extended ? new InputComputer() : null;
  const missingCancels = new Set();
  // Local player's [Slippi move ID, opportunities, misses], neutral through down air.
  const landings = Array.from({ length: 5 }, (_, i) => [13 + i, 0, 0]);
  actions?.setup(settings);
  inputs?.setup(settings);

  function frame(input, previous) {
    for (const { playerIndex } of settings.players) {
      const { pre, post } = input.players[playerIndex];
      if (input.frame >= Frames.FIRST_PLAYABLE - 1 && !sample(pre, input.frame)) inputs = null;
      if (!Number.isFinite(post.actionStateCounter)) actions = null;
      if (post.actionStateId >= State.AERIAL_ATTACK_START && post.actionStateId <= State.AERIAL_ATTACK_END &&
          ![0, 1, 2].includes(post.lCancelStatus)) missingCancels.add(playerIndex);
      if (playerIndex === cancelSlot && (post.lCancelStatus === 1 || post.lCancelStatus === 2)) {
        // The status can also appear on a frame where a hit interrupts the
        // aerial. Count only entry into its matching landing animation.
        const aerial = landingAerial(post, previous[input.frame - 1]?.players[playerIndex]?.post);
        if (aerial != null) {
          const row = landings[aerial - State.AERIAL_NAIR];
          row[1]++;
          if (post.lCancelStatus === 2) row[2]++;
        }
      }
    }
    actions?.processFrame(input);
    if (inputs && input.frame >= Frames.FIRST_PLAYABLE) inputs.processFrame(input, previous);
  }

  function summarize(players, conversions, last) {
    const playableFrameCount = last - Frames.FIRST_PLAYABLE;
    const counts = actions?.fetch();
    const overall = generateOverallStats({ settings, conversions, inputs: inputs?.fetch() ?? [], playableFrameCount });
    return players.map(player => {
      const { slot, metrics } = player;
      const opponent = players.find(p => p !== player);
      const stats = overall.find(s => s.playerIndex === slot);
      const a = counts?.find(c => c.playerIndex === slot);
      if (a) {
        Object.assign(metrics, {
          wavedashes: a.wavedashCount, wavelands: a.wavelandCount, dash_dances: a.dashDanceCount,
          ledge_grabs: a.ledgegrabCount, rolls: a.rollCount, spot_dodges: a.spotDodgeCount,
          grabs: a.grabCount.success, grab_attempts: a.grabCount.success + a.grabCount.fail,
          techs: a.groundTechCount.in + a.groundTechCount.away + a.groundTechCount.neutral
        });
        metrics.tech_attempts = metrics.techs + a.groundTechCount.fail;
        // Slippi subtracts air dodges used for wavedashes. Never submit a negative count.
        if (a.airDodgeCount >= 0) metrics.air_dodges = a.airDodgeCount;
        if (!missingCancels.has(slot)) {
          metrics.l_cancels = a.lCancelCount.success;
          metrics.l_cancel_attempts = a.lCancelCount.success + a.lCancelCount.fail;
        }
      }
      if (inputs) {
        const { total, buttons, joystick, cstick, triggers } = stats.inputCounts;
        Object.assign(metrics, { inputs: total, digital_inputs: buttons, joystick_inputs: joystick,
          c_stick_inputs: cstick, trigger_inputs: triggers, input_frames: playableFrameCount });
      }
      const pair = { damage_dealt: Math.round(stats.totalDamage * 100) / 100, kos: stats.killCount };
      if (extended) Object.assign(pair, {
        openings: stats.conversionCount, successful_conversions: stats.successfulConversions.count,
        neutral_wins: stats.neutralWinRatio.count, neutral_exchanges: stats.neutralWinRatio.total,
        counter_hits: stats.counterHitRatio.count, counter_exchanges: stats.counterHitRatio.total,
        beneficial_trades: stats.beneficialTradeRatio.count, trades: stats.beneficialTradeRatio.total
      });
      return { from: slot, to: opponent.slot, metrics: pair };
    });
  }
  function cancelRows(metrics) {
    const attempts = landings.reduce((sum, row) => sum + row[1], 0);
    const misses = landings.reduce((sum, row) => sum + row[2], 0);
    // Never attribute incomplete data to an aerial or change Slippi's totals.
    if (cancelSlot == null || attempts !== metrics.l_cancel_attempts ||
        attempts - misses !== metrics.l_cancels) return [];
    metrics.l_cancel_misses = misses;
    return landings;
  }
  return { frame, summarize, cancelRows };
}
