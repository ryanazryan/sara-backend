import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import express from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import pool from "../src/config/database.js";
import app from "../src/app.js";
import { createPasswordRecoveryHandlers } from "../src/controllers/password-recovery.controller.js";
import { hashPassword, otpDigest, issueAccessToken } from "../src/services/auth.service.js";
import { recoveryDigest } from "../src/services/password-recovery.service.js";

after(async () => { await pool.end(); });
test("account recovery: generic request, cooldown, purpose isolation, attempt limit, expiry, one-use token and JWT revocation", async () => {
  assert.equal(process.env.DB_NAME, "sara_migration_test");
  const [database] = await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  assert.equal(database[0]?.db, "sara_migration_test");
  process.env.JWT_SECRET ??= "test-only-secret-0123456789-abcdefghijklmnopqrstuvwxyz";
  process.env.OTP_PEPPER ??= "test-only-pepper-0123456789-abcdefghijklmnopqrstuvwxyz";
  const suffix = randomUUID();
  const email = `recovery-${suffix}@example.test`;
  const other = `other-${suffix}@example.test`;
  const unverified = `unverified-${suffix}@example.test`;
  const ids: number[] = [];
  const deliveries: { email: string; code: string }[] = [];
  const handlers = createPasswordRecoveryHandlers(async (recipient, code) => { deliveries.push({ email: recipient, code }); });
  // Override only email sending for the forgot endpoint; all other requests use production app/router/middleware.
  const harness = express();
  harness.use(express.json());
  harness.post("/api/auth/forgot-password", handlers.forgotPassword);
  harness.use(app);
  const server = harness.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => { if (server.listening) resolve(); else { server.once("listening", resolve); server.once("error", reject); } });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth`;
    const send = async (path: string, body?: object, token?: string) => {
      const response = await fetch(`${base}${path}`, { method: body ? "POST" : "GET", headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() as any };
    };
    const oldPassword = "OldSARA123";
    const newPassword = "NewSARA456";
    const finalPassword = "FinalSARA789";
    for (const [mail, verified] of [[email, true], [other, true], [unverified, false]] as const) {
      const [result] = await pool.execute<ResultSetHeader>("INSERT INTO Pengguna (nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),IF(?,UTC_TIMESTAMP(),NULL))", ["Recovery test", mail, await hashPassword(oldPassword), verified]);
      ids.push(result.insertId);
    }
    const userId = ids[0];
    const oldToken = await issueAccessToken(userId);
    const priorLogin = await send("/login", { email, password: oldPassword });
    assert.equal(priorLogin.status, 200);
    const priorSession = priorLogin.body.data;
    const otherToken = await issueAccessToken(ids[1]);
    const known = await send("/forgot-password", { email });
    assert.equal(known.status, 200);
    assert.deepEqual((await send("/forgot-password", { email: `missing-${suffix}@example.test` })).body, known.body);
    assert.deepEqual((await send("/forgot-password", { email: unverified })).body, known.body);
    await send("/forgot-password", { email });
    assert.equal(deliveries.length, 1);
    const firstCode = deliveries[0].code;
    assert.match(firstCode, /^\d{6}$/);
    const wrongCode = firstCode === "000000" ? "111111" : "000000";
    // An activation-purpose HMAC must not validate in the recovery challenge.
    await pool.execute("UPDATE password_reset_challenges SET codeHash = ? WHERE idPengguna = ?", [otpDigest(userId, firstCode), userId]);
    assert.equal((await send("/verify-reset-otp", { email, code: firstCode })).status, 400);
    await pool.execute("UPDATE password_reset_challenges SET codeHash = ?, attempts = 0 WHERE idPengguna = ?", [recoveryDigest("RESET_OTP", userId, firstCode), userId]);
    for (let i = 0; i < 5; i++) assert.equal((await send("/verify-reset-otp", { email, code: wrongCode })).status, 400);
    assert.equal((await send("/verify-reset-otp", { email, code: firstCode })).status, 429);
    await pool.execute("UPDATE password_reset_challenges SET attempts = 0, expiresAt = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 SECOND), createdAt = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 61 SECOND) WHERE idPengguna = ?", [userId]);
    assert.equal((await send("/verify-reset-otp", { email, code: firstCode })).status, 400);
    await send("/forgot-password", { email });
    assert.equal(deliveries.length, 2);
    const code = deliveries[1].code;
    const verify = await send("/verify-reset-otp", { email, code });
    assert.equal(verify.status, 200);
    const resetToken: string = verify.body.data.resetToken;
    assert.match(resetToken, /^[0-9a-f]{64}$/);
    assert.equal((await send("/verify-reset-otp", { email, code })).status, 400);
    await send("/forgot-password", { email });
    assert.equal(deliveries.length, 2);
    const body = { email, resetToken, newPassword, confirmPassword: newPassword };
    assert.equal((await send("/reset-password", { ...body, email: other })).status, 400);
    // Exactly one concurrent reset succeeds; losing transaction sees consumed challenge.
    const outcomes = await Promise.all([send("/reset-password", body), send("/reset-password", body)]);
    assert.deepEqual(outcomes.map(x => x.status).sort(), [200, 400]);
    assert.equal((await send("/me", undefined, oldToken)).status, 401);
    assert.equal((await send("/me", undefined, priorSession.token)).status, 401);
    assert.equal((await send("/refresh", { refreshToken: priorSession.refreshToken })).status, 401);
    assert.equal((await send("/me", undefined, otherToken)).status, 200);
    assert.equal((await send("/login", { email, password: oldPassword })).status, 401);
    const login = await send("/login", { email, password: newPassword });
    assert.equal(login.status, 200);
    const token: string = login.body.data.token;
    assert.equal((await send("/me", undefined, token)).status, 200);
    assert.equal((await send("/change-password", { currentPassword: oldPassword, newPassword: finalPassword, confirmPassword: finalPassword }, token)).status, 401);
    assert.equal((await send("/change-password", { currentPassword: newPassword, newPassword: finalPassword, confirmPassword: finalPassword }, token)).status, 200);
    assert.equal((await send("/me", undefined, token)).status, 401);
    const [rows] = await pool.execute<RowDataPacket[]>("SELECT authVersion, passwordChangedAt FROM Pengguna WHERE idPengguna = ?", [userId]);
    assert.equal(rows[0].authVersion, 2);
    assert.ok(rows[0].passwordChangedAt);
    // Live route for forgot password is not reached through the fake mailer here; no network calls in test.
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    for (const id of ids) await pool.execute("DELETE FROM Pengguna WHERE idPengguna = ?", [id]);
  }
});
