import assert from "node:assert/strict";
import { test } from "node:test";
import { createResetToken, recoveryDigest, recoveryMatches } from "../src/services/password-recovery.service.js";
import { otpDigest, issueAccessToken, verifyAccessClaims, verifyAccessToken } from "../src/services/auth.service.js";
import { parseForgotPassword, parseResetOtp, parseResetPassword, parseChangePassword } from "../src/validators/password-recovery.validators.js";

test("reset OTP and token HMACs are bound to purpose and user", () => {
  process.env.OTP_PEPPER ??= "test-only-pepper-0123456789-abcdefghijklmnopqrstuvwxyz";
  const code = "000123";
  const digest = recoveryDigest("RESET_OTP", 1, code);
  assert.notEqual(digest, otpDigest(1, code));
  assert.ok(recoveryMatches("RESET_OTP", 1, code, digest));
  assert.equal(recoveryMatches("RESET_OTP", 2, code, digest), false);
  assert.equal(recoveryMatches("RESET_TOKEN", 1, code, digest), false);
  assert.equal(recoveryMatches("RESET_OTP", 1, code, otpDigest(1, code)), false);
  assert.equal(recoveryMatches("RESET_OTP", 1, code, "invalid"), false);
  assert.match(createResetToken(), /^[0-9a-f]{64}$/);
});
test("strict recovery request validation and password confirmation", () => {
  const email = "user@example.test";
  assert.deepEqual(parseForgotPassword({ email: " USER@EXAMPLE.TEST " }), { ok: true, data: { email } });
  assert.equal(parseForgotPassword({ email, purpose: "VERIFY_EMAIL" }).ok, false);
  assert.equal(parseResetOtp({ email, code: "001234" }).ok, true);
  assert.equal(parseResetOtp({ email, code: 123456 }).ok, false);
  const valid = { email, resetToken: "a".repeat(64), newPassword: "SARAnew123", confirmPassword: "SARAnew123" };
  assert.equal(parseResetPassword(valid).ok, true);
  assert.equal(parseResetPassword({ ...valid, resetToken: "123456" }).ok, false);
  assert.equal(parseResetPassword({ ...valid, confirmPassword: "wrong" }).ok, false);
  assert.equal(parseResetPassword({ ...valid, newPassword: "short", confirmPassword: "short" }).ok, false);
  assert.equal(parseResetPassword({ ...valid, code: "123456" }).ok, false);
  assert.equal(parseChangePassword({ currentPassword: "SARAold123", newPassword: "SARAnew123", confirmPassword: "SARAnew123" }).ok, true);
  assert.equal(parseChangePassword({ currentPassword: "SARAnew123", newPassword: "SARAnew123", confirmPassword: "SARAnew123" }).ok, false);
});
test("access claims carry auth version while legacy helper returns ID", async () => {
  process.env.JWT_SECRET ??= "test-only-secret-0123456789-abcdefghijklmnopqrstuvwxyz";
  const token = await issueAccessToken(42, 3);
  assert.deepEqual(await verifyAccessClaims(token), { userId: 42, authVersion: 3, sessionId: null });
  assert.equal(await verifyAccessToken(token), 42);
  await assert.rejects(issueAccessToken(42, -1), /Invalid auth version/);
});
