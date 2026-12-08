import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { RowDataPacket, ResultSetHeader } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { hashPassword } from "../src/services/auth.service.js";
import { totpAt } from "../src/services/totp-crypto.js";
import { createSession } from "../src/services/session.service.js";
function decode32(s: string) {
  let acc = 0,
    bits = 0;
  const out: number[] = [];
  for (const c of s) {
    const n = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c);
    assert.ok(n >= 0);
    acc = (acc << 5) | n;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >>> bits) & 255);
    }
  }
  return Buffer.from(out);
}

test("TOTP enrollment, challenge-only login, one-time factor, recovery, revocation and fail-closed behavior", async () => {
  assert.equal(process.env.DB_NAME, "sara_migration_test");
  const [db] = await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  if (db[0]?.db !== "sara_migration_test") {
    await pool.end();
    throw Error("Refusing non-test database");
  }
  const old = process.env.TOTP_ENCRYPTION_KEY;
  process.env.TOTP_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  const key = process.env.TOTP_ENCRYPTION_KEY;
  const email = randomUUID() + "@example.test";
  let password = "TotpTester12345";
  let id: number | undefined;
  const server = app.listen(0, "127.0.0.1");
  try {
    if (!server.listening) await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth`;
    const [u] = await pool.execute<ResultSetHeader>(
      "INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",
      ["TOTP tester", email, await hashPassword(password)],
    );
    id = u.insertId;
    const send = async (path: string, body?: object, token?: string) => {
      const res = await fetch(base + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, json: await res.json() };
    };
    const login = () =>
      send("/login", { email, password, deviceName: "TOTP test", platform: "other" });
    const normal = await login();
    assert.equal(normal.status, 200);
    const oldToken = normal.json.data.token,
      oldRefresh = normal.json.data.refreshToken;
    assert.equal((await send("/2fa/status", undefined, oldToken)).json.data.enabled, false);
    // Expired enrollment must never activate MFA.
    const expiredSetup = await send("/2fa/setup", { password }, oldToken);

    assert.equal(expiredSetup.status, 200);

    await pool.execute(
      `UPDATE user_totp
   SET setupExpiresAt=DATE_SUB(
     UTC_TIMESTAMP(6), INTERVAL 1 SECOND
   )
   WHERE idPengguna=?`,
      [id],
    );

    const expiredEnable = await send("/2fa/enable", { password, code: "000000" }, oldToken);

    assert.equal(expiredEnable.status, 409);

    const expiredStatus = await send("/2fa/status", undefined, oldToken);

    assert.equal(expiredStatus.json.data.enabled, false);
    assert.equal(expiredStatus.json.data.setupPending, false);
    const setup = await send("/2fa/setup", { password }, oldToken);
    assert.equal(setup.status, 200);
    const raw = decode32(setup.json.data.secret);
    assert.equal(raw.length, 20);
    const enrollmentStep = Math.floor(Date.now() / 30000);
    const code = totpAt(raw, enrollmentStep);
    const enabled = await send("/2fa/enable", { password, code }, oldToken);
    assert.equal(enabled.status, 200);
    const codes: string[] = enabled.json.data.recoveryCodes;
    assert.equal(codes.length, 10);
    assert.equal((await send("/me", undefined, oldToken)).status, 401);
    assert.equal((await send("/refresh", { refreshToken: oldRefresh })).status, 401);
    const [state] = await pool.execute<RowDataPacket[]>(
      "SELECT secretCipher,recoveryHashes,lastUsedStep FROM user_totp WHERE idPengguna=?",
      [id],
    );
    assert.notEqual(state[0].secretCipher, setup.json.data.secret);
    assert.ok(!state[0].recoveryHashes.includes(codes[0]));
    // Password-only session creation must reject MFA-enabled users.
    const [currentUser] = await pool.execute<RowDataPacket[]>(
      "SELECT authVersion FROM Pengguna WHERE idPengguna=?",
      [id],
    );

    const passwordOnlySession = await createSession(
      u.insertId,
      Number(currentUser[0].authVersion),
      {
        deviceName: "MFA boundary test",
        platform: "other",
      },
    );

    assert.equal(passwordOnlySession.kind, "invalid");
    delete process.env.TOTP_ENCRYPTION_KEY;
    assert.equal((await login()).status, 503);
    process.env.TOTP_ENCRYPTION_KEY = key;
    const pending = await login();
    assert.equal(pending.status, 202);
    assert.equal(pending.json.data.token, undefined);
    assert.equal(pending.json.data.refreshToken, undefined);
    assert.equal(pending.json.data.requiresTwoFactor, true);
    const challenge = pending.json.data.challengeToken;
    assert.equal((await send("/me", undefined, challenge)).status, 401);
    assert.equal(
      (await send("/2fa/verify", { challengeToken: challenge, method: "totp", code })).status,
      401,
    );
    // A new, not-yet-consumed valid step succeeds. The +/-1 skew permits next-step test without sleeping.
    const nextTotp = totpAt(raw, enrollmentStep + 1);
    assert.notEqual(
      nextTotp,
      code,
      "Rare six-digit collision; rerun with a fresh synthetic secret",
    );
    const byTotp = await send("/2fa/verify", {
      challengeToken: challenge,
      method: "totp",
      code: nextTotp,
    });
    assert.equal(byTotp.status, 200);
    assert.equal(
      (await send("/2fa/verify", { challengeToken: challenge, method: "totp", code: nextTotp }))
        .status,
      401,
    );
    // Password change must invalidate existing MFA challenges and sessions.
    const beforePasswordChange = await login();
    assert.equal(beforePasswordChange.status, 202);

    const newPassword = "TotpTester67890";
    const changed = await send(
      "/change-password",
      { currentPassword: password, newPassword, confirmPassword: newPassword },
      byTotp.json.data.token,
    );
    assert.equal(changed.status, 200);
    password = newPassword;

    assert.equal((await send("/me", undefined, byTotp.json.data.token)).status, 401);
    assert.equal(
      (await send("/refresh", { refreshToken: byTotp.json.data.refreshToken })).status,
      401,
    );
    assert.equal(
      (
        await send("/2fa/verify", {
          challengeToken: beforePasswordChange.json.data.challengeToken,
          method: "recovery",
          code: codes[0],
        })
      ).status,
      401,
    );

    // MFA must remain enabled, and a new challenge replaces the previous one.
    const replacedChallenge = await login();
    assert.equal(replacedChallenge.status, 202);
    assert.equal(replacedChallenge.json.data.requiresTwoFactor, true);
    assert.equal(replacedChallenge.json.data.token, undefined);
    assert.equal(replacedChallenge.json.data.refreshToken, undefined);

    const pendingRecovery = await login();
    assert.equal(pendingRecovery.status, 202);
    const recoveryChallenge = pendingRecovery.json.data.challengeToken;
    assert.notEqual(recoveryChallenge, replacedChallenge.json.data.challengeToken);
    assert.equal(
      (
        await send("/2fa/verify", {
          challengeToken: replacedChallenge.json.data.challengeToken,
          method: "recovery",
          code: codes[0],
        })
      ).status,
      401,
    );
    const results = await Promise.all([
      send("/2fa/verify", {
        challengeToken: recoveryChallenge,
        method: "recovery",
        code: codes[0],
      }),
      send("/2fa/verify", {
        challengeToken: recoveryChallenge,
        method: "recovery",
        code: codes[0],
      }),
    ]);
    assert.deepEqual(results.map((x) => x.status).sort(), [200, 401]);
    const token = results.find((x) => x.status === 200)!.json.data.token;
    assert.equal((await send("/2fa/status", undefined, token)).json.data.recoveryCodesRemaining, 9);
    const pending2 = await login();
    assert.equal(pending2.status, 202);
    assert.equal(
      (
        await send("/2fa/verify", {
          challengeToken: pending2.json.data.challengeToken,
          method: "recovery",
          code: codes[0],
        })
      ).status,
      401,
    );
    const regenerated = await send(
      "/2fa/recovery-codes/regenerate",
      { password, method: "recovery", code: codes[1] },
      token,
    );
    assert.equal(regenerated.status, 200);
    const next: string[] = regenerated.json.data.recoveryCodes;
    assert.equal((await send("/me", undefined, token)).status, 401);
    assert.equal(
      (
        await send("/2fa/verify", {
          challengeToken: pending2.json.data.challengeToken,
          method: "recovery",
          code: codes[2],
        })
      ).status,
      401,
    );
    const expired = await login();
    assert.equal(expired.status, 202);
    await pool.execute(
      "UPDATE user_totp SET challengeExpiresAt=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 1 SECOND) WHERE idPengguna=?",
      [id],
    );
    assert.equal(
      (
        await send("/2fa/verify", {
          challengeToken: expired.json.data.challengeToken,
          method: "recovery",
          code: next[0],
        })
      ).status,
      401,
    );
    const p3 = await login();
    assert.equal(p3.status, 202);
    assert.equal(
      (
        await send("/2fa/verify", {
          challengeToken: p3.json.data.challengeToken,
          method: "recovery",
          code: codes[2],
        })
      ).status,
      401,
    );
    const verified = await send("/2fa/verify", {
      challengeToken: p3.json.data.challengeToken,
      method: "recovery",
      code: next[0],
    });
    assert.equal(verified.status, 200);
    const budget = await login();
    assert.equal(budget.status, 202);
    for (let i = 0; i < 5; i++)
      assert.equal(
        (
          await send("/2fa/verify", {
            challengeToken: budget.json.data.challengeToken,
            method: "recovery",
            code: "00000000000000000000000000000000",
          })
        ).status,
        i === 4 ? 429 : 401,
      );
    assert.equal((await login()).status, 429);
    // Advance only this fixture's failure window, not the machine clock.
    await pool.execute(
      "UPDATE user_totp SET failureWindowStart=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 16 MINUTE) WHERE idPengguna=?",
      [id],
    );
    const disabled = await send(
      "/2fa/disable",
      { password, method: "recovery", code: next[1] },
      verified.json.data.token,
    );
    assert.equal(disabled.status, 200);
    assert.equal((await login()).status, 200);
  } finally {
    if (old === undefined) delete process.env.TOTP_ENCRYPTION_KEY;
    else process.env.TOTP_ENCRYPTION_KEY = old;
    try {
      await new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      );
    } finally {
      try {
        if (id !== undefined) await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?", [id]);
      } finally {
        await pool.end();
      }
    }
  }
});
