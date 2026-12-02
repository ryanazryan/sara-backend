import assert from "node:assert/strict";
import { test } from "node:test";
import { readDevOtp, devOtpForEmail } from "../src/config/dev-otp.js";

const local = {
  NODE_ENV: "development", DB_HOST: "127.0.0.1", DB_NAME: "sara_dev_otp",
  TRUST_PROXY_HOPS: "0", DEV_STATIC_OTP: "123456",
};

test("static OTP disabled by default, including production", () => {
  assert.equal(readDevOtp({ NODE_ENV: "production" }), undefined);
  assert.equal(readDevOtp({ ...local, DEV_STATIC_OTP: "" }), undefined);
  assert.equal(devOtpForEmail("tester01@sara.test", {}), undefined);
});

test("static OTP requires explicit development environment", () => {
  for (const NODE_ENV of ["production", "test", "staging", "", undefined]) {
    assert.throws(() => readDevOtp({ ...local, NODE_ENV }), /only in development/);
  }
});

test("rejects invalid OTP without echoing its value", () => {
  for (const DEV_STATIC_OTP of ["12345", "1234567", "abcdef", " 123456", "123456\n"]) {
    assert.throws(() => readDevOtp({ ...local, DEV_STATIC_OTP }), /exactly six digits/);
  }
});

test("rejects shared database, remote database, and trusted proxy", () => {
  assert.throws(() => readDevOtp({ ...local, DB_NAME: "sara" }), /local sara_dev_otp/);
  assert.throws(() => readDevOtp({ ...local, DB_HOST: "mysql" }), /local sara_dev_otp/);
  assert.throws(() => readDevOtp({ ...local, DB_HOST: undefined }), /local sara_dev_otp/);
  assert.throws(() => readDevOtp({ ...local, TRUST_PROXY_HOPS: "1" }), /TRUST_PROXY_HOPS=0/);
});

test("only synthetic sara.test addresses use configured OTP", () => {
  assert.equal(devOtpForEmail("tester01@sara.test", local), "123456");
  assert.equal(devOtpForEmail("tester02@sara.test", { ...local, DEV_STATIC_OTP: "001234" }), "001234");
  for (const email of ["user@gmail.com", "tester@sara.test.evil.com", "tester@sub.sara.test", "@sara.test"]) {
    assert.equal(devOtpForEmail(email, local), undefined);
  }
});
