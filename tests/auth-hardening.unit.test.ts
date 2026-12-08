import assert from "node:assert/strict";
import { test } from "node:test";
import { authEmailKey } from "../src/middlewares/auth-rate-limit.middleware.js";
import { parseLogin } from "../src/validators/auth.validators.js";
import { parseMigration } from "../src/db/migrations.js";
import { schemaIsCurrent } from "../src/services/schema-readiness.service.js";
test("email budget keys are normalized, hashed, and invalid input falls back to IP budget",()=>{
  const key=authEmailKey({email:" Test@Example.TEST "});
  assert.match(key??"",/^email:[a-f0-9]{64}$/);
  assert.equal(key,authEmailKey({email:"test@example.test"}));
  assert.notEqual(key,authEmailKey({email:"other@example.test"}));
  assert.equal(authEmailKey({email:"bad"}),null);
  assert.equal(parseLogin({email:"test@example.test",password:"a".repeat(73)}).ok,false);
});
test("readiness requires exact applied ledger; missing, changed, unfinished and extra records fail",()=>{
  const a=parseMigration("0001_a.sql","SELECT 1;"), b=parseMigration("0002_b.sql","SELECT 2;");
  const ra={migration_id:a.id,checksum:a.checksum,state:"applied" as const};
  const rb={migration_id:b.id,checksum:b.checksum,state:"applied" as const};
  assert.equal(schemaIsCurrent([a,b],[ra,rb]),true);
  for(const rows of [[ra],[],[ra,{...rb,state:"running" as const}],[ra,{...rb,checksum:"bad"}],[ra,rb,ra],[ra,rb,{...ra,migration_id:"unknown"}]]) assert.equal(schemaIsCurrent([a,b],rows),false);
  assert.equal(schemaIsCurrent([],[]),false);
});
