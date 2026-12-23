import { raw, type RequestHandler, type Response } from "express";
import { mediaType, MAX_MEDIA_BYTES, MediaError, type SourceType } from "../validators/multimodal.validators.js";
import { extractMedia, mediaConfig, MAX_MEDIA_IN_FLIGHT } from "../services/multimodal.service.js";
const parser = raw({type:()=>true,limit:MAX_MEDIA_BYTES,inflate:false});
let admitted = 0;
function send(res:Response,status:number,code:string,message:string) { res.locals.errorCode=code; res.status(status).json({success:false,code,message}); }
// Auth and the three rate limiters run BEFORE raw upload parsing.
export function readMedia(source:SourceType):RequestHandler {
  return (req,res,next)=>{
    const mime = mediaType(req.get("Content-Type"),source);
    if (!mime || (req.get("Content-Encoding") ?? "identity").toLowerCase() !== "identity") { send(res,415,"MEDIA_TYPE","Unsupported Content-Type or Content-Encoding");return; }
    if (!mediaConfig()) { send(res,503,"MEDIA_DISABLED","Media extraction is not configured; use text input instead");return; }
    if (admitted >= MAX_MEDIA_IN_FLIGHT) { send(res,429,"MEDIA_BUSY","Media extraction is busy; retry later");return; }
    admitted++;
    let released=false;
    const release=()=>{if(!released){released=true;admitted--;}};
    res.once("finish",release);res.once("close",release);
    res.locals.mediaMime=mime;
    parser(req,res,(error?:unknown)=>{
      if (error && typeof error === "object" && "type" in error) {
        if(error.type === "entity.too.large"){send(res,413,"MEDIA_TOO_LARGE","File exceeds 5 MiB");return;}
        if(error.type === "encoding.unsupported"){send(res,415,"MEDIA_TYPE","Unsupported Content-Encoding");return;}
      }
      next(error);
    });
  };
}
export const extractUploadedMedia:RequestHandler=async(req,res)=>{
  try { res.json({success:true,data:await extractMedia(req.body,res.locals.mediaMime)}); }
  catch(error){if(!(error instanceof MediaError))throw error;send(res,error.status,error.code,error.message);}
};
