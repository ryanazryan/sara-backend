import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGPU6ElhYGBgYmBgYGBgAAANDgEcCZo6TwAAAABJRU5ErkJggg==", "base64");
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDJoooqD5U//9k=", "base64");
after(async () => { await pool.end(); });

test("Profile lifecycle: authenticated partial update, private photo upload, replacement, deletion and ownership", async () => {
  assert.equal(process.env.DB_NAME, "sara_migration_test");
  const [database] = await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  assert.equal(database[0]?.db, "sara_migration_test");
  process.env.JWT_SECRET ??= "test-only-secret-0123456789-abcdefghijklmnopqrstuvwxyz";
  const ids: number[] = [];
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => { if (server.listening) resolve(); else { server.once("listening", resolve); server.once("error", reject); } });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth`;
    const emails = [`profile-${randomUUID()}@example.test`, `profile-${randomUUID()}@example.test`];
    for (const email of emails) {
      const [r] = await pool.execute<ResultSetHeader>("INSERT INTO Pengguna (nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())", ["Profile Tester", email, "test-only-not-a-password-hash"]);
      ids.push(r.insertId);
    }
    const a = await issueAccessToken(ids[0]);
    const b = await issueAccessToken(ids[1]);
    const call = (method: string, route: string, token?: string, payload?: object | Buffer, mime?: string) => fetch(base + route, { method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(payload !== undefined ? { "Content-Type": mime ?? "application/json" } : {}) },
      ...(payload === undefined ? {} : { body: Buffer.isBuffer(payload) ? new Uint8Array(payload) : JSON.stringify(payload) }) });
    assert.equal((await call("GET", "/me")).status, 401);
    assert.equal((await call("PUT", "/me/photo", undefined, png, "image/png")).status, 401);
    const initial = await (await call("GET", "/me", a)).json() as any;
    assert.deepEqual(initial.data, { id: ids[0], name: "Profile Tester", email: emails[0], emailVerified: true, phoneNumber: null, photoPath: null, photoUpdatedAt: null });
    assert.equal((await call("GET", "/me/photo", a)).status, 404);
    for (const payload of [{ email: emails[1] }, { id: ids[1] }, { emailVerified: false }, { password: "wrong" }, { phoneNumber: "08" }, {}]) {
      assert.equal((await call("PATCH", "/me", a, payload)).status, 422);
    }
    let response = await call("PATCH", "/me", a, { name: "  Updated Name  ", phoneNumber: "+6281234567890" });
    assert.equal(response.status, 200);
    let result = (await response.json() as any).data;
    assert.equal(result.name, "Updated Name"); assert.equal(result.phoneNumber, "+6281234567890"); assert.equal(result.email, emails[0]);
    response = await call("PATCH", "/me", a, { phoneNumber: null });
    result = (await response.json() as any).data;
    assert.equal(response.status, 200); assert.equal(result.name, "Updated Name"); assert.equal(result.phoneNumber, null);
    assert.equal((await (await call("GET", "/me", b)).json() as any).data.name, "Profile Tester");
    assert.equal((await call("PUT", "/me/photo", a, png, "image/svg+xml")).status, 415);
    assert.equal((await call("PUT", "/me/photo", a, png, "image/jpeg")).status, 422);
    assert.equal((await call("PUT", "/me/photo", a, Buffer.alloc(2097153), "image/png")).status, 413);
    response = await call("PUT", "/me/photo", a, png, "image/png");
    assert.equal(response.status, 200);
    result = (await response.json() as any).data;
    assert.equal(result.photoPath, "/api/auth/me/photo"); assert.ok(result.photoUpdatedAt); assert.ok(!("imageData" in result));
    response = await call("GET", "/me/photo", a);
    assert.equal(response.status, 200); assert.equal(response.headers.get("content-type"), "image/png"); assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    assert.equal((await call("GET", "/me/photo", b)).status, 404);
    assert.equal((await call("DELETE", "/me/photo", b)).status, 204);
    assert.equal((await call("GET", "/me/photo", a)).status, 200);
    assert.equal((await call("PUT", "/me/photo", a, jpeg, "image/jpeg")).status, 200);
    response = await call("GET", "/me/photo", a);
    assert.equal(response.headers.get("content-type"), "image/jpeg"); assert.deepEqual(Buffer.from(await response.arrayBuffer()), jpeg);
    const [photos] = await pool.execute<RowDataPacket[]>("SELECT COUNT(*) AS total FROM user_profile_photos WHERE idPengguna = ?", [ids[0]]);
    assert.equal(Number(photos[0].total), 1);
    assert.equal((await call("DELETE", "/me/photo", a)).status, 204);
    assert.equal((await call("DELETE", "/me/photo", a)).status, 204);
    assert.equal((await call("GET", "/me/photo", a)).status, 404);
    assert.equal((await (await call("GET", "/me", a)).json() as any).data.photoPath, null);
    // Existing JWT stays valid because contact/profile edits do not change authVersion.
    assert.equal((await call("GET", "/me", a)).status, 200);
    await pool.execute("UPDATE Pengguna SET authVersion = authVersion + 1 WHERE idPengguna = ?", [ids[0]]);
    assert.equal((await call("PATCH", "/me", a, { name: "Revoked Token" })).status, 401);
  } finally {
    try { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
    finally { for (const id of ids) await pool.execute("DELETE FROM Pengguna WHERE idPengguna = ?", [id]); }
  }
});
