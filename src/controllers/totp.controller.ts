import type { Request, Response } from "express";
import type { SessionClaims } from "../services/session.service.js";
import * as service from "../services/totp.service.js";
function claims(res:Response):SessionClaims{return {userId:res.locals.authUserId,authVersion:res.locals.authVersion,sessionId:res.locals.authSessionId??null};}
function send(res:Response,r:service.Reply){res.set("Cache-Control","no-store").status(r.status).json(r.body);}
function bad(res:Response){res.status(422).json({success:false,code:"MFA_INVALID_INPUT",message:"Invalid two-factor request"});}
function body(req:Request):Record<string,unknown>{return req.body&&typeof req.body==="object"&&!Array.isArray(req.body)?req.body:{};}
function password(v:unknown):v is string{return typeof v==="string"&&v.length>=1&&v.length<=72;}
function method(v:unknown):v is "totp"|"recovery"{return v==="totp"||v==="recovery";}
function code(v:unknown,m:"totp"|"recovery"):v is string{return typeof v==="string"&&(m==="totp"?/^\d{6}$/.test(v):/^(?:[a-fA-F0-9]{32}|[a-fA-F0-9]{4}(?:-[a-fA-F0-9]{4}){7})$/.test(v));}
export async function totpStatus(_req:Request,res:Response){send(res,await service.status(claims(res)));}
export async function totpSetup(req:Request,res:Response){const b=body(req);if(!password(b.password)){bad(res);return;}send(res,await service.setup(claims(res),b.password));}
export async function totpEnable(req:Request,res:Response){const b=body(req);if(!password(b.password)||!code(b.code,"totp")){bad(res);return;}send(res,await service.enable(claims(res),b.password,b.code));}
export async function totpVerify(req:Request,res:Response){const b=body(req);if(typeof b.challengeToken!=="string"||!/^[0-9a-f]{64}$/.test(b.challengeToken)||!method(b.method)||!code(b.code,b.method)){bad(res);return;}send(res,await service.verifyLogin(b.challengeToken,b.method,b.code));}
async function change(req:Request,res:Response,disable:boolean){const b=body(req);if(!password(b.password)||!method(b.method)||!code(b.code,b.method)){bad(res);return;}send(res,await service.changeFactor(claims(res),b.password,b.method,b.code,disable));}
export async function totpDisable(req:Request,res:Response){await change(req,res,true);}
export async function totpRegenerate(req:Request,res:Response){await change(req,res,false);}
