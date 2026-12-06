import assert from "node:assert/strict";
import { test } from "node:test";
import { activityReadModel, canTransitionActivity, isActivityStatus, isTerminalActivity } from "../src/services/activity-lifecycle.service.js";
import { parseAktivitas } from "../src/validators/activity.validators.js";
import { parseActivityCreate } from "../src/validators/activity-create.validators.js";

test("canonical status and explicit reopen policy", () => {
  for (const status of ["TO DO", "IN PROGRESS", "DONE", "CANCELLED"]) assert.equal(isActivityStatus(status), true);
  assert.equal(isActivityStatus("Selesai"), false);
  assert.equal(parseAktivitas({ status: "Selesai" }, true).ok, false);
  assert.equal(canTransitionActivity("TO DO", "DONE"), true);
  assert.equal(canTransitionActivity("DONE", "DONE"), true);
  assert.equal(canTransitionActivity("DONE", "IN PROGRESS"), false);
  assert.equal(canTransitionActivity("DONE", "TO DO"), true);
  assert.equal(canTransitionActivity("CANCELLED", "DONE"), false);
  assert.equal(canTransitionActivity("legacy", "TO DO"), true);
  assert.equal(isTerminalActivity("done"), true);
});
test("terminal creation cannot configure inline reminder; read model is boolean", () => {
  const time = new Date(Date.now() + 3600000).toISOString();
  assert.equal(parseActivityCreate({ namaAktivitas: "x", status: "DONE", waktuMulai: time, reminder: { triggerAt: time } }).ok, false);
  assert.deepEqual(activityReadModel({ id: 1, hasReminder: 1 }), { id: 1, hasReminder: true });
  assert.deepEqual(activityReadModel({ id: 1, hasReminder: 0 }), { id: 1, hasReminder: false });
});
