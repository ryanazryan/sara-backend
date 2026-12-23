import { setTimeout as sleep } from "node:timers/promises";
import { writeLog } from "../utils/structured-logger.js";

const transientStatuses = new Set([500, 502, 503, 504]);

/**
 * Only retry the read-only provider inference request, never the SARA
 * conversation transaction, attachment insert or activity confirmation.
 * Preserve the original abort signal, concurrency slot and total timeout.
 */
export async function fetchInferenceWithRetry(
  operation: "conversation" | "media",
  request: typeof fetch,
  url: string,
  options: RequestInit & { signal: AbortSignal },
): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    options.signal.throwIfAborted();
    let response: Response;
    try {
      response = await request(url, options);
    } catch (error) {
      if (options.signal.aborted) throw error;
      const retry = attempt === 1 && error instanceof TypeError;
      writeLog("warn", `ai.${operation}.provider_${retry ? "retry" : "failure"}`, {
        attempt, errorType: "TRANSPORT_ERROR",
      });
      if (!retry) throw error;
      await sleep(500 + Math.floor(Math.random() * 250), undefined, { signal: options.signal });
      continue;
    }

    if (response.ok) {
      if (attempt > 1) writeLog("info", `ai.${operation}.provider_recovered`, {
        attempt, statusCode: response.status,
      });
      return response;
    }

    const retry = attempt === 1 && transientStatuses.has(response.status) && !options.signal.aborted;
    writeLog("warn", `ai.${operation}.provider_${retry ? "retry" : "failure"}`, {
      attempt, statusCode: response.status,
    });
    if (!retry) return response; // Existing safe API error mappings stay intact.
    void response.body?.cancel().catch(() => {});
    await sleep(500 + Math.floor(Math.random() * 250), undefined, { signal: options.signal });
  }
}
