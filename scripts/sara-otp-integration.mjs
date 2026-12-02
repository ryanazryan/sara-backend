/** SARA local-only OTP acceptance runner. Copy to scripts/ and run after yarn build. */
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { fork, spawnSync } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import mysql from 'mysql2/promise';

const script = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const dbName = 'sara_dev_otp';
const host = '127.0.0.1';
const fakeKey = 're_local_otp_test_not_a_real_key';
const mode = process.argv[2];
const digest = (pepper, id, code) => createHmac('sha256', pepper).update(`${id}:${code}`).digest('hex');

// Child processes execute the actual compiled server, or the actual app on a
// loopback-only listener for the normal-OTP test. No live email can be sent.
async function child() {
  assert.equal(process.env.DB_HOST, host);
  assert.equal(process.env.DB_NAME, dbName);
  assert.equal(process.env.RESEND_API_KEY, fakeKey);
  assert.ok(process.send);
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    assert.equal(url.origin, 'https://api.resend.com', 'Unexpected outbound fetch blocked');
    assert.equal(url.pathname, '/emails', 'Unexpected Resend endpoint blocked');
    const body = init?.body ?? (input instanceof Request ? await input.text() : undefined);
    const payload = JSON.parse(String(body));
    const code = /Kode verifikasi SARA Anda: (\d{6})\b/.exec(payload.text)?.[1];
    assert.ok(code, 'Expected verification email text');
    process.send({ type: 'mail', to: payload.to, code });
    return new Response(JSON.stringify({ id: 'local-mock-email-id' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };
  // Observe the actual listener. Refuse any attempt to bind outside loopback.
  // The guard only blocks unsafe binds; it never changes the requested host.
  const listen = net.Server.prototype.listen;
  net.Server.prototype.listen = function (...args) {
    const requestedHost = typeof args[0] === 'object' ? args[0]?.host : args[1];
    assert.equal(requestedHost, host, 'TEST SAFETY: non-loopback bind refused');
    this.once('listening', () => process.send({ type: 'listening', address: this.address() }));
    return listen.apply(this, args);
  };
  if (process.argv[3] === 'normal') {
    // Without static OTP, server.ts normally binds all interfaces. For this test
    // use the real Express app/controllers, but an explicitly local listener.
    const imported = await import('../dist/app.js');
    const app = typeof imported.default?.listen === 'function' ? imported.default : imported.default?.default;
    assert.equal(typeof app?.listen, 'function', 'Express app export could not be resolved');
    app.listen(0, host);
  } else {
    await import('../dist/server.js');
  }
}

async function main() {
  assert.equal(mode, '--local', 'Usage: node scripts/sara-otp-integration.mjs --local');
  const port = Number(process.env.SARA_OTP_DB_PORT || '3306');
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid local MySQL port');
  const cfg = { host, port, user: process.env.SARA_OTP_DB_USER || 'root', password: process.env.SARA_OTP_DB_PASSWORD ?? '', connectTimeout: 5000 };
  const pepper = randomBytes(32).toString('hex');
  const staticCode = randomInt(0, 1000000).toString().padStart(6, '0');
  const wrongCode = String((Number(staticCode) + 1) % 1000000).padStart(6, '0');
  const password = `LocalTest${randomBytes(12).toString('hex')}1`;
  const prefix = `otpqa-${randomBytes(8).toString('hex')}`;
  const emails = ['primary', 'expired', 'attempts', 'normal', 'ordinary'].map(s => `${prefix}-${s}@${s === 'ordinary' ? 'example.test' : 'sara.test'}`);
  const [primary, expired, attempts, normal, ordinary] = emails;
  const env = { ...process.env, NODE_ENV: 'development', DB_HOST: host, DB_PORT: String(port), DB_NAME: dbName, DB_USER: cfg.user, DB_PASSWORD: cfg.password, TRUST_PROXY_HOPS: '0', DEV_STATIC_OTP: staticCode, JWT_SECRET: randomBytes(32).toString('hex'), OTP_PEPPER: pepper, CORS_ALLOWED_ORIGINS: 'https://sara.test', RESEND_API_KEY: fakeKey, RESEND_FROM_EMAIL: 'tester@sara.test', NOTIFICATION_PROVIDER: 'mock', DOTENV_CONFIG_OVERRIDE: 'false' };
  // All safety-sensitive variables are explicitly overridden; do not load a local .env.
  env.DOTENV_CONFIG_PATH = fileURLToPath(new URL('./.otp-qa-env-do-not-create', import.meta.url));
  let db; let migrated = false; const children = []; const results = [];
  async function test(id, label, fn) {
    try { await fn(); results.push(true); console.log(`PASS ${id}: ${label}`); }
    catch (e) { results.push(false); console.error(`FAIL ${id}: ${label} — ${e.message}`); }
  }
  const requireStatus = (r, expected) => assert.equal(r.status, expected, `Expected HTTP ${expected}; got ${r.status}; ${r.body?.message ?? ''}`);
  async function getRow(email) {
    const [rows] = await db.execute('SELECT p.idPengguna, p.emailVerifiedAt, v.codeHash, v.attempts FROM Pengguna p LEFT JOIN email_verification_codes v ON v.idPengguna=p.idPengguna WHERE p.email=?', [email]);
    assert.equal(rows.length, 1, 'Expected one test account'); return rows[0];
  }
  async function stop(p) {
    if (p.exitCode !== null || p.signalCode !== null) return;
    const exited = once(p, 'exit'); p.kill();
    await Promise.race([exited, delay(3000)]);
    if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL');
  }
  async function boot(kind, overrides = {}, expectFailure = false) {
    // Reserve a loopback ephemeral port, release it, then launch real server.ts.
    const probe = net.createServer(); probe.listen(0, host); await once(probe, 'listening');
    const chosen = probe.address().port; await new Promise((resolve, reject) => probe.close(e => e ? reject(e) : resolve()));
    const p = fork(script, ['--child', kind], { cwd: root, execArgv: [], env: { ...env, PORT: String(chosen), ...overrides }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    children.push(p); let logs = ''; const mail = []; let binding;
    p.stdout.on('data', b => { logs = (logs + b).slice(-12000); });
    p.stderr.on('data', b => { logs = (logs + b).slice(-12000); });
    p.on('message', m => { if (m.type === 'mail') mail.push(m); if (m.type === 'listening') binding = m.address; });
    let error; p.on('error', e => { error = e; });
    for (let i = 0; i < 200 && !binding && p.exitCode === null && p.signalCode === null && !error; i++) await delay(50);
    if (expectFailure) {
      if (binding) { await stop(p); throw new Error('Production unexpectedly started'); }
      assert.ok(p.exitCode !== null && p.exitCode !== 0, 'Production did not exit with failure');
      assert.match(logs, /DEV_STATIC_OTP is permitted only in development/, 'Startup did not fail for the expected reason');
      return;
    }
    if (!binding) { await stop(p); console.error("Startup diagnostics:", logs.slice(-2000)); throw new Error(`Local backend did not start (${error?.code ?? p.exitCode ?? 'timeout'}). Check build and local dependencies.`); }
    assert.equal(binding.address, host, 'Unexpected network binding');
    const api = `http://${host}:${binding.port}/api`;
    async function req(path, body, token) {
      const r = await fetch(api + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
      return { status: r.status, body: await r.json() };
    }
    const ready = await req('/ready'); requireStatus(ready, 200);
    return { p, mail, binding, req };
  }
  const registration = email => ({ fullName: 'SARA OTP QA', email, password, confirmPassword: password });
  const verify = (s, email, code) => s.req('/auth/verify-email', { email, code });
  const register = (s, email) => s.req('/auth/register', registration(email));
  const login = (s, email) => s.req('/auth/login', { email, password });
  try {
    // Create only the dedicated local schema; never drop or truncate any database.
    const admin = await mysql.createConnection(cfg);
    try { await admin.query('CREATE DATABASE IF NOT EXISTS `sara_dev_otp` CHARACTER SET utf8mb4'); }
    finally { await admin.end(); }
    db = await mysql.createConnection({ ...cfg, database: dbName });
    const [[selected]] = await db.query('SELECT DATABASE() AS name'); assert.equal(selected.name, dbName);
    const migration = spawnSync(process.execPath, ['--import', 'tsx', 'src/db/migrate.ts', 'up'], { cwd: root, env, stdio: 'inherit', timeout: 60000 });
    assert.equal(migration.status, 0, 'Local migration failed; inspect the migration output');
    migrated = true;
    console.log('Local isolated database ready. No real Resend credentials used.');
    const s = await boot('static'); let token;
    await test('OTP-01', 'register synthetic user; stored HMAC; no email', async () => {
      const r = await register(s, primary); requireStatus(r, 201); assert.equal(r.body.success, true);
      const row = await getRow(primary); assert.equal(row.emailVerifiedAt, null); assert.equal(row.attempts, 0);
      assert.equal(row.codeHash === digest(pepper, row.idPengguna, staticCode), true, 'HMAC mismatch');
      assert.equal(Object.hasOwn(r.body, 'code'), false); assert.equal(s.mail.length, 0);
    });
    await test('OTP-02', 'login before verification = 403', async () => { const r = await login(s, primary); requireStatus(r, 403); assert.equal(r.body.code, 'EMAIL_NOT_VERIFIED'); });
    await test('OTP-03', 'wrong OTP = 400; attempt persisted', async () => { requireStatus(await verify(s, primary, wrongCode), 400); const row = await getRow(primary); assert.equal(row.attempts, 1); assert.equal(row.emailVerifiedAt, null); });
    await test('OTP-04', 'correct OTP = 200; verified and OTP consumed', async () => { requireStatus(await verify(s, primary, staticCode), 200); const row = await getRow(primary); assert.ok(row.emailVerifiedAt); assert.equal(row.codeHash, null); });
    await test('OTP-05', 'login after verification = 200 + JWT', async () => { const r = await login(s, primary); requireStatus(r, 200); token = r.body?.data?.token; assert.ok(typeof token === 'string' && token.split('.').length === 3, 'JWT missing'); assert.equal(r.body.data.user.email, primary); });
    await test('OTP-06', 'profile with valid JWT = 200', async () => { assert.ok(token, 'Requires OTP-05'); const r = await s.req('/auth/me', undefined, token); requireStatus(r, 200); assert.equal(r.body.data.email, primary); assert.equal(r.body.data.emailVerified, true); });
    await test('OTP-07', 'missing and invalid JWT = 401', async () => { requireStatus(await s.req('/auth/me'), 401); requireStatus(await s.req('/auth/me', undefined, 'invalid.jwt.token'), 401); });
    await test('OTP-08', 'expired OTP = 400', async () => {
      requireStatus(await register(s, expired), 201); const row = await getRow(expired);
      // Change expiry only for this random test account; no real-time wait needed.
      await db.execute('UPDATE email_verification_codes SET expiresAt=DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 SECOND) WHERE idPengguna=?', [row.idPengguna]);
      requireStatus(await verify(s, expired, staticCode), 400); assert.equal((await getRow(expired)).emailVerifiedAt, null);
    });
    await test('OTP-09', 'five wrong attempts; correct OTP then rejected = 429', async () => {
      requireStatus(await register(s, attempts), 201);
      for (let i = 0; i < 5; i++) requireStatus(await verify(s, attempts, wrongCode), 400);
      const r = await verify(s, attempts, staticCode); requireStatus(r, 429); assert.match(r.body.message, /Too many attempts/);
      const row = await getRow(attempts); assert.equal(row.attempts, 5); assert.equal(row.emailVerifiedAt, null);
      requireStatus(await s.req('/auth/resend-otp', { email: attempts }), 200); assert.equal((await getRow(attempts)).attempts, 5, 'Cooldown must not reset attempts');
      await db.execute('UPDATE email_verification_codes SET createdAt=DATE_SUB(UTC_TIMESTAMP(), INTERVAL 61 SECOND) WHERE idPengguna=?', [row.idPengguna]);
      requireStatus(await s.req('/auth/resend-otp', { email: attempts }), 200); assert.equal((await getRow(attempts)).attempts, 0, 'Resend after cooldown must reset attempts');
      requireStatus(await verify(s, attempts, staticCode), 200);
    });
    await test('OTP-10', 'production rejects static OTP before listening', () => boot('production', { NODE_ENV: 'production', NOTIFICATION_PROVIDER: 'fcm' }, true));
    await test('OTP-11', 'actual server listener bound to loopback', async () => { assert.equal(s.binding.address, host); assert.equal(s.binding.family, 'IPv4'); requireStatus(await s.req('/health'), 200); });
    await test('OTP-12', 'normal email path with static disabled; also ordinary email with static enabled', async () => {
      const verifyMail = async (server, email) => {
        const count = server.mail.length; const r = await register(server, email); requireStatus(r, 201);
        for (let i = 0; i < 40 && server.mail.length === count; i++) await delay(25);
        assert.equal(server.mail.length, count + 1, 'Expected one intercepted Resend request');
        const mail = server.mail[count]; assert.ok((Array.isArray(mail.to) ? mail.to : [mail.to]).includes(email), 'Wrong email recipient');
        const row = await getRow(email); assert.equal(row.codeHash === digest(pepper, row.idPengguna, mail.code), true, 'Generated OTP HMAC mismatch');
        requireStatus(await verify(server, email, mail.code), 200); assert.ok((await getRow(email)).emailVerifiedAt);
      };
      assert.equal(s.mail.length, 0, 'Synthetic static OTP must never call Resend');
      await verifyMail(s, ordinary);
      const n = await boot('normal', { DEV_STATIC_OTP: '' });
      try { await verifyMail(n, normal); } finally { await stop(n.p); }
    });
    console.log(`\nSARA OTP ACCEPTANCE: ${results.filter(Boolean).length}/12 PASS`);
    if (results.length !== 12 || results.some(r => !r)) process.exitCode = 1;
  } finally {
    for (const p of children) await stop(p);
    if (db) {
      try {
        // Only our unique synthetic test accounts; FK cascades remove their OTP rows.
        if (migrated) {
          for (const email of emails) await db.execute('DELETE FROM Pengguna WHERE email=?', [email]);
          console.log('Cleanup: test accounts removed; local schema retained.');
        }
      } finally { await db.end(); }
    }
  }
}

try { if (mode === '--child') await child(); else await main(); }
catch (e) {
  if (mode === '--child') console.error(e.message);
  else console.error('OTP QA stopped:', e.code ?? e.message);
  process.exitCode = 1;
}
