import assert from "node:assert/strict";
import { test } from "node:test";
import { readLegalConfig,publicLegal } from "../src/config/legal-consent.js";
import { parseConsent } from "../src/validators/legal-consent.validators.js";
const env={LEGAL_CONSENT_MODE:"optional",LEGAL_TERMS_VERSION:"test-1",LEGAL_TERMS_URL:"https://example.test/terms/1",LEGAL_PRIVACY_VERSION:"test-2",LEGAL_PRIVACY_URL:"https://example.test/privacy/2"};
const body={acceptedTerms:true,termsVersion:"test-1",acceptedPrivacy:true,privacyVersion:"test-2"};
test("disabled by default and enabled configuration requires versioned HTTPS URLs",()=>{
  assert.deepEqual(publicLegal(readLegalConfig({})),{mode:"disabled",terms:null,privacy:null});
  for(const bad of [{LEGAL_CONSENT_MODE:"bad"},{LEGAL_TERMS_URL:""},{LEGAL_TERMS_URL:"http://example.test"},{LEGAL_TERMS_URL:"https://user:pass@example.test"},{LEGAL_TERMS_URL:"https://example.test/a#x"},{LEGAL_PRIVACY_VERSION:" bad"}])assert.throws(()=>readLegalConfig({...env,...bad}));
});
test("registration is compatible when disabled/optional; required mode rejects omitted acknowledgements",()=>{
  for(const config of [readLegalConfig({}),readLegalConfig(env)])assert.deepEqual(parseConsent({email:"a@example.test"},config,true),{ok:true,data:null});
  assert.equal(parseConsent({},readLegalConfig({...env,LEGAL_CONSENT_MODE:"required"}),true).ok,false);
  assert.equal(parseConsent(body,readLegalConfig({}),true).ok,false);
});
test("only exact positive acknowledgement and current versions are accepted",()=>{
  const config=readLegalConfig(env);
  assert.deepEqual(parseConsent(body,config),{ok:true,data:body});
  for(const bad of [{...body,acceptedTerms:false},{...body,acceptedPrivacy:"true"},{...body,termsVersion:"old"},{...body,acceptedAt:"2020-01-01"},{...body,idPengguna:2},{acceptedTerms:true,termsVersion:"test-1"}])assert.equal(parseConsent(bad,config).ok,false);
  const stale=parseConsent({...body,privacyVersion:"old"},config);assert.ok(!stale.ok);assert.equal(stale.status,409);
});
