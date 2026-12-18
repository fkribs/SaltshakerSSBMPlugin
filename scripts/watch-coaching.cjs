// Developer-only replay window. No live plugin, matchmaking or stats session.
const { app, BrowserWindow, screen, dialog } = require("electron");
const { execFileSync, execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const { createInterface } = require("node:readline");
const run = promisify(execFile);
// The parent console can disappear while Dolphin is still playing.
// Keep diagnostics independent from stdout/stderr, including renderer errors.
const trace = path.join(app.getPath("temp"), "saltshaker-coaching-preview.log");
function log(...args) {
  try {
    fs.appendFileSync(trace, [new Date().toISOString(), ...args].join(" ") + "\n");
  } catch { /* A locked or unwritable log must never interrupt playback. */ }
}
for (const pipe of [process.stdout, process.stderr]) {
  pipe?.on("error", error => { if (error.code !== "EPIPE") log(error.message); });
}
const launcher = path.join(process.env.APPDATA, "Slippi Launcher");
const client = path.join(__dirname, "../../SaltshakerClient/bridges");
const temp = fs.mkdtempSync(path.join(app.getPath("temp"), "ssbm-coach-"));
fs.mkdirSync(path.join(temp, "profile"));
app.setPath("userData", path.join(temp, "profile"));
app.on("window-all-closed", () => {}); // Gaps between cards must not stop playback.

async function main() {
  await app.whenReady();
  const { runFiles } = await import("./coaching-replay.mjs");
  const { playbackClock } = await import("./playback-clock.mjs");
  const { graphic } = await import("../src/coaching/overlay.mjs");
  const images = require("../src/coaching/cards.json");
  let args = process.argv.slice(2);
  if (!args.length) {
    const files = await dialog.showOpenDialog({ title: "Watch the last selected game with coaching",
      properties: ["openFile", "multiSelections"], filters: [{ name: "Slippi", extensions: ["slp"] }] });
    if (files.canceled) return app.quit();
    args = ["auto", ...files.filePaths.sort()];
  }
  const firstTip = args[0] === "--first-tip";
  const result = runFiles(firstTip ? args.slice(1) : args).at(-1);
  if (result.skipped) throw Error(result.skipped);
  const replay = path.resolve(result.file);
  const iso = JSON.parse(fs.readFileSync(path.join(launcher, "Settings"), "utf8")).settings.isoPath;
  const dolphin = path.join(launcher, "playback", "Slippi Dolphin.exe");
  for (const file of [iso, dolphin]) fs.accessSync(file);
  const helper = path.join(temp, "bounds.exe"), input = path.join(temp, "play.json");
  execFileSync(path.join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
    ["/nologo", "/optimize+", "/out:" + helper, path.join(__dirname, "PlaybackBounds.cs")], { windowsHide: true });
  const startFrame = firstTip && result.tips.length ? Math.max(-123, result.tips[0].frame - 600) : undefined;
  fs.writeFileSync(input, JSON.stringify({ mode: "normal", replay, startFrame, commandId: String(Date.now()) }));
  let focused = false;
  const layers = require(path.join(client, "windowLayers"))({ BrowserWindow, async bounds() {
    const { stdout } = await run(helper, [String(child.pid)], { windowsHide: true, timeout: 3000 });
    focused = !!stdout.trim();
    return focused ? screen.screenToDipRect(null, JSON.parse(stdout)) : null;
  } });
  const overlay = require(path.join(client, "pluginOverlay"))(() => layers);
  log("Playing", result.matchup, result.tips.length, "coaching cards");
  const child = spawn(dolphin, ["-b", "-e", iso, "-i", input, "--cout"],
    { cwd: path.dirname(dolphin), stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.resume();
  let received = false;
  const clock = playbackClock(result.tips, (tip, dim, frame) => {
    const elements = tip ? [graphic(images[tip.id][dim ? 0 : 1])] : [];
    overlay.replace("coach", elements).then(() => {
      if (tip && !dim) log(frame, tip.message, focused ? "playback focused" : "waiting for focus",
        BrowserWindow.getAllWindows().some(w => w.isVisible()) ? "visible" : "hidden");
    }).catch(error => log(error.message));
  });
  createInterface({ input: child.stdout }).on("line", line => {
    const frame = clock(line);
    if (frame != null && !received) {
      received = true;
      log("Playback frame stream started", frame);
    }
  });
  try {
    const [code] = await require("node:events").once(child, "close");
    log("Playback closed", code);
    if (!received && code) throw Error("Dolphin exited without completing playback. Exit code " + code);
  } finally {
    await overlay.close();
    layers.close();
    fs.unlinkSync(input);
    fs.unlinkSync(helper);
  }
  app.quit();
}

main().catch(error => {
  log(error.message);
  dialog.showErrorBox("Coaching replay", error.message);
  app.exit(1);
});
