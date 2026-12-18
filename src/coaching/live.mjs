import { createCoach } from "./engine.mjs";
import { createPresentation } from "./overlay.mjs";

// Share the host's finalized snapshot with stats. Either consumer can stop
// independently (e.g. a duplicate stats draft or an ineligible queue).
export function liveFeed(api, stats, identity) {
  const view = createPresentation(api);
  let coach, collecting = false, coaching = false;
  function reset() {
    coaching = false;
    coach?.abort();
  }
  function setEnabled(enabled) {
    if (enabled === Boolean(coach)) return;
    reset();
    coach = enabled ? createCoach(identity, view.display, view.clear, undefined,
      record => api.log("[SSBMPlugin] Coach", JSON.stringify(record))) : undefined;
  }
  function process(method, input) {
    try {
      coaching = coach[method](input);
    } catch (error) {
      reset();
      api.log("[SSBMPlugin] Coaching unavailable:", error.message);
    }
  }
  const handlers = {
    start(settings) {
      if (coach) process("start", settings);
      if (coaching) api.log("[SSBMPlugin] Coach game started", settings.matchInfo.gameNumber);
      collecting = stats.start(settings);
      return collecting || coaching;
    },
    frame(input) {
      if (coaching) process("frame", input);
      if (collecting) collecting = stats.frame(input);
      return collecting || coaching;
    },
    end(...args) {
      if (coaching) coach.end(...args);
      coaching = false;
      if (collecting) stats.end(...args);
      collecting = false;
    },
    abort() {
      reset();
      stats.abort();
      collecting = false;
    }
  };
  return { handlers, setEnabled, reset };
}
