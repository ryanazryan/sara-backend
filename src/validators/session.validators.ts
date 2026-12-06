export type DeviceMetadata = { deviceName: string | null; platform: "android" | "ios" | "web" | "other" | null };
type Validation<T> = { ok: true; data: T } | { ok: false; message: string };
const invalid = <T>(message: string): Validation<T> => ({ ok: false, message });
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
export function validSessionId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}
export function parseDeviceMetadata(value: unknown): Validation<DeviceMetadata> {
  const body = record(value);
  if (!body) return invalid("Invalid login body");
  const name = body.deviceName ?? null;
  const platform = body.platform ?? null;
  if (name !== null && (typeof name !== "string" || name.trim().length < 1 || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name))) return invalid("deviceName must be 1-100 printable characters or null");
  if (platform !== null && platform !== "android" && platform !== "ios" && platform !== "web" && platform !== "other") return invalid("Invalid platform");
  return { ok: true, data: { deviceName: typeof name === "string" ? name.trim() : null, platform } };
}
export function parseRefreshRequest(value: unknown): Validation<{ refreshToken: string }> {
  const body = record(value);
  if (!body || Object.keys(body).length !== 1 || typeof body.refreshToken !== "string" || !/^[0-9a-f]{64}$/.test(body.refreshToken)) return invalid("Invalid refresh token format");
  return { ok: true, data: { refreshToken: body.refreshToken } };
}
