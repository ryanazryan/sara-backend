import type { Request,Response } from "express";
import pool from "../config/database.js";
import { publicLegal, readLegalConfig } from "../config/legal-consent.js";
import { parseConsent } from "../validators/legal-consent.validators.js";
import { LegalVersionConflict, readLegalConsent, recordLegalConsent } from "../services/legal-consent.service.js";
import { lockDeviceSession } from "../services/device-session.service.js";
import { readSnapshot } from "../services/read-snapshot.service.js";
export function getLegal(_req:Request,res:Response):void {
  res.json({success:true,data:publicLegal(readLegalConfig())});
}
export async function getConsents(_req:Request,res:Response):Promise<void> {
  const config=readLegalConfig();
  const data=await readSnapshot(db=>readLegalConsent(db,res.locals.authUserId as number,config));
  res.json({success:true,data});
}
export async function acceptConsents(req:Request,res:Response):Promise<void> {
  const config=readLegalConfig(), parsed=parseConsent(req.body,config);
  if(!parsed.ok){res.status(parsed.status).json({success:false,code:parsed.code,message:parsed.message});return;}
  if(config.mode==="disabled"||!parsed.data) throw new Error("Unexpected consent validation state");
  const claims={userId:res.locals.authUserId as number,authVersion:res.locals.authVersion as number,sessionId:(res.locals.authSessionId??null) as string|null};
  if(!claims.sessionId){res.status(409).json({success:false,code:"SESSION_UPGRADE_REQUIRED",message:"Log in again before accepting legal documents"});return;}
  const db=await pool.getConnection();
  try{
    await db.beginTransaction();
    if(!await lockDeviceSession(db,claims)){await db.rollback();res.status(401).json({success:false,code:"SESSION_REVOKED",message:"Session unavailable"});return;}
    await recordLegalConsent(db,claims.userId,config);
    const data=await readLegalConsent(db,claims.userId,config);
    await db.commit();res.json({success:true,data});
  }catch(e){
    await db.rollback();
    if(e instanceof LegalVersionConflict){res.status(409).json({success:false,code:"LEGAL_VERSION_CONFLICT",message:"Legal document version conflict; contact support"});return;}
    throw e;
  }finally{db.release();}
}
