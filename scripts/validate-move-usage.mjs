// Offline measurement study only. Nothing in the plugin imports this file.
// node scripts/validate-move-usage.mjs <month-directory> [maximum-files]
// Both sides of singles games are pooled. No paths, identities or replay payloads are printed.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SlippiGame, Frames, State, Command, openSlpFile, closeSlpFile, iterateEvents } from "@slippi/slippi-js";
import { createMoveAnalysis, moveId, outcome } from "../src/move-analysis.mjs";
export { moveId, outcome };

// Slippi's attackCount keys, in move ID order (2 through 17).
const keys = ["jab1", "jab2", "jab3", "jabm", "dash", "ftilt", "utilt", "dtilt",
  "fsmash", "usmash", "dsmash", "nair", "fair", "bair", "uair", "dair"];
// slippi-js 6.7 does not expose instance IDs. Use the documented 3.16+ raw
// fields as an independent check. Retain the final occurrence after rollbacks.
// https://github.com/project-slippi/slippi-wiki/blob/master/SPEC.md#post-frame-update
function reference(bytes, frames) {
  const file = openSlpFile({ source: "buffer", buffer: bytes });
  try {
    if (!(file.messageSizes[Command.POST_FRAME_UPDATE] >= 0x54)) return false;
    iterateEvents(file, (cmd, post, data) => {
      if (cmd !== Command.POST_FRAME_UPDATE || post.isFollower) return;
      const f = frames[post.frame]?.players[post.playerIndex]?.post;
      if (!f) return;
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      f.ref = { instance: view.getUint16(0x53), hitBy: view.getUint16(0x51),
        defender: !!(view.getUint8(0x27) & 0x10), state: post.actionStateId, percent: post.percent };
    });
    return true;
  } finally { closeSlpFile(file); }
}

const fields = ["starts", "damage", "likelyShield", "uncertain", "interrupted", "landing", "noContactSeen",
  "multiDamage", "alsoShield", "liveDetected", "liveOnly", "referenceOnly", "newIdDuringAction",
  "sameIdOnRestart", "earlyReply", "replySample", "exitFrameHit", "adjustedOnly", "stillMissing",
  "shieldFlagConflict", "interruptedBeforeFrameFour", "lateDamage", "damagePulses"];
const empty = () => Object.fromEntries(fields.map(k => [k, 0]));
const rows = () => Object.fromEntries(keys.map(key => [key, empty()]));
function add(target, source) { for (const k of fields) target[k] += source[k]; }

export function countPlayer(frames, last, slot, other) {
  const attempts = [], byInstance = new Map(), replies = [];
  let active;
  for (let n = Frames.FIRST_PLAYABLE; n <= last; n++) {
    const p = frames[n].players[slot].post, t = frames[n].players[other].post;
    const prev = frames[n - 1].players[slot].post, prevT = frames[n - 1].players[other].post;
    const changed = p.actionStateId !== prev.actionStateId || p.actionStateCounter < prev.actionStateCounter;
    const id = moveId(p);
    if (changed) {
      if (active) {
        active.end = p;
        active.until = n;
        if (p.ref.instance === active.instance && p.actionStateId === prev.actionStateId) active.ambiguous = true;
        // Test one more detector against the IDs. A trade may knock the player
        // out of the attack state on the exact frame the opponent takes damage.
        if (t.percent > prevT.percent && t.lastHitBy === slot && p.lastAttackLanded === active.move &&
            p.percent > prev.percent && t.hitlagRemaining > prevT.hitlagRemaining)
          active.exitCandidate = true;
        // Slippi counts this transition as a boost grab, not a dash attack.
        if (active.move === 6 && p.actionStateId === State.DASH_GRAB) attempts.pop();
      }
      active = null;
      if (id) {
        active = { move: id, damageEvents: 0, start: n, instance: p.ref.instance,
          sameIdOnRestart: p.actionStateId === prev.actionStateId && p.ref.instance === prev.ref.instance };
        attempts.push(active);
      }
    }
    if (active) {
      if (p.ref.instance !== active.instance) active.newIdDuringAction = true;
      if (p.ref.instance) byInstance.set(p.ref.instance, active);
      const hitlag = p.hitlagRemaining > prev.hitlagRemaining;
      const targetHitlag = t.hitlagRemaining > prevT.hitlagRemaining;
      // Candidate using only the fields available to the current collector.
      if (t.percent > prevT.percent && t.lastHitBy === slot && p.lastAttackLanded === id && hitlag)
        active.liveDetected = true;
      const guarding = t.actionStateId >= State.GUARD_START && t.actionStateId <= State.GUARD_END;
      if (guarding && hitlag && targetHitlag && (t.actionStateId === 181 || t.shieldSize < prevT.shieldSize)) {
        active.shield = true;
        if (p.ref.defender || t.ref.defender) active.shieldFlagConflict = true;
      } else if (hitlag || t.percent > prevT.percent) active.ambiguous = true;
    }
    // Link each damage pulse to its originating animation. A trade can put
    // the attacker into another state on the very frame the contact occurs.
    if (t.percent > prevT.percent && t.ref.defender) {
      const source = byInstance.get(t.ref.hitBy);
      if (source) {
        source.damageEvents++;
        if (n === source.until) source.exitFrameHit = true;
        if (n > source.until) source.lateDamage = true;
      }
    }
    if (p.percent > prev.percent && p.ref.defender && p.lastHitBy === other) replies.push(n);
  }
  const sums = rows();
  for (const a of attempts) {
    const row = sums[keys[a.move - 2]], label = outcome(a);
    row.starts++;
    row[label]++;
    if (a.damageEvents > 1) row.multiDamage++;
    row.damagePulses += a.damageEvents;
    if (a.lateDamage) row.lateDamage++;
    if (a.damageEvents && a.shield) row.alsoShield++;
    if (a.liveDetected) row.liveDetected++;
    if (a.liveDetected && !a.damageEvents) row.liveOnly++;
    if (!a.liveDetected && a.damageEvents) row.referenceOnly++;
    if (a.exitFrameHit) row.exitFrameHit++;
    if ((a.liveDetected || a.exitCandidate) && !a.damageEvents) row.adjustedOnly++;
    if (!a.liveDetected && !a.exitCandidate && a.damageEvents) row.stillMissing++;
    if (a.shieldFlagConflict) row.shieldFlagConflict++;
    if (label === "interrupted" && a.until - a.start < 4) row.interruptedBeforeFrameFour++;
    if (a.newIdDuringAction) row.newIdDuringAction++;
    if (a.sameIdOnRestart) row.sameIdOnRestart++;
    // Exploratory association only. This window starts at animation exit,
    // so an interruption during the attack is a separate category.
    if (label === "noContactSeen" && a.until + 29 <= last) {
      row.replySample++;
      if (replies.some(n => n >= a.until && n < a.until + 30)) row.earlyReply++;
    }
  }
  return sums;
}

