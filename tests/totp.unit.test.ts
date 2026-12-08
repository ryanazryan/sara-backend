import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { base32, totpAt, matchStep, seal, unseal, recoverySet, recoveryHash, provisioningUri } from "../src/services/totp-crypto.js";

test("RFC 6238 SHA1 vectors reduced to six digits and base32 encoding",()=>{
  const secret=Buffer.from("12345678901234567890");
  assert.equal(base32(secret),"GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  for(const [seconds,expected] of [[59,"287082"],[1111111109,"081804"],[1111111111,"050471"],[1234567890,"005924"],[2000000000,"279037"],[20000000000,"353130"]] as const){assert.equal(totpAt(secret,Math.floor(seconds/30)),expected);}
  assert.match(provisioningUri("test@sara.test",secret),/^otpauth:\/\/totp\/SARA%3Atest%40sara\.test\?secret=/);
});
test("bounded clock skew and replay protection",()=>{
  const secret=Buffer.from("12345678901234567890"), step=1000000, now=step*30000;
  for(const s of [step-1,step,step+1]){const code=totpAt(secret,s);assert.equal(matchStep(secret,code,now,-1),s);assert.equal(matchStep(secret,code,now,s),null);}
  assert.equal(matchStep(secret,totpAt(secret,step-2),now,-1),null);
  assert.equal(matchStep(secret,"abc123",now,-1),null);
});
test("encrypted secrets bind to user and authenticate ciphertext",()=>{
  const secret=randomBytes(20),key=randomBytes(32),value=seal(secret,key,7);
  assert.deepEqual(unseal(value,key,7),secret);assert.notEqual(seal(secret,key,7),value);
  assert.throws(()=>unseal(value,key,8));assert.throws(()=>unseal(value,randomBytes(32),7));
  const tampered=Buffer.from(value,"base64");tampered[12]^=1;assert.throws(()=>unseal(tampered.toString("base64"),key,7));
});
test("recovery codes contain 128 random bits and only their digests are persisted",()=>{
  const r=recoverySet();assert.equal(r.codes.length,10);assert.equal(new Set(r.codes).size,10);
  for(let i=0;i<10;i++){assert.match(r.codes[i],/^[A-F0-9]{4}(?:-[A-F0-9]{4}){7}$/);assert.equal(recoveryHash(r.codes[i].toLowerCase()),r.hashes[i]);assert.notEqual(r.codes[i],r.hashes[i]);}
});
