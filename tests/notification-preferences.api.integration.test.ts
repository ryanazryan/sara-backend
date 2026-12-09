import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { createSession } from "../src/services/session.service.js";
import { dispatchNotifications } from "../src/services/notification.service.js";
import {
  NotificationSendError,
  type NotificationSender,
} from "../src/services/notification-provider.service.js";
import { DEFAULT_NOTIFICATION_PREFERENCES as defaults } from "../src/validators/notification-preferences.validators.js";

type Envelope = { success: boolean; data: unknown; message?: string };
type Delivery = RowDataPacket & {
  status: string;
  attempts: number;
  lastErrorCode: string | null;
  future: number;
  leaseUntil: unknown;
};
const path = "/api/notifications/preferences";
test("notification preferences API and worker enforce current account policy on real MySQL", async () => {
  const [db] = await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  if (db[0]?.db !== "sara_migration_test") {
    await pool.end();
    throw Error("Refusing non-test database");
  }
  const owners: number[] = [];
  const server = app.listen(0, "127.0.0.1");
  try {
    if (!server.listening) await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = async (method: string, url: string, token?: string, body?: unknown) => {
      const r = await fetch(base + url, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, body: (await r.json()) as Envelope };
    };
    async function fixture() {
      const [u] = await pool.execute<ResultSetHeader>(
        "INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",
        ["Preference test", randomUUID() + "@example.test", "test-only-hash"],
      );
      owners.push(u.insertId);
      const session = await createSession(u.insertId, 0, {
        deviceName: "test",
        platform: "android",
      });
      if (session.kind !== "ok") throw Error("Session creation failed");
      return { id: u.insertId, token: session.data.token };
    }
    const a = await fixture(),
      b = await fixture();
    const get = (token = a.token) => call("GET", path, token);
    const patch = (body: unknown, token = a.token) => call("PATCH", path, token, body);
    const saved = async (body: unknown, token = a.token) => {
      const r = await patch(body, token);
      assert.equal(r.status, 200, r.body.message ?? "Expected HTTP 200");

      return r.body.data;
    };
    const count = async (owner: number) => {
      const [r] = await pool.execute<RowDataPacket[]>(
        "SELECT COUNT(*) AS total FROM user_notification_preferences WHERE idPengguna=?",
        [owner],
      );
      return Number(r[0].total);
    };
    assert.equal((await call("GET", path)).status, 401);
    assert.equal((await call("PATCH", path, undefined, {})).status, 401);
    assert.deepEqual((await get()).body.data, defaults);
    assert.equal(await count(a.id), 0);
    for (const body of [
      {},
      { idPengguna: b.id },
      { pushEnabled: 1 },
      { timeZone: "Mars/Olympus" },
      { quietHoursEnabled: true },
      { quietHoursEnd: "22:00" },
    ])
      assert.equal((await patch(body)).status, 422);
    assert.equal(await count(a.id), 0);
    const concurrent = await Promise.all([
      patch({ pushEnabled: false }),
      patch({ activityRemindersEnabled: false }),
    ]);
    assert.ok(concurrent.every((r) => r.status === 200));
    assert.deepEqual((await get()).body.data, {
      ...defaults,
      pushEnabled: false,
      activityRemindersEnabled: false,
    });
    assert.equal(await count(a.id), 1);
    assert.deepEqual((await get(b.token)).body.data, defaults);
    assert.equal(await count(b.id), 0);
    await saved({ activityRemindersEnabled: true });
    console.log(
      "PASS lazy defaults, strict validation, owner isolation and concurrent partial updates",
    );
    async function device(token: string) {
      const fcmToken = `mock-pref-${randomUUID()}`;
      const r = await call("POST", "/api/devices", token, {
        installationId: `pref-${randomUUID()}`,
        platform: "android",
        notificationPermission: "GRANTED",
        fcmToken,
      });
      assert.equal(r.status, 201);
      return fcmToken;
    }
    const a1 = await device(a.token),
      a2 = await device(a.token),
      b1 = await device(b.token);
    async function reminder(owner: number) {
      const [activity] = await pool.execute<ResultSetHeader>(
        "INSERT INTO Aktivitas(idPengguna,namaAktivitas,status) VALUES (?,?,'TO DO')",
        [owner, "Preference fixture"],
      );
      const [r] = await pool.execute<ResultSetHeader>(
        `INSERT INTO activity_reminders(idAktivitas,triggerAt,expiresAt,status,createdAt,updatedAt)
        VALUES (?,DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 SECOND),DATE_ADD(UTC_TIMESTAMP(),INTERVAL 1 HOUR),'PENDING',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))`,
        [activity.insertId],
      );
      return r.insertId;
    }
    const deliveries = async (id: number) => {
      const [r] = await pool.execute<Delivery[]>(
        "SELECT status,attempts,lastErrorCode,(nextAttemptAt>UTC_TIMESTAMP(6)) AS future,leaseUntil FROM notification_deliveries WHERE idReminder=? ORDER BY idDevice",
        [id],
      );
      return r;
    };
    const forceReady = async (id: number) => {
      await pool.execute(
        "UPDATE notification_deliveries SET nextAttemptAt=UTC_TIMESTAMP(6) WHERE idReminder=? AND status IN ('QUEUED','RETRY')",
        [id],
      );
    };
    const expire = async (id: number) => {
      await pool.execute(
        "UPDATE activity_reminders SET expiresAt=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 SECOND) WHERE idReminder=?",
        [id],
      );
    };
    const all = async (id: number, n: number, status: string, attempts: number, code?: string) => {
      const rows = await deliveries(id);
      assert.equal(rows.length, n);
      assert.ok(
        rows.every(
          (r) =>
            r.status === status &&
            r.attempts === attempts &&
            (code === undefined || r.lastErrorCode === code) &&
            r.leaseUntil === null,
        ),
        JSON.stringify(rows),
      );
    };
    const sent: Array<{ token: string; reminderId: string }> = [];
    const sender: NotificationSender = async (p) => {
      sent.push({ token: p.token, reminderId: p.data.reminderId });
      return `mock:${randomUUID()}`;
    };
    const sentFor = (id: number) =>
      sent
        .filter((s) => s.reminderId === String(id))
        .map((s) => s.token)
        .sort();
    const disabled = await reminder(a.id),
      allowed = await reminder(b.id);
    await dispatchNotifications(sender);
    await all(disabled, 2, "SKIPPED", 0, "PUSH_DISABLED");
    await all(allowed, 1, "ACCEPTED", 1);
    assert.deepEqual(sentFor(disabled), []);
    assert.deepEqual(sentFor(allowed), [b1]);
    const [inbox] = await pool.execute<RowDataPacket[]>(
      "SELECT i.idInbox,r.status FROM notification_inbox i JOIN activity_reminders r ON r.idReminder=i.idReminder WHERE i.idReminder=?",
      [disabled],
    );
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].status, "DUE");
    await saved({ pushEnabled: true });
    await dispatchNotifications(sender);
    assert.deepEqual(sentFor(disabled), []);
    await saved({ activityRemindersEnabled: false });
    const muted = await reminder(a.id);
    await dispatchNotifications(sender);
    await all(muted, 2, "SKIPPED", 0, "ACTIVITY_REMINDERS_DISABLED");
    assert.deepEqual(sentFor(muted), []);
    await saved({ activityRemindersEnabled: true });
    console.log(
      "PASS master and reminder toggles, multi-device enforcement, no replay, unaffected inbox and other account",
    );
    // Create a wide quiet window centered around database UTC now, not a fixed clock.
    const [clock] = await pool.query<RowDataPacket[]>(
      "SELECT DATE_FORMAT(UTC_TIMESTAMP(),'%H:%i') AS hm",
    );
    const hm = String(clock[0].hm);
    const m = Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
    const hhmm = (v: number) => {
      const n = (v + 1440) % 1440;
      return String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
    };
    const quiet = {
      quietHoursEnabled: true,
      timeZone: "UTC",
      quietHoursStart: hhmm(m - 90),
      quietHoursEnd: hhmm(m + 90),
    };
    await saved(quiet);
    assert.equal((await patch({ timeZone: null })).status, 422);
    assert.equal((await patch({ quietHoursEnd: quiet.quietHoursStart })).status, 422);
    const deferred = await reminder(a.id);
    await dispatchNotifications(sender);
    await all(deferred, 2, "QUEUED", 0, "QUIET_HOURS");
    assert.ok((await deliveries(deferred)).every((r) => r.future === 1));
    await forceReady(deferred);
    await dispatchNotifications(sender);
    await all(deferred, 2, "QUEUED", 0, "QUIET_HOURS");
    assert.deepEqual(sentFor(deferred), []);
    await saved({ quietHoursEnabled: false });
    await forceReady(deferred);
    await dispatchNotifications(sender);
    await all(deferred, 2, "ACCEPTED", 1);
    assert.deepEqual(sentFor(deferred), [a1, a2].sort());
    console.log(
      "PASS quiet hours defer without attempts, repeated deferral, resume after preference change",
    );
    const retry = await reminder(a.id);
    await dispatchNotifications(async (p) => {
      if (p.data.reminderId === String(retry))
        throw new NotificationSendError("FCM_UNAVAILABLE", true);
      return sender(p);
    });
    await all(retry, 2, "RETRY", 1, "FCM_UNAVAILABLE");
    await saved(quiet);
    await forceReady(retry);
    await dispatchNotifications(sender);
    await all(retry, 2, "RETRY", 1, "QUIET_HOURS");
    assert.deepEqual(sentFor(retry), []);
    await expire(retry);
    await saved({ quietHoursEnabled: false });
    await forceReady(retry);
    await dispatchNotifications(sender);
    await all(retry, 2, "SKIPPED", 1);
    assert.deepEqual(sentFor(retry), []);
    console.log("PASS retry budget preserved and expired deferred reminder skipped");
    const race = await reminder(a.id);
    let calls = 0;
    await dispatchNotifications(async (p) => {
      if (p.data.reminderId === String(race)) {
        calls++;
        await saved({ pushEnabled: false });
      }
      return sender(p);
    });
    const rows = await deliveries(race);
    assert.equal(calls, 1);
    assert.deepEqual(rows.map((r) => r.status).sort(), ["ACCEPTED", "SKIPPED"]);
    assert.equal(rows.find((r) => r.status === "SKIPPED")?.attempts, 0);
    assert.equal(rows.find((r) => r.status === "SKIPPED")?.lastErrorCode, "PUSH_DISABLED");
    console.log("PASS fresh pre-send preferences after queue and first device dispatch");
    // Already queued retry is skipped immediately even if nextAttemptAt is in future.
    await saved({ pushEnabled: true });
    const queuedRetry = await reminder(a.id);
    await dispatchNotifications(async (p) => {
      if (p.data.reminderId === String(queuedRetry))
        throw new NotificationSendError("FCM_UNAVAILABLE", true);
      return sender(p);
    });
    await saved({ pushEnabled: false });
    await dispatchNotifications(sender);
    await all(queuedRetry, 2, "SKIPPED", 1, "PUSH_DISABLED");
    console.log("PASS disabled preference suppresses queued retries before their next attempt");
    await saved({ pushEnabled: true });
    await saved(quiet);
    const stale = await reminder(a.id);
    await dispatchNotifications(sender);
    await all(stale, 2, "QUEUED", 0, "QUIET_HOURS");
    await pool.execute(
      "UPDATE activity_reminders SET dueAt=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 25 HOUR),expiresAt=NULL WHERE idReminder=?",
      [stale],
    );
    await saved({ quietHoursEnabled: false });
    await forceReady(stale);
    await dispatchNotifications(sender);
    await all(stale, 2, "SKIPPED", 0);
    assert.deepEqual(sentFor(stale), []);
    console.log("PASS deferred delivery cannot exceed existing 24-hour cutoff");
    // Pause a sender while a second dispatch runs. One claim per delivery;
    // no transaction or row lock is held across the provider call.
    const parallel = await reminder(a.id);
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>((r) => {
        entered = r;
      }),
      gate = new Promise<void>((r) => {
        release = r;
      });
    const one = dispatchNotifications(async (p) => {
      if (p.data.reminderId === String(parallel)) {
        entered();
        await gate;
      }
      return sender(p);
    }, 1);
    try {
      await Promise.race([
        started,
        one.then(() => {
          throw Error("Expected fixture claim");
        }),
      ]);
      await dispatchNotifications(sender);
    } finally {
      release();
      await one;
    }
    await all(parallel, 2, "ACCEPTED", 1);
    assert.deepEqual(sentFor(parallel), [a1, a2].sort());
    console.log("PASS concurrent workers claim distinct deliveries without duplicate sends");
  } finally {
    try {
      await new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      );
    } finally {
      try {
        for (const owner of owners) {
          await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?", [owner]);
          await pool.execute("DELETE FROM Kegiatan WHERE idPengguna=?", [owner]);
          await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?", [owner]);
        }
      } finally {
        await pool.end();
      }
    }
  }
});