function study(folder, limit) {
  const summary = { scanned: 0, eligible: 0, duplicate: 0, missingFields: 0, malformed: 0, compared: 0,
    actionCountsChecked: 0, actionCountsDifferent: 0, totals: empty(), moves: rows() };
  const seen = new Set();
  const names = fs.readdirSync(folder, { withFileTypes: true }).filter(e => e.isFile() && /\.slp$/i.test(e.name))
    .map(e => e.name).sort().reverse().slice(0, limit);
  for (const file of names) {
    summary.scanned++;
    let bytes, replay, settings, end;
    try {
      const source = path.join(folder, file);
      if (fs.statSync(source).size > 64 * 1024 * 1024) { summary.malformed++; continue; }
      bytes = fs.readFileSync(source);
      replay = new SlippiGame(bytes);
      settings = replay.getSettings();
      end = replay.getGameEnd({ skipProcessing: true });
    } catch { summary.malformed++; continue; }
    if (!settings?.matchInfo?.matchId || ![1, 2, 3].includes(end?.gameEndMethod) || settings.gameMode !== 8 ||
        settings.isTeams || settings.players.length !== 2 || settings.startingTimerSeconds !== 480 ||
        settings.players.some(p => p.type !== 0 || p.startStocks !== 4)) continue;
    const { matchId, gameNumber, tiebreakerNumber } = settings.matchInfo;
    const key = JSON.stringify([matchId, gameNumber, tiebreakerNumber]);
    if (seen.has(key)) { summary.duplicate++; continue; }
    summary.eligible++;
    const frames = replay.getFrames(), last = replay.getLatestFrame()?.frame;
    const slots = settings.players.map(p => p.playerIndex);
    let valid = Number.isInteger(last) && last > 0 && last <= 36000 && reference(bytes, frames);
    for (let n = Frames.FIRST_PLAYABLE - 1; valid && n <= last; n++)
      valid = slots.every(i => {
        const p = frames[n]?.players[i]?.post;
        return p?.ref && p.ref.state === p.actionStateId && p.ref.percent === p.percent &&
          [p.actionStateCounter, p.hitlagRemaining, p.shieldSize, p.percent].every(Number.isFinite);
      });
    if (!valid) { summary.missingFields++; continue; }
    const expected = replay.getStats().actionCounts;
    for (const [index, slot] of slots.entries()) {
      const actual = countPlayer(frames, last, slot, slots[1 - index]);
      const slippi = expected.find(c => c.playerIndex === slot).attackCount;
      // Compare the shipped, one-pass collector with the independent replay
      // audit, including trades. Never feed instance IDs into the detector.
      const detector = createMoveAnalysis(slot, slots[1 - index]);
      for (let n = Frames.FIRST_PLAYABLE; n <= last; ++n) detector.frame(frames[n], frames[n - 1]);
      const measured = detector.finish();
      assert.ok(measured && measured.length <= 48);
      for (const k of keys) {
        const move = keys.indexOf(k) + 2;
        const sum = field => measured.reduce((n, row) => n + (row[0] === move ? row[field] : 0), 0);
        assert.equal(sum(2), actual[k].starts);
        assert.equal(sum(3), actual[k].damage - actual[k].stillMissing + actual[k].adjustedOnly);
        summary.actionCountsChecked++;
        if (actual[k].starts !== slippi[k]) summary.actionCountsDifferent++;
        add(summary.moves[k], actual[k]);
        add(summary.totals, actual[k]);
      }
    }
    seen.add(key);
    summary.compared++;
  }
  for (const m of Object.values(summary.moves)) {
    assert.equal(m.starts, m.damage + m.likelyShield + m.interrupted + m.landing + m.uncertain + m.noContactSeen);
    assert.equal(m.damage - m.referenceOnly, m.liveDetected - m.liveOnly);
  }
  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2], limit = Number(process.argv[3] ?? 220);
  if (!folder || !Number.isSafeInteger(limit) || limit < 1) throw Error("Specify a month folder and optional file limit.");
  const source = fs.realpathSync(folder);
  if ([folder, source].some(p => path.resolve(p).split(path.sep).some(s => s.toLowerCase() === "spectate")))
    throw Error("Spectator folders are excluded.");
  console.log(JSON.stringify(study(source, limit)));
}
