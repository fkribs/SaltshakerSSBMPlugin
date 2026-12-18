import images from "./cards.json" with { type: "json" };

export function graphic(image) {
  return { image, aspectRatio: 4 / 3, x: 0.035, y: 0.036, width: 0.28, height: 0.1 };
}

// One top-left layer inside the 4:3 viewport, ending before the first
// badge (x=.326). A single translucent step avoids per-frame repaints.
export function createPresentation(api) {
  let active;
  async function paint(image) {
    try {
      await api.host.overlay.replace("coach", image ? [graphic(image)] : []);
      return true;
    } catch (error) {
      api.log("[SSBMPlugin] Coaching overlay:", error.message);
    }
  }
  function clear() {
    if (!active) return;
    active.forEach(clearTimeout);
    active = null;
    return paint();
  }
  function display(tip, now, frames) {
    clear();
    const [dim, full] = images[tip.id];
    const ms = frames * 1000 / 60;
    paint(dim).then(ok => api.log?.("[SSBMPlugin] Coach", JSON.stringify({ id: tip.id, frame: now,
      status: ok ? "overlay accepted" : "overlay failed" })));
    active = [
      setTimeout(() => paint(full), 120),
      setTimeout(() => paint(dim), ms - 150),
      setTimeout(clear, ms)
    ];
  }
  return { display, clear };
}
