import type { Request, Response } from "express";
import { assertSchemaReady } from "../services/schema-readiness.service.js";

export const healthCheck = (_req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    message: "SARA Backend is running",
  });
};

/** Readiness checks connectivity and the complete migration ledger. */
export const readinessCheck = async (_req: Request, res: Response): Promise<void> => {
  try {
    await assertSchemaReady();
    res.status(200).json({ success: true, status: "ready" });
  } catch {
    // Don't leak database hostnames, SQL, credentials, or connection errors.
    res.status(503).json({ success: false, status: "not_ready" });
  }
};
