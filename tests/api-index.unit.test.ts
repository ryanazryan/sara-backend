import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import { parse } from "yaml";
import apiIndexRoutes from "../src/routes/api-index.routes.js";
import { collectOperations, renderApiDocs } from "../src/services/api-docs.service.js";

test("public API index negotiates representations and renders every documented operation without touching DB", async (t) => {
  const old = process.env.SARA_DEPLOYMENT_ENV;
  process.env.SARA_DEPLOYMENT_ENV = "staging";
  t.after(() => { if (old === undefined) delete process.env.SARA_DEPLOYMENT_ENV; else process.env.SARA_DEPLOYMENT_ENV = old; });
  const spec:unknown=parse(readFileSync("docs/api/SARA_OpenAPI_v1.yaml","utf8"));
  const inventory=collectOperations(spec);
  assert.ok(inventory.length>=79);
  const app=express();app.use("/api",apiIndexRoutes);app.get("/api/health",(_req,res)=>res.json({health:true}));
  const server=app.listen(0,"127.0.0.1");
  try{
    if(!server.listening)await once(server,"listening");
    const base="http://127.0.0.1:"+(server.address() as AddressInfo).port;
    const json=await fetch(base+"/api",{headers:{Accept:"application/json"}});
    assert.equal(json.status,200);assert.match(json.headers.get("vary")??"",/Accept/i);assert.equal(json.headers.get("cache-control"),"no-store");
    assert.deepEqual(await json.json(),{success:true,name:"SARA Backend API",description:"Smart Assistant for Responsive Automation",apiVersion:"v1",links:{health:"/api/health",readiness:"/api/ready"}});
    const response=await fetch(base+"/api/",{headers:{Accept:"text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"}});
    assert.equal(response.status,200);assert.match(response.headers.get("content-type")??"",/text\/html/);
    const html=await response.text(),csp=response.headers.get("content-security-policy")??"";
    assert.match(csp,/default-src 'none'/);assert.match(csp,/img-src data:/);
    const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];assert.equal(scripts.length,1);
    assert.ok(csp.includes("'sha256-"+createHash("sha256").update(scripts[0][1]).digest("base64")+"'"));
    assert.doesNotMatch(csp,/script-src[^;]*unsafe-inline|connect-src/);
    assert.equal((html.match(/ data-operation data-key=/g)??[]).length,inventory.length);
    for(const op of inventory)assert.ok(html.includes(`data-key="${op.method} ${op.path}"`),`${op.method} ${op.path}`);
    assert.ok(html.includes('class="brand-logo" src="data:image/webp;base64,'));assert.ok(html.includes('rel="icon" type="image/webp" href="data:image/webp;base64,'));
    assert.match(html,/Environment: Staging/);assert.match(html,/Operational \(API\)/);assert.match(html,/href="\/api\/ready"/);assert.match(html,/href="#endpoints"/);
    assert.match(html,/Request body/);assert.match(html,/Responses/);assert.match(html,/id="search"/);assert.match(html,/Refresh token/);
    assert.doesNotMatch(html,/LLM_API_KEY|DB_PASSWORD|JWT_SECRET|<script src=|\bonclick=/i);
    const fallback=await fetch(base+"/api");assert.match(fallback.headers.get("content-type")??"",/application\/json/);await fallback.text();
    const unacceptable=await fetch(base+"/api",{headers:{Accept:"image/png"}});assert.equal(unacceptable.status,406);await unacceptable.text();
    assert.deepEqual(await (await fetch(base+"/api/health")).json(),{health:true});
  }finally{await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));}
});

test("docs escape contract text and resolve nested references",()=>{
  const spec={openapi:"3.0.3",security:[{bearerAuth:[]}],info:{version:"test"},paths:{"/api/example":{post:{tags:["NLP"],summary:"<img src=x onerror=alert(1)>",requestBody:{content:{"application/json":{schema:{$ref:"#/components/schemas/Input"}}}},responses:{"200":{description:"OK",content:{"application/json":{schema:{$ref:"#/components/schemas/Input"}}}}}}}},components:{schemas:{Input:{type:"object",required:["name"],properties:{name:{type:"string",description:"<script>bad()</script>"}}}}}};
  const html=renderApiDocs(spec,{logo:"data:image/webp;base64,AA==",favicon:"data:image/webp;base64,AA=="},"<unsafe>");
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));assert.ok(html.includes("&lt;script&gt;bad()&lt;/script&gt;"));assert.ok(html.includes("&lt;unsafe&gt;"));assert.doesNotMatch(html,/<img src=x|<script>bad/);
});
