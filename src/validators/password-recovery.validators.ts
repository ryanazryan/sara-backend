import { PASSWORD_REGEX, parseEmailOnly, parseVerification } from "./auth.validators.js";

type Result<T> = { ok: true; data: T } | { ok: false; message: string };
function object(input: unknown): Record<string, unknown> | null {
  return input !== null && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
}
function exact(input: Record<string, unknown>, fields: string[]): boolean {
  return Object.keys(input).length === fields.length && fields.every((key) => Object.hasOwn(input, key));
}
function validNewPassword(input: Record<string, unknown>): input is Record<string, unknown> & { newPassword: string; confirmPassword: string } {
  return typeof input.newPassword === "string" && PASSWORD_REGEX.test(input.newPassword) && input.confirmPassword === input.newPassword;
}
const passwordError = "New password must contain letters and numbers, 8-72 characters without spaces, and match confirmation";
export function parseForgotPassword(value: unknown) {
  const input = object(value);
  if (!input || !exact(input, ["email"])) return { ok: false as const, message: "Request must contain only email" };
  return parseEmailOnly(input);
}
export function parseResetOtp(value: unknown) {
  const input = object(value);
  if (!input || !exact(input, ["email", "code"])) return { ok: false as const, message: "Request must contain email and code" };
  return parseVerification(input);
}
export function parseResetPassword(value: unknown): Result<{ email: string; resetToken: string; newPassword: string }> {
  const input = object(value);
  if (!input || !exact(input, ["email", "resetToken", "newPassword", "confirmPassword"])) return { ok: false, message: "Invalid reset password request" };
  const email = parseEmailOnly(input);
  if (!email.ok) return email;
  if (typeof input.resetToken !== "string" || !/^[0-9a-f]{64}$/.test(input.resetToken)) return { ok: false, message: "Invalid reset token format" };
  if (!validNewPassword(input)) return { ok: false, message: passwordError };
  return { ok: true, data: { email: email.data.email, resetToken: input.resetToken, newPassword: input.newPassword } };
}
export function parseChangePassword(value: unknown): Result<{ currentPassword: string; newPassword: string }> {
  const input = object(value);
  if (!input || !exact(input, ["currentPassword", "newPassword", "confirmPassword"]) || typeof input.currentPassword !== "string" || input.currentPassword.length === 0 || input.currentPassword.length > 72) return { ok: false, message: "Invalid current password or request body" };
  if (!validNewPassword(input)) return { ok: false, message: passwordError };
  if (input.currentPassword === input.newPassword) return { ok: false, message: "New password must differ from current password" };
  return { ok: true, data: { currentPassword: input.currentPassword, newPassword: input.newPassword } };
}
