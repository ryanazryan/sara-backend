import type { Request, Response, RequestHandler } from "express";
import { parseConversationTurnRequest } from "../validators/conversation-turn.validators.js";
import { validInterpretationId } from "../validators/nlp.validators.js";
import { parsePagination } from "../validators/activity.validators.js";
import { TurnError, fail } from "../services/conversation-v2-domain.service.js";
import { executeV2Turn, listV2, readV2, deleteV2, storeAttachment } from "../services/conversation-turn.service.js";
import { readMedia } from "./multimodal.controller.js";
import { readVoiceAudio } from "./voice.controller.js";
import { extractMedia } from "../services/multimodal.service.js";
import { transcribeVoice, VoiceError } from "../services/voice.service.js";
import { MediaError, type MediaType } from "../validators/multimodal.validators.js";
const uid=(res:Response)=>res.locals.authUserId as number;
function threadId(req:Request){const id=req.params.id;if(!validInterpretationId(id))fail(422,"INVALID_ID","Invalid conversation ID");return id.toLowerCase();}
function respond(fn:(req:Request,res:Response)=>Promise<void>):RequestHandler{return async(req,res)=>{try{await fn(req,res);}catch(e){if(e instanceof TurnError||e instanceof VoiceError||e instanceof MediaError){res.locals.errorCode=e.code;const retry=e.status===429||e.status===503?30:undefined;if(retry)res.setHeader("Retry-After",String(retry));res.status(e.status).json({success:false,code:e.code,message:e.message,...(retry?{retryAfter:retry}:{})});return;}throw e;}};}
export const v2Enabled:RequestHandler=(_req,res,next)=>{if(process.env.CONVERSATION_V2_ENABLED!=="true"){res.locals.errorCode="CONVERSATION_V2_DISABLED";res.status(503).json({success:false,code:"CONVERSATION_V2_DISABLED",message:"Conversation V2 is disabled"});return;}next();};
export const turnV2=respond(async(req,res)=>{
  const p=parseConversationTurnRequest(req.body);if(!p.ok)fail(422,"INVALID_INPUT",p.message);const turn=p.data;
  turn.clientTurnId=turn.clientTurnId.toLowerCase();if(turn.conversationId)turn.conversationId=turn.conversationId.toLowerCase();
  if(turn.action==="message"){
    if(turn.locale&&turn.locale!=="id-ID")fail(422,"INVALID_LOCALE","Only id-ID locale is supported");
    if(turn.attachmentIds){turn.attachmentIds=turn.attachmentIds.map(x=>x.toLowerCase());if(new Set(turn.attachmentIds).size!==turn.attachmentIds.length)fail(422,"INVALID_ATTACHMENT","Duplicate attachment IDs");}
  }else{
    if(turn.confirmation.allowOverlap)fail(422,"OVERLAP_DISABLED","Conflict overrides are not enabled");
    if(turn.confirmation.itemIds){const ids=turn.confirmation.itemIds;if(ids.length>10||ids.some(id=>!validInterpretationId(id)))fail(422,"INVALID_SELECTION","Select 1-10 UUID items");turn.confirmation.itemIds=ids.map(x=>x.toLowerCase()).sort();if(new Set(turn.confirmation.itemIds).size!==ids.length)fail(422,"INVALID_SELECTION","Duplicate item IDs");}
  }
  const data=await executeV2Turn(uid(res),turn,res);res.status(200).json({success:true,data});
});
export const listThreadsV2=respond(async(req,res)=>{
  const p=parsePagination(req.query);if(!p.ok)fail(422,"INVALID_INPUT",p.message);
  const raw=req.query.q;if(raw!==undefined&&(typeof raw!=="string"||raw.length>100))fail(422,"INVALID_INPUT","q must be a string of at most 100 characters");
  const {limit,offset}=p.data;const result=await listV2(uid(res),limit,offset,typeof raw==="string"?raw.trim():"");res.json({success:true,...result});
});
export const readThreadV2=respond(async(req,res)=>{res.json({success:true,data:await readV2(uid(res),threadId(req))});});
export const deleteThreadV2=respond(async(req,res)=>{await deleteV2(uid(res),threadId(req));res.status(204).end();});
export const parseV2Attachment:RequestHandler=(req,res,next)=>{
  const mime=(req.get("Content-Type")??"").trim().toLowerCase();
  if((req.get("Content-Encoding")??"identity").toLowerCase()!=="identity"){res.locals.errorCode="MEDIA_TYPE";res.status(415).json({success:false,code:"MEDIA_TYPE",message:"Unsupported Content-Encoding"});return;}
  if(mime==="audio/wav"){readVoiceAudio(req,res,next);return;}
  if(mime==="application/pdf"){readMedia("DOCUMENT")(req,res,next);return;}
  if(["image/jpeg","image/png","image/webp"].includes(mime)){readMedia("IMAGE")(req,res,next);return;}
  res.locals.errorCode="MEDIA_TYPE";res.status(415).json({success:false,code:"MEDIA_TYPE",message:"Use audio/wav, image/jpeg, image/png, image/webp or application/pdf"});
};
export const uploadAttachmentV2=respond(async(req,res)=>{
  const audio=req.get("Content-Type")?.trim().toLowerCase()==="audio/wav";
  if(audio){const result=await transcribeVoice(req.body);res.status(201).json({success:true,data:await storeAttachment(uid(res),"VOICE",result.text)});return;}
  const result=await extractMedia(req.body,res.locals.mediaMime as MediaType);res.status(201).json({success:true,data:await storeAttachment(uid(res),result.sourceType,result.extractedText)});
});
