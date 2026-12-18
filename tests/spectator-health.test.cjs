const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: flush } = require("node:timers/promises");
const monitor = require("../src/spectator-health");

function setup(t, platform = "win32") {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = new EventEmitter(), stops = [], exclusions = [], targets = [];
  let session, listening;
  const state = { excluded: false };
  const dispose = monitor({ platform, log() {}, on(name, cb) {
    events.on(name, cb);
    return () => events.off(name, cb);
  }, stop(reason) { stops.push(reason); }, host: {
    app: { getStatus(target) { targets.push(target); return { session }; } },
    network: {
      isListening(protocol, port) {
        assert.equal(protocol, "udp");
        assert.equal(port, 51441);
        return typeof listening === "function" ? listening() : listening;
      },
      isExcluded(...args) {
        exclusions.push(args);
        if (state.excluded instanceof Error) throw state.excluded;
        return state.excluded;
      }
    }
  } });
  async function sample(id, open = false) {
    session = id;
    listening = open;
    t.mock.timers.tick(15000);
    await flush();
  }
  return { dispose, events, stops, sample, targets, exclusions, state };
}

test("confirmed Windows exclusion recommends restarting the computer and stops once", async t => {
  const { dispose, events, stops, sample, targets, exclusions, state } = setup(t);
  await sample(null);
  await sample(null);
  await sample("first");
  await sample("first", true);
  await sample("first");
  await sample("second");
  assert.equal(stops.length, 0);
  state.excluded = true;
  events.emit("dolphin:Disconnected");
  await sample("second");
  events.emit("dolphin:Disconnected");
  await sample("second");
  assert.deepEqual(exclusions, [["udp", 51441], ["udp", 51441]]);
  assert.deepEqual(targets[0], { processName: "Slippi Dolphin", windowTitle: "Dolphin", excludeFolder: "playback" });
  assert.equal(stops.length, 1);
  assert.match(stops[0], /Windows.*51441.*Restart your computer/);
  dispose();
  assert.equal(events.eventNames().length, 0);
});

for (const [platform, excluded] of [["darwin", true], ["win32", false], ["win32", new Error("Permission denied")]]) {
  test(platform + " missing listener without a confirmed exclusion (" + excluded + ")", async t => {
    const { state, sample, stops, exclusions } = setup(t, platform);
    state.excluded = excluded;
    await sample("one");
    await sample("one");
    assert.equal(stops.length, 1);
    assert.match(stops[0], /close Dolphin/);
    assert.doesNotMatch(stops[0], /Windows|computer/);
    assert.equal(exclusions.length, platform === "darwin" ? 0 : 2);
  });
}

test("a listener that never connects gets a minute of retries", async t => {
  const { stops, sample } = setup(t);
  for (let i = 0; i < 4; i++) await sample("one", true);
  assert.equal(stops.length, 0);
  await sample("one", true);
  assert.equal(stops.length, 1);
});

test("a recovered port at final recheck cancels the stop", async t => {
  const { sample, stops, dispose } = setup(t);
  await sample("one");
  let count = 0;
  await sample("one", () => ++count === 2);
  assert.equal(count, 2);
  assert.equal(stops.length, 0);
  dispose();
});

test("recovery and disposal invalidate outstanding exclusion results", async t => {
  const { dispose, events, stops, sample, state } = setup(t);
  for (const action of [() => events.emit("dolphin:Connected"), dispose]) {
    state.excluded = false;
    events.emit("dolphin:Disconnected");
    await sample("one");
    let finish;
    state.excluded = new Promise(resolve => { finish = resolve; });
    await sample("one");
    action();
    finish(true);
    await flush();
    await sample("one");
    assert.equal(stops.length, 0);
  }
});
test("older hosts can run without status support", () => {
  monitor({ platform: "darwin", host: {} })();
});

test("a reservation blocks startup without a game only if the port has no listener", async t => {
  const { state, sample, stops, events } = setup(t);
  state.excluded = true;
  await sample(null, true);
  assert.equal(stops.length, 0);
  events.emit("dolphin:Connected");
  events.emit("dolphin:Disconnected");
  await sample(null);
  assert.equal(stops.length, 1);
  assert.match(stops[0], /Restart your computer/);
});
