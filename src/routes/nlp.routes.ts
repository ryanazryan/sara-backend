import { Router } from "express";
import { parseBatch, readBatch, confirmBatch } from "../controllers/nlp-batch.controller.js";
import { readMedia, extractUploadedMedia } from "../controllers/multimodal.controller.js";
import { readVoiceAudio, transcribeVoiceAudio } from "../controllers/voice.controller.js";
import { rateLimit } from "express-rate-limit";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { parseNaturalLanguage, readInterpretation, confirmInterpretation, readInterpretationConflicts } from "../controllers/nlp.controller.js";
import { createConversation, listConversations, readConversation, appendConversationMessage, reviseConversation, deleteConversation, handleConversationTurn } from "../controllers/conversation.controller.js";

const router = Router();
router.use(requireAuth);
// Parse and confirm consume the same IP budget; both may mutate persistent state.
const parseLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30,
  standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: "Too many NLP requests. Try again later." } });
// Additional per-account budget; existing shared IP budget remains in place.
const accountParseLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10,
  keyGenerator: (_req, res) => "user:" + String(res.locals.authUserId),
  standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: "Too many NLP requests. Try again later." } });
const voiceIpLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { success: false, code: "VOICE_RATE_LIMITED", message: "Too many voice requests" } });
const voiceAccountLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, keyGenerator: (_req,res)=>"voice:"+String(res.locals.authUserId), standardHeaders: true, legacyHeaders: false, message: { success: false, code: "VOICE_RATE_LIMITED", message: "Too many voice requests" } });
const voiceGlobalLimiter = rateLimit({ windowMs: 60_000, limit: 15, keyGenerator: ()=>"voice-global", standardHeaders: true, legacyHeaders: false, message: { success: false, code: "VOICE_RATE_LIMITED", message: "Voice service busy" } });
router.post("/audio/transcribe", voiceIpLimiter, voiceAccountLimiter, voiceGlobalLimiter, readVoiceAudio, transcribeVoiceAudio);
const mediaIpLimiter = rateLimit({windowMs:15*60_000,limit:20,standardHeaders:true,legacyHeaders:false,message:{success:false,code:"MEDIA_RATE_LIMITED",message:"Too many media requests"}});
const mediaAccountLimiter = rateLimit({windowMs:15*60_000,limit:5,keyGenerator:(_req,res)=>"media:"+String(res.locals.authUserId),standardHeaders:true,legacyHeaders:false,message:{success:false,code:"MEDIA_RATE_LIMITED",message:"Too many media requests"}});
const mediaGlobalLimiter = rateLimit({windowMs:60_000,limit:10,keyGenerator:()=>"media-global",standardHeaders:true,legacyHeaders:false,message:{success:false,code:"MEDIA_RATE_LIMITED",message:"Media service busy"}});
router.post("/image/extract",mediaIpLimiter,mediaAccountLimiter,mediaGlobalLimiter,readMedia("IMAGE"),extractUploadedMedia);
router.post("/document/extract",mediaIpLimiter,mediaAccountLimiter,mediaGlobalLimiter,readMedia("DOCUMENT"),extractUploadedMedia);
// Batch parse shares existing NLP budgets and also has a separate account cap.
const batchAccountLimiter = rateLimit({windowMs:15*60_000,limit:5,keyGenerator:(_req,res)=>"batch:"+String(res.locals.authUserId),standardHeaders:true,legacyHeaders:false,message:{success:false,code:"BATCH_RATE_LIMITED",message:"Too many batch requests"}});
router.post("/batch/parse", parseLimiter, accountParseLimiter, batchAccountLimiter, parseBatch);
router.get("/batch/interpretations/:id", parseLimiter, readBatch);
router.post("/batch/interpretations/:id/confirm", parseLimiter, confirmBatch);
router.post("/parse", parseLimiter, accountParseLimiter, parseNaturalLanguage);
router.get("/interpretations/:id", readInterpretation);
router.post("/interpretations/:id/confirm", parseLimiter, confirmInterpretation);
router.get("/interpretations/:id/conflicts", parseLimiter, readInterpretationConflicts);
router.post("/conversations", parseLimiter, createConversation);
router.get("/conversations", listConversations);
router.get("/conversations/:id", readConversation);
router.post("/conversations/:id/messages", parseLimiter, accountParseLimiter, appendConversationMessage);
router.post("/conversations/:id/revise", parseLimiter, reviseConversation);
router.delete("/conversations/:id", parseLimiter, deleteConversation);
router.post("/conversation", parseLimiter, accountParseLimiter, handleConversationTurn);
export default router;
