const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: flush } = require("node:timers/promises");
const monitor = require("../src/spectator-health");

function setup(t, platform) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = new EventEmitter(), notices = [], targets = [], ports = [];
  let session, listening;
  const stop = monitor({ platform, log() {}, on(name, cb) {
    events.on(name, cb);
    return () => events.off(name, cb);
  }, host: {
    app: { getStatus(target) { targets.push(target); return { session }; } },
    network: { isListening(...args) { ports.push(args); return listening; } },
    notifications: { show(...args) { notices.push(args); return true; } }
  } });
  async function sample(id, open = false) {
    session = id;
    listening = open;
    t.mock.timers.tick(15000);
    await flush();
  }
  return { stop, events, notices, sample, targets, ports };
}

for (const os of ["win32", "darwin"]) {
  test(os + " requires repeated missing listener observations for one game", async t => {
    const { stop, events, notices, sample, targets, ports } = setup(t, os);
    await sample(null);
    assert.equal(ports.length, 0);
    await sample("first");
    await sample("first", true);
    await sample("first");
    await sample("second");
    assert.equal(notices.length, 0);
    events.emit("dolphin:Disconnected");
    await sample("second");
    await sample("second");
    assert.equal(notices.length, 1);
    assert.match(notices[0][1], /close Slippi Dolphin.*51441/);
    assert.deepEqual(targets[0], { processName: "Slippi Dolphin", windowTitle: "Dolphin", excludeFolder: "playback" });
    assert.deepEqual(ports[0], ["udp", 51441]);
    await sample("third");
    await sample("third");
    assert.equal(notices.length, 2);
    stop();
    assert.equal(events.eventNames().length, 0);
  });
}
test("recovery and disposal invalidate outstanding results", async t => {
  const { stop, events, notices, sample, targets } = setup(t, "win32");
  await sample("one");
  let finish;
  await sample("one", new Promise(resolve => { finish = resolve; }));
  events.emit("dolphin:Connected");
  finish(false);
  await flush();
  await sample("one");
  assert.equal(targets.length, 2);
  events.emit("dolphin:Disconnected");
  await sample("one");
  assert.equal(notices.length, 0);
  await sample("one", new Promise(resolve => { finish = resolve; }));
  stop();
  finish(false);
  await flush();
  await sample("one");
  assert.equal(notices.length, 0);
  assert.equal(targets.length, 4);
});
test("older hosts can run without status support", () => {
  monitor({ platform: "darwin", host: {} })();
});
