import assert from "node:assert/strict";
import {test} from "node:test";
import {overlaps,effectiveEnd,isBusyStatus} from "../src/services/schedule-conflict.service.js";
import {renderOtpEmail} from "../src/services/otp-email-template.service.js";
test("shared scheduling policy uses 15-minute fallback and half-open intervals",()=>{
  const a=Date.parse("2030-01-01T10:00:00Z");
  assert.equal(effectiveEnd(a,a),a+900000);
  assert.equal(overlaps(a,a,a+899999,a+1200000),true);
  assert.equal(overlaps(a,a,a+900000,a+1200000),false);
  assert.equal(isBusyStatus("DONE"),false);assert.equal(isBusyStatus("CANCELLED"),false);assert.equal(isBusyStatus("TO DO"),true);
});
test("OTP email supports two purposes and rejects HTML injection",()=>{
  assert.match(renderOtpEmail("012345","VERIFY_EMAIL"),/Verifikasi email Anda/);
  assert.match(renderOtpEmail("012345","RESET_PASSWORD"),/Reset kata sandi Anda/);
  assert.match(renderOtpEmail("012345","VERIFY_EMAIL"),/012345/);
  assert.throws(()=>renderOtpEmail("<x>","VERIFY_EMAIL"));
});
