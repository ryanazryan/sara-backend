# Local development-only static OTP

This is an opt-in developer feature for synthetic users in an isolated local
MySQL database. Do not use on the public staging API, production, a reverse
proxy, public tunnel, or shared database. Do not point the mobile team's shared
Remote Config at this local service. This feature does not change the API contract.

Create an empty local database `sara_dev_otp`, then configure the ignored `.env`
with local DB credentials, unique local JWT_SECRET and OTP_PEPPER (at least 32
bytes each), and the following settings:

```dotenv
NODE_ENV=development
DB_HOST=127.0.0.1
DB_NAME=sara_dev_otp
TRUST_PROXY_HOPS=0
DEV_STATIC_OTP=123456
```

Run local migrations and `yarn dev`. When enabled, the server binds to
127.0.0.1 only. The code is configured locally, not returned in API responses.
Synthetic `@sara.test` users receive the configured OTP without a Resend call.
Other users still use random OTP and Resend. The existing HMAC, expiry, attempt
limit, resend cooldown, verification and JWT flow are unchanged.

Manual acceptance checks using a new synthetic account:

- Register `tester01@sara.test`: 201; no email sent.
- Login before verification: 403.
- Wrong OTP: 400; correct OTP within five minutes: 200.
- Login after verification: 200; GET /api/auth/me with Bearer token: 200.
- Missing/invalid JWT: 401; expired OTP: 400; attempt cap remains enforced.
- A nonempty DEV_STATIC_OTP in NODE_ENV=production must fail startup.

Run `yarn typecheck`, `yarn build`, `yarn test:unit`, and `yarn qa:contract`.
Do not run integration tests against the dev or production database; the existing
runner requires `sara_migration_test`. Never commit local .env or credentials.
Unset DEV_STATIC_OTP to disable the feature. Destroy the disposable database
when done; never migrate synthetic verified users to staging/production.
