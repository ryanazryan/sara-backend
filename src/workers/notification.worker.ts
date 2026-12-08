import "dotenv/config";
import pool from "../config/database.js";
import { assertSchemaReady } from "../services/schema-readiness.service.js";
import { writeLog } from "../utils/structured-logger.js";
import { dispatchNotifications } from "../services/notification.service.js";

const mode = process.argv[2] ?? "once";
if (mode !== "once" && mode !== "loop") throw new Error("Usage: notifications:run or notifications:worker");
const pollMs = Number(process.env.NOTIFICATION_POLL_MS ?? "10000");
if (!Number.isSafeInteger(pollMs) || pollMs < 1000 || pollMs > 60000)
  throw new Error("NOTIFICATION_POLL_MS must be between 1000 and 60000");
let running = true;
process.on("SIGINT", () => { running = false; });
process.on("SIGTERM", () => { running = false; });

async function main(): Promise<void> {
  try {
    try { await assertSchemaReady(); } catch { writeLog("error","worker.schema_not_ready",{}); throw new Error("Schema not ready"); }
    do {
      const summary = await dispatchNotifications();
      writeLog("info", "worker.notification_tick", { ...summary });
      if (mode === "once" || !running) break;
      await new Promise<void>((resolve) => setTimeout(resolve, pollMs));
    } while (running);
  } finally { await pool.end(); }
}
main().catch((error: unknown) => {
  writeLog("error", "worker.notification_failed", {
    errorType: error instanceof Error ? error.name : "UnknownError",
  });
  process.exitCode = 1;
});
