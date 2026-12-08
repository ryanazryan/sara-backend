import "dotenv/config";
import app from "./app.js";
import pool from "./config/database.js";
import { assertProductionSecurityConfig } from "./config/http-security.js";
import { readDevOtp } from "./config/dev-otp.js";
import { encryptionKey } from "./services/totp-crypto.js";
import { readLegalConfig } from "./config/legal-consent.js";
import { writeLog } from "./utils/structured-logger.js";

assertProductionSecurityConfig(process.env);
readLegalConfig(process.env);
encryptionKey(); // Fail startup on an invalid configured MFA key.
const PORT = Number(process.env.PORT) || 3000;
const devOtpEnabled = readDevOtp(process.env) !== undefined;
const onListening = () => {
  writeLog("info", "server.started", { port: PORT });
};
// A static-OTP server must never listen on a public network interface.
const server = devOtpEnabled
  ? app.listen(PORT, "127.0.0.1", onListening)
  : app.listen(PORT, onListening);

let stopping = false;
const SHUTDOWN_TIMEOUT_MS = 15_000;
async function shutdown(signal: "SIGTERM" | "SIGINT"): Promise<void> {
  if (stopping) return;
  stopping = true;
  writeLog("info", "server.shutdown_start", { signal });
  const deadline = setTimeout(() => {
    writeLog("error", "server.shutdown_timeout", { signal });
    server.closeAllConnections();
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  try {
    // Stop accepting new HTTP requests, drain active connections, close MySQL pool.
    await new Promise<void>((resolve, reject) => {
      server.close((error?: Error) => error ? reject(error) : resolve());
      server.closeIdleConnections();
    });
    await pool.end();
    writeLog("info", "server.shutdown_complete", { signal });
  } catch (error) {
    writeLog("error", "server.shutdown_failed", {
      signal, errorType: error instanceof Error ? error.name : "UnknownError",
    });
    process.exitCode = 1;
  } finally {
    clearTimeout(deadline);
  }
}

process.once("SIGTERM", () => { void shutdown("SIGTERM"); });
process.once("SIGINT", () => { void shutdown("SIGINT"); });
