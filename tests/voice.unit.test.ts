import assert from "node:assert/strict";
import { test } from "node:test";
import { validateVoiceWav, transcribeVoice, VoiceError } from "../src/services/voice.service.js";

function wav(seconds = 1): Buffer {
  const n = seconds * 32000, b = Buffer.alloc(44 + n);
  b.write("RIFF",0); b.writeUInt32LE(b.length-8,4); b.write("WAVEfmt ",8); b.writeUInt32LE(16,16);
  b.writeUInt16LE(1,20); b.writeUInt16LE(1,22); b.writeUInt32LE(16000,24); b.writeUInt32LE(32000,28);
  b.writeUInt16LE(2,32); b.writeUInt16LE(16,34); b.write("data",36); b.writeUInt32LE(n,40); return b;
}
const env = { VOICE_ENABLED: "true", GROQ_API_KEY: "test-only" };
const hasCode = (code: string) => (e: unknown) => e instanceof VoiceError && e.code === code;
test("WAV parser validates real duration and format", () => {
  assert.equal(validateVoiceWav(wav(1)),1); assert.equal(validateVoiceWav(wav(60)),60);
  for (const b of [wav(0),wav(61),Buffer.from("fake audio"),wav(1).subarray(0,100)]) assert.throws(()=>validateVoiceWav(b),hasCode("INVALID_AUDIO"));
  const stereo=wav();stereo.writeUInt16LE(2,22);assert.throws(()=>validateVoiceWav(stereo),hasCode("INVALID_AUDIO"));
});
test("fixed provider endpoint and safe transcript mapping",async()=>{
  const fake:typeof fetch=async(input,init)=>{
    assert.equal(input,"https://api.groq.com/openai/v1/audio/transcriptions"); assert.equal(init?.redirect,"error");
    const form=init?.body as FormData; assert.equal(form.get("model"),"whisper-large-v3-turbo"); assert.equal(form.get("language"),"id");
    const blob=form.get("file") as Blob; assert.equal(validateVoiceWav(Buffer.from(await blob.arrayBuffer())),1);
    return Response.json({text:"  Ingatkan saya belajar besok jam 8 malam.  "});
  };
  const out=await transcribeVoice(wav(),env,fake);assert.equal(out.text,"Ingatkan saya belajar besok jam 8 malam.");assert.equal(out.fitsPlanner,true);
  await assert.rejects(transcribeVoice(wav(),{},fake),hasCode("VOICE_DISABLED"));
});
test("bounded errors, quota and no automatic truncation",async()=>{
  await assert.rejects(transcribeVoice(wav(),env,async()=>new Response("provider private message",{status:429})),hasCode("VOICE_PROVIDER_RATE_LIMITED"));
  await assert.rejects(transcribeVoice(wav(),env,async()=>new Response("x".repeat(40000))),hasCode("VOICE_UNAVAILABLE"));
  await assert.rejects(transcribeVoice(wav(),env,async()=>Response.json({text:"   "})),hasCode("VOICE_EMPTY"));
  const long=await transcribeVoice(wav(),env,async()=>Response.json({text:"x".repeat(501)}));assert.equal(long.text.length,501);assert.equal(long.fitsPlanner,false);
});
test("provider concurrency is bounded and released",async()=>{
  let release!:()=>void; const gate=new Promise<void>(r=>{release=r});
  const fake:typeof fetch=async()=>{await gate;return Response.json({text:"test"});};
  const a=transcribeVoice(wav(),env,fake),b=transcribeVoice(wav(),env,fake);
  try { await assert.rejects(transcribeVoice(wav(),env,fake),hasCode("VOICE_BUSY")); }
  finally {release();await Promise.all([a,b]);}
  assert.equal((await transcribeVoice(wav(),env,fake)).text,"test");
});
