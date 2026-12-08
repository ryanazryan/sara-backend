import { raw, type RequestHandler } from "express";
import { MAX_VOICE_BYTES, transcribeVoice, VoiceError } from "../services/voice.service.js";

const parseWav = raw({ type: "audio/wav", limit: MAX_VOICE_BYTES, inflate: false });
// Router authentication and rate limiting run before this parser.
export const readVoiceAudio: RequestHandler = (req, res, next) => {
  if (!req.is("audio/wav")) { res.status(415).json({ success: false, code: "VOICE_MEDIA_TYPE", message: "Content-Type must be audio/wav" }); return; }
  if (process.env.VOICE_ENABLED !== "true" || !process.env.GROQ_API_KEY?.trim()) { res.status(503).json({ success: false, code: "VOICE_DISABLED", message: "Voice input is not configured; use text input instead" }); return; }
  parseWav(req, res, (error?: unknown) => {
    if (error && typeof error === "object" && "type" in error && error.type === "entity.too.large") {
      res.status(413).json({ success: false, code: "VOICE_TOO_LARGE", message: "Audio body exceeds 2 MiB" }); return;
    }
    next(error);
  });
};
export const transcribeVoiceAudio: RequestHandler = async (req, res) => {
  try { res.json({ success: true, data: await transcribeVoice(req.body) }); }
  catch (error) {
    if (!(error instanceof VoiceError)) throw error;
    res.status(error.status).json({ success: false, code: error.code, message: error.message });
  }
};
