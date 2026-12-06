import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import pool from "../src/config/database.js";
import app from "../src/app.js";
import { hashPassword, issueAccessToken } from "../src/services/auth.service.js";
import { refreshTokenDigest } from "../src/services/session-token.service.js";

after(async () => { await pool.end(); });
test("session lifecycle, refresh rotation/reuse, concurrency, ownership and password change", async () => {
  assert.equal(process.env.DB_NAME, "sara_migration_test");
  const [database] = await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  assert.equal(database[0]?.db, "sara_migration_test");
  process.env.JWT_SECRET ??= "test-only-secret-0123456789-abcdefghijklmnopqrstuvwxyz";
  const emails = [`session-a-${randomUUID()}@example.test`, `session-b-${randomUUID()}@example.test`];
  const ids: number[] = [];
  const oldPassword = "SARAOld1234", newPassword = "SARANew5678";
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => { if (server.listening) resolve(); else { server.once("listening", resolve); server.once("error", reject); } });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth`;
    for (const email of emails) {
      const [result] = await pool.execute<ResultSetHeader>("INSERT INTO Pengguna (nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())", ["Session test", email, await hashPassword(oldPassword)]);
      ids.push(result.insertId);
    }
    const send = async (method: string, path: string, token?: string, body?: object) => {
      const res = await fetch(`${base}${path}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: res.status, body: res.status === 204 ? null : await res.json() as any };
    };
    const login = async (email: string, deviceName: string, password = oldPassword) => {
      const res = await send("POST", "/login", undefined, { email, password, deviceName, platform: "android" });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.expiresIn, 900);
      assert.match(res.body.data.refreshToken, /^[0-9a-f]{64}$/);
      return res.body.data as { token: string; refreshToken: string; sessionId: string; refreshExpiresAt: string };
    };
    const refresh = (refreshToken: string) => send("POST", "/refresh", undefined, { refreshToken });
    const a = await login(emails[0], "Phone A"), b = await login(emails[0], "Phone B"), c = await login(emails[1], "Other account");
    const legacy = await issueAccessToken(ids[0]);
    assert.equal((await send("GET", "/me", legacy)).status, 200);
    assert.equal((await send("POST", "/logout", legacy)).status, 409);
    const sessions = await send("GET", "/sessions", a.token);
    assert.equal(sessions.status, 200);
    assert.equal(sessions.body.data.length, 2);
    assert.equal(sessions.body.data.find((x:any) => x.sessionId === a.sessionId).current, true);
    assert.equal(sessions.body.data.some((x:any) => x.sessionId === c.sessionId), false);
    assert.equal((await send("DELETE", `/sessions/${c.sessionId}`, a.token)).status, 404);
    const [saved] = await pool.execute<RowDataPacket[]>("SELECT tokenHash, consumedAt FROM auth_refresh_tokens WHERE idSession = ?", [a.sessionId]);
    assert.equal(saved[0].tokenHash, refreshTokenDigest(a.refreshToken));
    assert.equal(saved[0].consumedAt, null);
    const first = await refresh(a.refreshToken);
    assert.equal(first.status, 200);
    const rotated = first.body.data;
    assert.equal(rotated.sessionId, a.sessionId);
    assert.equal(rotated.refreshExpiresAt, a.refreshExpiresAt);
    assert.notEqual(rotated.refreshToken, a.refreshToken);
    const second = await refresh(rotated.refreshToken);
    assert.equal(second.status, 200);
    assert.equal((await refresh(a.refreshToken)).body.code, "REFRESH_TOKEN_REUSED");
    assert.equal((await refresh(second.body.data.refreshToken)).status, 401);
    assert.equal((await send("GET", "/me", second.body.data.token)).status, 401);
    assert.equal((await send("GET", "/me", b.token)).status, 200);
    assert.equal((await send("GET", "/me", c.token)).status, 200);
    const d = await login(emails[0], "Concurrent");
    const race = await Promise.all([refresh(d.refreshToken), refresh(d.refreshToken)]);
    assert.deepEqual(race.map(x => x.status).sort(), [200, 401]);
    const winner = race.find(x => x.status === 200)!;
    assert.equal((await send("GET", "/me", winner.body.data.token)).status, 401);
    assert.equal((await refresh(winner.body.data.refreshToken)).status, 401);
    const e = await login(emails[0], "Expired");
    await pool.execute("UPDATE auth_sessions SET expiresAt = DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 1 SECOND) WHERE idSession = ?", [e.sessionId]);
    assert.equal((await refresh(e.refreshToken)).status, 401);
    assert.equal((await send("GET", "/me", e.token)).status, 401);
    const f = await login(emails[0], "Revoke remote");
    assert.equal((await send("DELETE", `/sessions/${f.sessionId}`, b.token)).status, 204);
    assert.equal((await refresh(f.refreshToken)).status, 401);
    assert.equal((await send("POST", "/logout", b.token)).status, 204);
    assert.equal((await send("GET", "/me", b.token)).status, 401);
    const g = await login(emails[0], "Password change"), h = await login(emails[0], "Second phone");
    assert.equal((await send("POST", "/change-password", g.token, { currentPassword: oldPassword, newPassword, confirmPassword: newPassword })).status, 200);
    assert.equal((await refresh(g.refreshToken)).status, 401);
    assert.equal((await refresh(h.refreshToken)).status, 401);
    assert.equal((await send("GET", "/me", legacy)).status, 401);
    const i = await login(emails[0], "All A", newPassword), j = await login(emails[0], "All B", newPassword);
    assert.equal((await send("POST", "/logout-all", i.token)).status, 204);
    assert.equal((await refresh(i.refreshToken)).status, 401);
    assert.equal((await send("GET", "/me", j.token)).status, 401);
    assert.equal((await send("GET", "/me", c.token)).status, 200);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    for (const id of ids) await pool.execute("DELETE FROM Pengguna WHERE idPengguna = ?", [id]);
  }
});
