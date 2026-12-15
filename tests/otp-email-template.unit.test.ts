import assert from "node:assert/strict";
import { test } from "node:test";
import { renderOtpEmail } from "../src/services/otp-email-template.service.js";
import { otpEmailAttachments } from "../src/services/otp-email-assets.service.js";

test("branded verification and recovery emails keep OTP selectable and retain expiry and safety information", () => {
  for (const [purpose, title] of [["VERIFY_EMAIL", "Verifikasi email Anda"], ["RESET_PASSWORD", "Reset kata sandi Anda"]] as const) {
    const html = renderOtpEmail("012345", purpose);
    assert.ok(html.includes(title));
    assert.match(html, />012345<\/td>/);
    assert.match(html, /5 menit/);
    assert.match(html, /Jangan bagikan kode/);
    assert.match(html, /Jika Anda tidak meminta kode ini/);
    for (const color of ["#125E4D", "#E6F0E8", "#F8FAF7"]) assert.ok(html.includes(color));
    assert.ok(html.includes("<link rel=\"stylesheet\" href=\"https://fonts.googleapis.com/css2?family=Saira:wght@400..800&amp;display=swap\">"));
    assert.ok(html.includes("font-family:Saira,Arial,Helvetica,sans-serif;"));
    assert.doesNotMatch(
      html.replace("<link rel=\"stylesheet\" href=\"https://fonts.googleapis.com/css2?family=Saira:wght@400..800&amp;display=swap\">", ""),
      /<script|https?:\/\/|data:image|<form/i
    );
    const cids = new Set([...html.matchAll(/src="cid:([^"]+)"/g)].map(m => m[1]));
    const assets = otpEmailAttachments();
    assert.deepEqual([...cids].sort(), assets.map(a => a.contentId).sort());
    assert.equal(assets.length, 9);
    assert.match(html, /cid:sara-otp-left/);
    assert.match(html, /cid:sara-otp-right/);
    assert.match(html, /cid:sara-header-wave/);
    assert.match(html, /cid:sara-footer-wave/);
    assert.ok(assets.reduce((sum, asset) => sum + Buffer.from(asset.content, "base64").length, 0) < 160_000);
    for (const asset of assets) {
      const png = Buffer.from(asset.content, "base64");
      assert.equal(asset.contentType, "image/png");
      assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      assert.ok(png.length < 100_000);
    }
  }
  for (const code of ["12345", "1234567", "123456\n", "12<345", "abcdef"]) {
    assert.throws(() => renderOtpEmail(code, "VERIFY_EMAIL"), /Invalid OTP format/);
  }
});
