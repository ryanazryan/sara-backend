import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import apiIndexRoutes from "../src/routes/api-index.routes.js";

test("public API index negotiates representations without touching the database", async (t) => {
  const old = process.env.SARA_DEPLOYMENT_ENV;
  process.env.SARA_DEPLOYMENT_ENV = "staging";
  t.after(() => { if (old === undefined) delete process.env.SARA_DEPLOYMENT_ENV; else process.env.SARA_DEPLOYMENT_ENV = old; });
  const app = express();
  app.use("/api", apiIndexRoutes);
  app.get("/api/health", (_req, res) => { res.json({ health: true }); });
  const server = app.listen(0, "127.0.0.1");
  try {
    if (!server.listening) await once(server, "listening");
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const json = await fetch(base + "/api", { headers: { Accept: "application/json" } });
    assert.equal(json.status, 200);
    assert.match(json.headers.get("content-type") ?? "", /application\/json/);
    assert.match(json.headers.get("vary") ?? "", /Accept/i);
    assert.equal(json.headers.get("cache-control"), "no-store");
    assert.deepEqual(await json.json(), { success: true, name: "SARA Backend API", description: "Smart Assistant for Responsive Automation", apiVersion: "v1", links: { health: "/api/health", readiness: "/api/ready" } });
    const html = await fetch(base + "/api/", { headers: { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" } });
    assert.equal(html.status, 200);
    assert.match(html.headers.get("content-type") ?? "", /text\/html/);
    assert.match(html.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    const body = await html.text();
    assert.match(html.headers.get("content-security-policy") ?? "", /img-src data:/);
    assert.ok(body.includes('class="brand-logo" src="data:image/webp;base64,'));
    assert.ok(body.includes('rel="icon" type="image/webp" href="data:image/webp;base64,'));
    assert.ok(body.includes('alt="SARA"'));
    assert.ok(body.includes('font-weight:400'));
    assert.match(body, /SARA Backend API/);
    assert.match(body, /Environment: Staging/);
    assert.match(body, /Operational \(API\)/);
    assert.ok(!body.includes('class="dot"') && !body.includes('class="separator"') && !body.includes('class="eyebrow"'));
    assert.match(body, /API merespons; kesehatan database dan provider diperiksa terpisah/);
    assert.match(body, /href="#overview"/);
    assert.match(body, /href="#endpoints"/);
    assert.match(body, /id="endpoints"/);
    assert.ok(body.includes("https://github.com/ryanazryan/sara-backend/blob/main/docs/api/SARA_OpenAPI_v1.yaml"));
    assert.ok(body.includes("#0f6a58") && body.includes("#e6f0e8") && body.includes("#f8faf7"));
    assert.ok(!body.includes("__SARA_ENVIRONMENT__"));
    assert.match(body, /href="\/api\/ready"/);
    assert.doesNotMatch(body, /<script|LLM_API_KEY|DB_PASSWORD|JWT_SECRET/i);
    const fallback = await fetch(base + "/api");
    assert.match(fallback.headers.get("content-type") ?? "", /application\/json/);
    await fallback.text();
    const unacceptable = await fetch(base + "/api", { headers: { Accept: "image/png" } });
    assert.equal(unacceptable.status, 406);
    await unacceptable.text();
    const health = await fetch(base + "/api/health");
    assert.deepEqual(await health.json(), { health: true });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});
