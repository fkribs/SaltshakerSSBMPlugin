const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const plugin = require("../src");

test("local finalized inputs trigger stable slots on press and reset between games", async () => {
  const events = new EventEmitter();
  const slots = [];
  const instance = Object.create(plugin);
  await instance.onInit({
    log() {},
    on(name, listener) {
      events.on(name, listener);
      return () => events.off(name, listener);
    },
    host: {
      file: { readJson: async () => ({ uid: "local", connectCode: "TEST#123" }) },
      dolphin: { subscribe: async ({ events }) => assert.ok(events.includes("PlayerInput")) },
    },
    sendEvent(name, { slotId }) { assert.equal(name, "overlayInput"); slots.push(slotId); },
  });
  function input(physicalButtons, userId = "local", connectCode = "TEST#123") {
    events.emit("dolphin:PlayerInput", { physicalButtons, userId, connectCode });
  }
  input(0x100);
  input(8);
  input(0, "opponent");
  input(8);
  input(0);
  input(9, "", "test#123");
  input(4);
  input(2);
  events.emit("dolphin:GameStart", {});
  input(2);
  await instance.onDispose();
  input(8);
  assert.deepEqual(slots, ["up", "left", "up", "down", "right", "right"]);
});
