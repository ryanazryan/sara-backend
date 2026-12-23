import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_MEDIA_BYTES, MediaError, mediaType, validateMedia } from "../src/validators/multimodal.validators.js";
import { extractMedia, parseExtraction } from "../src/services/multimodal.service.js";
import { png, jpeg, webp, pdf } from "./multimodal.fixtures.js";
const env = {MULTIMODAL_ENABLED:"true",LLM_API_KEY:"synthetic-key",LLM_MODEL:"gemini-3.5-flash-lite"};
const isError = (status:number,code?:string) => (e:unknown)=>e instanceof MediaError && e.status===status && (!code||e.code===code);
const envelope = (value:unknown)=>({candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify(value)}]}}]});
const mockSuccess = ()=>Response.json(envelope({extractedText:"Rapat SARA 20 Desember 2026 14:30"}));
test("bounded media validation checks actual type, dimensions and structure",()=>{
  for (const [b,m] of [[png,"image/png"],[jpeg,"image/jpeg"],[webp,"image/webp"],[pdf,"application/pdf"]] as const) assert.equal(validateMedia(b,m),b);
  assert.equal(mediaType("application/pdf","IMAGE"),null);
  assert.equal(mediaType("image/png","DOCUMENT"),null);
  assert.throws(()=>validateMedia(png,"application/pdf"),isError(422));
  assert.throws(()=>validateMedia(pdf,"image/png"),isError(422));
  assert.throws(()=>validateMedia(Buffer.alloc(MAX_MEDIA_BYTES+1),"image/png"),isError(413));
  assert.throws(()=>validateMedia(png.subarray(0,png.length-8),"image/png"),isError(422));
  assert.throws(()=>validateMedia(pdf.subarray(0,pdf.length-8),"application/pdf"),isError(422));
  const huge=Buffer.from(png);huge.writeUInt32BE(100000,16);assert.throws(()=>validateMedia(huge,"image/png"),isError(422,"MEDIA_DIMENSIONS"));
  assert.throws(()=>validateMedia(Buffer.alloc(0),"image/jpeg"),isError(422));
});
test("strict provider envelope rejects invalid schema, tool calls, truncation and blank text",()=>{
  assert.equal(parseExtraction(envelope({extractedText:"  Rapat SARA  "})),"Rapat SARA");
  assert.throws(()=>parseExtraction(envelope({extractedText:"",extra:true})),isError(502));
  assert.throws(()=>parseExtraction(envelope({extractedText:" "})),isError(422,"MEDIA_EMPTY"));
  assert.throws(()=>parseExtraction(envelope({extractedText:"x".repeat(4097)})),isError(422,"MEDIA_TEXT_TOO_LONG"));
  assert.throws(()=>parseExtraction(envelope({extractedText:"a\u0000b"})),isError(502));
  assert.throws(()=>parseExtraction({candidates:[{finishReason:"MAX_TOKENS",content:{parts:[{text:'{}'}]}}]}),isError(502));
  assert.throws(()=>parseExtraction({candidates:[{finishReason:"STOP",content:{parts:[{functionCall:{name:"createActivity"}}]}}]}),isError(502));
});
test("native Gemini request is pinned to approved host, uses header key and returns review-only data",async()=>{
  let calls=0;
  const request:typeof fetch=async(input,init)=>{
    calls++;assert.equal(input,"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    assert.equal(init?.redirect,"error");assert.equal(new Headers(init?.headers).get("x-goog-api-key"),env.LLM_API_KEY);
    const body=JSON.parse(String(init?.body));assert.equal(body.contents[0].parts[1].inlineData.mimeType,"application/pdf");assert.equal(body.contents[0].parts[1].inlineData.data,pdf.toString("base64"));assert.equal(body.tools,undefined);
    return mockSuccess();
  };
  assert.deepEqual(await extractMedia(pdf,"application/pdf",{...env,LLM_BASE_URL:"https://untrusted.example"},request),{sourceType:"DOCUMENT",extractedText:"Rapat SARA 20 Desember 2026 14:30",requiresReview:true});
  await assert.rejects(extractMedia(pdf,"application/pdf",{...env,MULTIMODAL_ENABLED:"false"},request),isError(503,"MEDIA_DISABLED"));
  await assert.rejects(extractMedia(png,"image/png",{...env,LLM_MODEL:"../evil"},request),isError(503));
  await assert.rejects(extractMedia(pdf,"image/png",env,request),isError(422));assert.equal(calls,1);
});
test("provider errors and oversized response are safe, quota releases after failure",async()=>{
  await assert.rejects(extractMedia(png,"image/png",env,async()=>new Response("private upstream payload",{status:429})),isError(429,"MEDIA_PROVIDER_RATE_LIMITED"));
  await assert.rejects(extractMedia(png,"image/png",env,async()=>new Response("private upstream payload",{status:500})),isError(503));
  await assert.rejects(extractMedia(png,"image/png",env,async()=>new Response("x".repeat(129*1024))),isError(502));
  await assert.rejects(extractMedia(png,"image/png",env,async()=>{throw Error("secret error");}),isError(503));
  const ok=await extractMedia(png,"image/png",env,async()=>mockSuccess());assert.equal(ok.sourceType,"IMAGE");
});
test("provider admits only two concurrent calls",async()=>{
  const releases:Array<()=>void>=[];
  const request:typeof fetch=async()=>{await new Promise<void>(resolve=>releases.push(resolve));return mockSuccess();};
  const a=extractMedia(png,"image/png",env,request), b=extractMedia(png,"image/png",env,request);
  try { await assert.rejects(extractMedia(png,"image/png",env,request),isError(429,"MEDIA_BUSY")); }
  finally { for(const release of releases)release();await Promise.all([a,b]); }
});

test("provider timeout returns 504 and releases concurrency budget", async (t) => {
  let controller = new AbortController();

  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    assert.equal(ms, 45_000);
    return controller.signal;
  });

  const timeoutError = () =>
    new DOMException("Synthetic timeout", "TimeoutError");

  // Timeout before upstream response headers.
  await assert.rejects(
    extractMedia(png, "image/png", env, async (_input, init) => {
      assert.equal(init?.signal, controller.signal);
      controller.abort(timeoutError());
      throw controller.signal.reason;
    }),
    isError(504, "MEDIA_TIMEOUT"),
  );

  // Timeout while consuming the upstream response body.
  controller = new AbortController();

  await assert.rejects(
    extractMedia(png, "image/png", env, async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(body) {
          controller.abort(timeoutError());
          body.error(controller.signal.reason);
        },
      });

      return new Response(stream);
    }),
    isError(504, "MEDIA_TIMEOUT"),
  );

  // Both failed requests must release their provider slots.
  controller = new AbortController();

  const result = await extractMedia(
    png,
    "image/png",
    env,
    async () => mockSuccess(),
  );

  assert.equal(result.sourceType, "IMAGE");
  assert.equal(result.requiresReview, true);
});
