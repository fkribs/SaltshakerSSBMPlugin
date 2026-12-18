const game = Object.freeze({
  processName: "Slippi Dolphin", windowTitle: "Dolphin", excludeFolder: "playback"
});
const port = 51441;
const sampleMs = 15000;
const reserved = "Windows has reserved UDP port 51441, which Slippi needs for spectating. Restart your computer, then start the SSBM plugin again.";
const unavailable = "Saltshaker couldn’t connect to Slippi on UDP port 51441. Fully close Dolphin, check that spectating is enabled on that port, then reopen Dolphin and start the SSBM plugin again.";

module.exports = function monitorSpectator(api) {
  const { app, network } = api.host;
  if (!app?.getStatus || !network?.isListening || !api.stop ||
      !["win32", "darwin"].includes(api.platform)) return () => {};

  let pending, stopped = false;
  function cancel() {
    clearTimeout(pending?.timer);
    pending = null;
  }
  async function excluded() {
    if (api.platform !== "win32" || !network.isExcluded) return false;
    try { return await network.isExcluded("udp", port); }
    catch (error) {
      api.log("[SSBMPlugin] Port exclusion check unavailable", error.message);
      return false;
    }
  }
  async function failure(job) {
    // An explicit OS reservation can prevent even a future game from binding.
    // Check once per outage while waiting for Dolphin. An idle port alone is normal.
    if (!job.checkedReservation) {
      job.checkedReservation = true;
      if (await excluded() && pending === job && !await network.isListening("udp", port)) return reserved;
    }
    if (pending !== job) return;
    const { session } = await app.getStatus(game);
    if (pending !== job) return;
    if (!session || session !== job.session) {
      job.session = session;
      job.samples = job.missing = 0;
    }
    if (!session) return;

    const listening = await network.isListening("udp", port);
    if (pending !== job) return;
    job.missing = listening ? 0 : job.missing + 1;
    // Another process can occupy the port. Give ENet a minute to connect
    // when a listener exists, or two consecutive samples when it is missing.
    if (++job.samples < 5 && job.missing < 2) return;
    const blocked = await excluded();
    if (pending !== job) return;
    const current = await app.getStatus(game);
    if (pending !== job) return;
    if (current.session !== session) {
      job.session = null;
      return;
    }
    if (!listening && await network.isListening("udp", port)) {
      job.missing = job.samples = 0;
      return;
    }
    return blocked ? reserved : unavailable;
  }
  function disconnected() {
    // Repeated ENet retries must not reset the grace period.
    if (stopped || pending) return;
    const job = pending = {};
    async function check() {
      if (pending !== job) return;
      try {
        const reason = await failure(job);
        if (pending !== job) return;
        job.loggedFailure = false;
        if (reason) {
          api.log("[SSBMPlugin] Stopping plugin.", reason);
          stopped = true;
          cancel();
          await api.stop(reason);
        }
      } catch (error) {
        job.session = null;
        if (!job.loggedFailure) api.log("[SSBMPlugin] Spectator check unavailable", error.message);
        job.loggedFailure = true;
      } finally {
        if (pending === job) job.timer = setTimeout(check, sampleMs);
      }
    }
    job.timer = setTimeout(check, sampleMs);
  }
  const offConnect = api.on("dolphin:Connected", cancel);
  const offDisconnect = api.on("dolphin:Disconnected", disconnected);
  disconnected();
  return () => {
    stopped = true;
    cancel();
    offConnect();
    offDisconnect();
  };
};
