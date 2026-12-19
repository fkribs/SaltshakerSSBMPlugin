# SSBM live coaching

Enable **Toggle Coaching Overlay** beside the rank setting before starting a game. Turning it off clears the active card. Settings live in the SaltshakerPlugins catalog under `catalog/plugins/slippi-ssbm.json`. The plugin shares the host's finalized stats frame subscription and sends no coaching data outside the plugin.

Live and replay analysis accept Unranked and Direct singles on six standard stages. Ranked, unknown queues and ambiguous identities stay silent. The engine aborts on missing playable frames. The next numbered game in the same match can reuse opponent tendencies when both identities and characters match. Only completed games seed memory. The last two or three observations can carry over once, with at least two new observations required. The card identifies evidence spanning both games.

## Watch a replay on Windows

With the Slippi Launcher playback build and configured ISO, double-click **Watch-Coaching.cmd**. Choose a replay or select consecutive replays to watch the last one with rematch history. The picker sorts files by path, which works for Slippi's timestamped filenames. Keep the playback window focused and use windowed or borderless mode. The preview shows coaching only, with no rank queries, voice, stats submission or live Dolphin connection.

The development launcher needs Node dependencies installed in this checkout and the sibling SaltshakerClient checkout, including its Electron runtime. It compiles a temporary window bounds helper with the Windows .NET Framework compiler. It reads the local Slippi account for port selection. The helper follows only the playback process it launched. The preview uses Dolphin's frame output to follow pauses and seeks. Close playback Dolphin to exit the preview.

## Inspect a coaching session

Use `auto` on Windows for your Slippi account, or specify a physical port (1–4). Pass files in chronological order.

```sh
node scripts/check-coaching.mjs auto first.slp second.slp --debug
node scripts/check-coaching.mjs 1 game.slp
npm test
npm run build
```

The runner prints one JSON object per game with elapsed game time, Slippi frame, selected text and engine processing time excluding decoding and rendering. Debug output includes each candidate's final decision. Live diagnostics use the host's local log under `[SSBMPlugin] Coach`. A selected card and an accepted overlay request are logged separately. Renderer acceptance cannot prove that the game had focus or that a player saw a card.

## Detection and tuning

- Ledge drops resolve on landing, interruption or timeout. Regrabs do not count as exits. An aerial must start within 45 frames of the drop.
- Landing warnings require an opponent hit or grab during or directly out of landing lag. Shield grabs require simultaneous shield and aerial hitlag, followed by a direct grab from guard. Pressure jumps are measured after recent shield contact or hitstun at close range.
- L-cancel streaks can recover after a poor six-attempt window. Unpunished roll repetition alone stays silent.
- The scheduler favors respawns and separated neutral play. Thresholds live in `src/coaching/detectors.mjs`, timing in `src/coaching/scheduler.mjs`. Evidence expires after 90 seconds of gameplay for local habits and 180 for opponents. Live presentation also uses a wall-clock timeout if frames stall.

After changing card copy or counts, regenerate the stored PNGs with `pwsh -File scripts/coaching-cards.ps1` on Windows with Segoe UI. Normal builds use the stored assets on all platforms.

## Situational feedback

`src/coaching/position.mjs` uses normalized horizontal position on supported stages. Its open-play filter excludes recent contact, hitstun, invulnerability, recovery and several committed states. A player has the inside position when closer to center by more than 10% of the stage half-width. Every 60 eligible frames form one sample. A player receives credit for that sample with at least 36 inside frames. The center card requires 8 of 12 samples within one minute. This measures spacing and cannot establish who is winning.

A roll warning counts the first hit or normal grab through 12 frames after exit, stopping at the next roll. Direction alone requires at least two unfavorable outcomes in four matching rolls. The coach compares both players' distance to center at the start and final frame of a roll. A switch must cross the stage-relative dead band in both directions. Three switches in four rolls of the same direction can earn a card. A subsequent jump beyond the edge does not count. An immediate punishment prevents credit for a gain. Clean hits and interruptions of aerials and dash attacks use the first outcome during the attack or on the transition out. Trades are ambiguous.

