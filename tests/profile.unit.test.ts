import assert from "node:assert/strict";
import { test } from "node:test";
import { parseProfilePatch, profilePhotoMime, validProfilePhoto, MAX_PROFILE_PHOTO_BYTES } from "../src/validators/profile.validators.js";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGPU6ElhYGBgYmBgYGBgAAANDgEcCZo6TwAAAABJRU5ErkJggg==", "base64");
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDJoooqD5U//9k=", "base64");

test("Profile patch allows only own editable fields and normalizes name", () => {
  assert.deepEqual(parseProfilePatch({ name: "  Ryan  ", phoneNumber: "+6281234567890" }), { ok: true, data: { name: "Ryan", phoneNumber: "+6281234567890" } });
  assert.deepEqual(parseProfilePatch({ phoneNumber: null }), { ok: true, data: { phoneNumber: null } });
  for (const input of [{}, [], null, { name: "123" }, { name: "A" }, { name: "A\nB" }, { name: "x".repeat(101) }, { phoneNumber: "081234567890" }, { phoneNumber: 6281234567890 }, { phoneNumber: "+01234567" }, { email: "other@example.test" }, { id: 1 }, { emailVerified: true }, { password: "new" }]) assert.equal(parseProfilePatch(input).ok, false);
});

test("Photo validation checks real JPEG/PNG, type, size, dimensions and truncated headers", () => {
  assert.equal(profilePhotoMime("IMAGE/PNG"), "image/png");
  assert.equal(profilePhotoMime("image/svg+xml"), null);
  assert.equal(profilePhotoMime(undefined), null);
  assert.equal(validProfilePhoto("image/png", png), true);
  assert.equal(validProfilePhoto("image/jpeg", jpeg), true);
  assert.equal(validProfilePhoto("image/png", jpeg), false);
  assert.equal(validProfilePhoto("image/jpeg", png), false);
  assert.equal(validProfilePhoto("image/png", Buffer.from("<svg/>")), false);
  assert.equal(validProfilePhoto("image/png", png.subarray(0, 25)), false);
  assert.equal(validProfilePhoto("image/jpeg", jpeg.subarray(0, 20)), false);
  assert.equal(validProfilePhoto("image/png", Buffer.alloc(MAX_PROFILE_PHOTO_BYTES+1)), false);
  const large = Buffer.from(png); large.writeUInt32BE(4097, 16);
  assert.equal(validProfilePhoto("image/png", large), false);
  assert.equal(validProfilePhoto("image/png", Buffer.concat([png,Buffer.from("trailing")])), false);
});
