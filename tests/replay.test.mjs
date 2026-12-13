import test from "node:test";
import assert from "node:assert/strict";
import { ownsReplay } from "../src/replay.mjs";
import { replayIdentity } from "../src/stats.mjs";

const me = { uid: "CaseSensitiveID", connect_code: "mine＃123" };
const local = { userId: me.uid, connectCode: "MINE#123" };
const other = { userId: "opponent", connectCode: "RIVAL#123" };

test("import requires all configured identifiers on one player, regardless of port", () => {
  const identity = replayIdentity(me);
  assert.deepEqual(identity, { uid: me.uid, connectCode: local.connectCode });
  assert.ok(ownsReplay([local, other], identity));
  assert.ok(ownsReplay([other, local], identity));
  assert.ok(ownsReplay([local, other], { uid: me.uid }));
  assert.ok(ownsReplay([local, other], { connectCode: " mine#123 " }));
  assert.ok(!ownsReplay([local, other], {}));
  for (const players of [
    [other], [local, local], [local, { ...other, connectCode: local.connectCode }],
    [{ ...local, userId: me.uid.toUpperCase() }, other],
    [{ ...local, connectCode: other.connectCode }, { ...other, connectCode: local.connectCode }],
    [{ userId: me.uid }, other], [{ connectCode: local.connectCode }, other],
    [{ ...local, connectCode: "OTHER#1" }, other], [{ ...local, userId: "another" }, other]
  ]) assert.equal(ownsReplay(players, identity), false);
});