## Attack feedback

The coach checks standard tilts, smashes, aerials and dash attacks. Opponent warnings require four of five starts dealing damage with a matching move ID and victim hitlag. Multi-hit moves count once. Trades can count as connections. For a more specific warning, the last three punishments of a roll, landing or pressure jump within 150 seconds must all match the same move. The denominator here is punished instances only. The normal quiet-play and respawn gates still apply.

Four nearby non-contact attempts can prompt a spacing check on an aerial or dash attack. Both players must be over the stage and within 30 units after startup begins. Distant swings are ignored. Shield contact, ambiguous hitlag, interruptions and hits break the miss streak. A missed attack does not imply a wasted move.

Center, opponent tech, ledge and attack trends can survive one exception if the updated count still qualifies. The exception never extends the original expiry. Move-specific L-cancel cards use four successes or misses in five matching landings. Warnings and praise have separate five-minute session cooldowns across all aerials. A same-game recovery can still follow a warning. Pass multiple replays together to test session behavior.

## Timing and match review

Cards last five seconds, with at least 15 seconds between starts and at most ten per game. Unrelated candidates can wait up to 22 seconds, subject to evidence expiry. Respawns are preferred. In neutral the coach checks separation, closing speed and recent special states. This cannot guarantee a quiet five seconds or track every projectile.

A move can earn praise on three clean hits in four attempts (aerials use five, with fewer than two interruptions). The first normal attack started within 15 frames of an inward roll also gets a move-specific follow-up window. Three distinct attacks landing without damage taken, spaced at most four seconds apart, can earn streak credit. This makes no guarantee of a true combo. A hit on a missed tech must land while the opponent is still down within 30 frames. The last-hit card checks two consecutive opposing stocks for the same credited standard attack within two seconds of the KO.

Completed games can include up to three timestamped examples missed during play, with a positive example first when available. These describe earlier windows, including patterns that subsequently changed. The live plugin logs them and requests one desktop notification through the existing host permission. Host notification limits apply. Replay diagnostics include them in the separate recap array. No replay frames are stored by the coach.

## Yoshi against Fox

Only eligible local Yoshi vs. Fox singles use this profile. Matchup options are adapted from [The Yoshi Guide](https://www.theyoshiguide.com/matchups/fox), especially [tech chasing](https://www.theyoshiguide.com/matchups/fox/advantage-fox/techchasing-fox), [defense](https://www.theyoshiguide.com/matchups/fox/disadvantage-fox) and [edgeguards](https://www.theyoshiguide.com/matchups/fox/advantage-fox/edgeguard-fox). Thresholds are heuristics. No external service runs during a game.

- The scheduler considers a stock goal only in quiet neutral with an empty queue, before the first exchange or after 35 seconds without a card. It checks current Fox percent at selection time. Approximate breakpoints are 18, 23, 30, 40 and 80 percent. At most two goals per game and one per Fox stock. No goal enters the recap.
- The profile splits platform and floor get-ups. It recognizes roll catches, up-air extensions, platform egg coverage, airborne reversals and egg interceptions using action transitions and damage attribution. A route is an observation, not proof of an unavoidable combo, intent or input timing. Egg cards require a nearby projectile owned by Yoshi.
- A tactical reminder generally takes three matching outcomes in four attempts, with the latest supporting the advice. Jump origin, height and horizontal movement help separate low approaches, high drills and retreating bairs. Side-B and up-B outcomes are grouped by starting height and remaining jump. No reachability or DI prediction is attempted. Samples expire and fresh profile windows start each game. Only the existing rematch evidence can carry over.
- The drill check merges multiple hits. If at least three of five damaging drills lead to shine within 25 frames and at least two further conversions have been observed, the coach can suggest trying SDI away on shine. It separately checks for another damaging follow-up within 45 frames. Improvement praise requires a selected warning, a sufficiently high baseline and at most one hit in four new comparable samples. It never infers that SDI was attempted.
- Run the normal replay checker with --debug to see yf: card IDs and the first evidence frame. Queued tactical and positive examples can appear later than the exchange. Use the card's created frame to locate the end of the evidence.
