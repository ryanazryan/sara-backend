import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { parseDeviceMetadata, parseRefreshRequest, validSessionId } from "../src/validators/session.validators.js";
import { createRefreshToken, refreshTokenDigest } from "../src/services/session-token.service.js";
import { issueAccessToken, verifyAccessClaims } from "../src/services/auth.service.js";
import { decodeJwt, SignJWT } from "jose";

test("refresh secrets and device metadata are bounded and strictly validated", () => {
  const a = createRefreshToken(), b = createRefreshToken();
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, b);
  assert.notEqual(a, refreshTokenDigest(a));
  assert.equal(refreshTokenDigest(a), refreshTokenDigest(a));
  assert.notEqual(refreshTokenDigest(a), refreshTokenDigest(b));
  assert.deepEqual(parseRefreshRequest({ refreshToken: a }), { ok: true, data: { refreshToken: a } });
  assert.equal(parseRefreshRequest({ refreshToken: a, idPengguna: 4 }).ok, false);
  assert.equal(parseRefreshRequest({ refreshToken: "0".repeat(63) }).ok, false);
  assert.deepEqual(parseDeviceMetadata({}), { ok: true, data: { deviceName: null, platform: null } });
  assert.deepEqual(parseDeviceMetadata({ deviceName: " Phone ", platform: "android" }), { ok: true, data: { deviceName: "Phone", platform: "android" } });
  assert.equal(parseDeviceMetadata({ platform: "windows" }).ok, false);
  assert.equal(parseDeviceMetadata({ deviceName: "a".repeat(101) }).ok, false);
  assert.equal(parseDeviceMetadata({ deviceName: "a\n" }).ok, false);
  assert.equal(validSessionId(randomUUID()), true);
  assert.equal(validSessionId("not-a-uuid"), false);
});

test("session JWT lifetime and claims, plus legacy compatibility", async () => {
  process.env.JWT_SECRET ??= "test-only-secret-0123456789-abcdefghijklmnopqrstuvwxyz";
  const sid = randomUUID();
  const token = await issueAccessToken(4, 2, sid);
  const claims = decodeJwt(token);
  assert.equal(claims.exp! - claims.iat!, 900);
  assert.deepEqual(await verifyAccessClaims(token), { userId: 4, authVersion: 2, sessionId: sid });
  const legacy = await issueAccessToken(4, 2);
  const old = decodeJwt(legacy);
  assert.equal(old.exp! - old.iat!, 604800);
  assert.deepEqual(await verifyAccessClaims(legacy), { userId: 4, authVersion: 2, sessionId: null });
  await assert.rejects(issueAccessToken(4, 0, "bad"), /Invalid session ID/);
  const key = new TextEncoder().encode(process.env.JWT_SECRET);
  const invalid = await new SignJWT({ authVersion: 2, sid }).setProtectedHeader({ alg: "HS256", typ: "JWT" }).setSubject("4").setIssuedAt().setExpirationTime("1d").sign(key);
  assert.equal(await verifyAccessClaims(invalid), null);
});
