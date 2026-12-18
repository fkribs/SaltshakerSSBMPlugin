const game = Object.freeze({
  processName: "Slippi Dolphin", windowTitle: "Dolphin", excludeFolder: "playback"
});
const port = 51441;

module.exports = function monitorSpectator(api) {
  const { app, network, notifications } = api.host;
  if (!app?.getStatus || !network?.isListening || !notifications?.show ||
      !["win32", "darwin"].includes(api.platform)) return () => {};

  let pending, warned, stopped = false, loggedFailure = false;
  function cancel() {
    clearTimeout(pending?.timer);
    pending = null;
  }
  function connected() {
    cancel();
    warned = null;
  }
  function disconnected() {
    // ENet retries emit additional disconnects. Keep the original grace period.
    if (stopped || pending) return;
    const job = pending = {};
    async function check() {
      try {
        const { session } = await app.getStatus(game);
        if (pending !== job) return;
        const missing = session && session !== warned && !(await network.isListening("udp", port));
        if (pending !== job) return;
        if (missing && session === job.previous) {
          api.log("[SSBMPlugin] No spectator listener on UDP " + port);
          const shown = await notifications.show("Can’t connect to Slippi",
            "Fully close Slippi Dolphin, then reopen it. If this continues, check spectating on UDP port 51441.");
          if (pending !== job) return;
          if (shown) warned = session;
        }
        job.previous = missing ? session : null;
        loggedFailure = false;
      } catch (error) {
        if (pending !== job) return;
        job.previous = null;
        if (!loggedFailure) api.log("[SSBMPlugin] Spectator check unavailable", error.message);
        loggedFailure = true;
        if (/Permission denied/.test(error.message)) return;
      }
      if (pending === job) job.timer = setTimeout(check, 15000);
    }
    job.timer = setTimeout(check, 15000);
  }
  const offConnect = api.on("dolphin:Connected", connected);
  const offDisconnect = api.on("dolphin:Disconnected", disconnected);
  disconnected();
  return () => {
    stopped = true;
    cancel();
    offConnect();
    offDisconnect();
  };
};
