import { randomBytes } from "node:crypto";
import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import pool from "../config/database.js";
import { verifyPassword } from "./auth.service.js";
import { lockDeviceSession, revokeDeviceBindings } from "./device-session.service.js";
import { createSessionLocked, type SessionClaims } from "./session.service.js";
import type { DeviceMetadata } from "../validators/session.validators.js";
import { base32, digest, encryptionKey, matchStep, provisioningUri, recoveryHash, recoverySet, seal, unseal } from "./totp-crypto.js";

type User = RowDataPacket & { idPengguna:number; nama:string; email:string; password:string; authVersion:number; emailVerifiedAt:Date|null };
type Factor = RowDataPacket & { secretCipher:string; enabledAt:Date|null; setupVersion:number; setupValid:number; lastUsedStep:number|string; recoveryHashes:string; challengeHash:string|null; challengeVersion:number|null; challengeValid:number; challengeDeviceName:string|null; challengePlatform:DeviceMetadata["platform"]; failureCount:number; budgetActive:number };
export type Reply = { status:number; body:Record<string,unknown> };
const ok = (data:Record<string,unknown>,status=200):Reply=>({status,body:{success:true,data}});
const err = (status:number,code:string,message:string):Reply=>({status,body:{success:false,code,message}});
const invalid = ()=>err(401,"MFA_INVALID","Invalid credentials, challenge or factor");
const limited = ()=>err(429,"MFA_RATE_LIMITED","Too many factor attempts. Try again later.");
const unavailable = ()=>err(503,"MFA_UNAVAILABLE","Two-factor authentication is temporarily unavailable");
const conflict = ()=>err(409,"MFA_STATE_CONFLICT","Two-factor authentication state changed; restart the operation");
async function tx<T>(fn:(db:PoolConnection)=>Promise<T>):Promise<T>{
  const db=await pool.getConnection();try{await db.beginTransaction();const r=await fn(db);await db.commit();return r;}catch(e){await db.rollback();throw e;}finally{db.release();}
}
async function userLock(db:PoolConnection,id:number){
  const [rows]=await db.execute<User[]>("SELECT idPengguna,nama,email,password,authVersion,emailVerifiedAt FROM Pengguna WHERE idPengguna=? FOR UPDATE",[id]);return rows[0];
}
async function factorLock(db:PoolConnection,id:number){
  const [rows]=await db.execute<Factor[]>(`SELECT *, (setupExpiresAt>UTC_TIMESTAMP(6)) AS setupValid,
    (challengeExpiresAt>UTC_TIMESTAMP(6)) AS challengeValid,
    (failureWindowStart>DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 15 MINUTE)) AS budgetActive
    FROM user_totp WHERE idPengguna=? FOR UPDATE`,[id]);return rows[0];
}
function hashes(f:Factor):string[]{const x:unknown=JSON.parse(f.recoveryHashes);if(!Array.isArray(x)||!x.every(v=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v)))throw Error("Invalid recovery state");return x;}
function blocked(f:Factor){return f.budgetActive===1&&f.failureCount>=5;}
async function failure(db:PoolConnection,id:number,f:Factor){
  const n=f.budgetActive===1?f.failureCount+1:1;
  await db.execute("UPDATE user_totp SET failureCount=?, failureWindowStart=IF(?,failureWindowStart,UTC_TIMESTAMP(6)) WHERE idPengguna=?",[n,f.budgetActive===1,id]);
  return n>=5?limited():invalid();
}
async function clearFailures(db:PoolConnection,id:number){await db.execute("UPDATE user_totp SET failureCount=0,failureWindowStart=NULL WHERE idPengguna=?",[id]);}
async function invalidateSessions(db:PoolConnection,id:number){
  await db.execute("UPDATE Pengguna SET authVersion=authVersion+1 WHERE idPengguna=?",[id]);
  await db.execute("UPDATE auth_sessions SET revokedAt=UTC_TIMESTAMP(6) WHERE idPengguna=? AND revokedAt IS NULL",[id]);
  await revokeDeviceBindings(db,id,null);
  await db.execute("UPDATE user_totp SET challengeHash=NULL,challengeExpiresAt=NULL,challengeVersion=NULL,challengeDeviceName=NULL,challengePlatform=NULL WHERE idPengguna=?",[id]);
}
function keyOrNull(){try{return encryptionKey();}catch{return null;}}
async function consume(db:PoolConnection,u:User,f:Factor,code:string,method:"totp"|"recovery",key:Buffer):Promise<Reply|null>{
  if(blocked(f))return limited();
  if(method==="totp"){
    let secret:Buffer;try{secret=unseal(f.secretCipher,key,u.idPengguna);}catch{return unavailable();}
    const step=matchStep(secret,code,Date.now(),Number(f.lastUsedStep));
    if(step===null)return failure(db,u.idPengguna,f);
    await db.execute("UPDATE user_totp SET lastUsedStep=? WHERE idPengguna=?",[step,u.idPengguna]);
  }else{
    const h=recoveryHash(code), stored=hashes(f);if(!h||!stored.includes(h))return failure(db,u.idPengguna,f);
    await db.execute("UPDATE user_totp SET recoveryHashes=? WHERE idPengguna=?",[JSON.stringify(stored.filter(x=>x!==h)),u.idPengguna]);
  }
  await clearFailures(db,u.idPengguna);return null;
}
function sessionReply(result:Awaited<ReturnType<typeof createSessionLocked>>,u:User):Reply{
  if(result.kind==="limit")return err(409,"SESSION_LIMIT","Active session limit reached; revoke another session");
  if(result.kind!=="ok")return invalid();
  return ok({...result.data,user:{id:u.idPengguna,name:u.nama,email:u.email}});
}
// Called only after password verification. The parent lock and authVersion check
// make the password check, MFA state decision and session issuance race-safe.
export async function beginLogin(id:number,version:number,device:DeviceMetadata):Promise<Reply>{
  return tx(async db=>{
    const u=await userLock(db,id);if(!u?.emailVerifiedAt||u.authVersion!==version)return err(401,"INVALID_CREDENTIALS","Invalid email or password");
    const f=await factorLock(db,id);
    if(!f?.enabledAt)return sessionReply(await createSessionLocked(db,id,version,device),u);
    if(!keyOrNull())return unavailable();if(blocked(f))return limited();
    const challengeToken=randomBytes(32).toString("hex");
    await db.execute(`UPDATE user_totp SET challengeHash=?,challengeVersion=?,challengeExpiresAt=DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 5 MINUTE),challengeDeviceName=?,challengePlatform=? WHERE idPengguna=?`,[digest(challengeToken),version,device.deviceName,device.platform,id]);
    return ok({requiresTwoFactor:true,challengeToken,expiresIn:300,methods:["totp","recovery"]},202);
  });
}
export async function verifyLogin(challengeToken:string,method:"totp"|"recovery",code:string):Promise<Reply>{
  const key=keyOrNull();if(!key)return unavailable();const hash=digest(challengeToken);
  const [matches]=await pool.execute<RowDataPacket[]>("SELECT idPengguna FROM user_totp WHERE challengeHash=?",[hash]);
  if(!matches[0])return invalid();const id=Number(matches[0].idPengguna);
  return tx(async db=>{
    const u=await userLock(db,id);if(!u?.emailVerifiedAt)return invalid();const f=await factorLock(db,id);
    if(!f?.enabledAt||f.challengeHash!==hash||f.challengeValid!==1||f.challengeVersion!==u.authVersion)return invalid();
    const bad=await consume(db,u,f,code,method,key);if(bad)return bad;
    await db.execute("UPDATE user_totp SET challengeHash=NULL,challengeExpiresAt=NULL,challengeVersion=NULL,challengeDeviceName=NULL,challengePlatform=NULL WHERE idPengguna=?",[id]);
    return sessionReply(await createSessionLocked(db,id,u.authVersion,{deviceName:f.challengeDeviceName,platform:f.challengePlatform}),u);
  });
}
async function actor(db:PoolConnection,claims:SessionClaims,password?:string){
  const u=await userLock(db,claims.userId);
  if(!u?.emailVerifiedAt||u.authVersion!==claims.authVersion||!await lockDeviceSession(db,claims))return null;
  if(password!==undefined&&!await verifyPassword(password,u.password))return null;return u;
}
export async function status(claims:SessionClaims):Promise<Reply>{
  return tx(async db=>{const u=await actor(db,claims);if(!u)return invalid();const f=await factorLock(db,u.idPengguna);
    return ok({enabled:Boolean(f?.enabledAt),setupPending:Boolean(f&&!f.enabledAt&&f.setupValid===1&&f.setupVersion===u.authVersion),recoveryCodesRemaining:f?.enabledAt?hashes(f).length:0,available:Boolean(keyOrNull())});});
}
export async function setup(claims:SessionClaims,password:string):Promise<Reply>{
  const key=keyOrNull();if(!key)return unavailable();return tx(async db=>{
    const u=await actor(db,claims,password);if(!u)return invalid();const f=await factorLock(db,u.idPengguna);if(f?.enabledAt)return conflict();if(f&&blocked(f))return limited();
    const secret=randomBytes(20);const cipher=seal(secret,key,u.idPengguna);
    await db.execute(`INSERT INTO user_totp(idPengguna,secretCipher,setupExpiresAt,setupVersion) VALUES(?,?,DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 10 MINUTE),?)
      ON DUPLICATE KEY UPDATE secretCipher=VALUES(secretCipher),setupExpiresAt=VALUES(setupExpiresAt),setupVersion=VALUES(setupVersion),lastUsedStep=-1`,[u.idPengguna,cipher,u.authVersion]);
    return ok({secret:base32(secret),otpauthUri:provisioningUri(u.email,secret),expiresIn:600});
  });
}
export async function enable(claims:SessionClaims,password:string,code:string):Promise<Reply>{
  const key=keyOrNull();if(!key)return unavailable();return tx(async db=>{
    const u=await actor(db,claims,password);if(!u)return invalid();const f=await factorLock(db,u.idPengguna);
    if(!f||f.enabledAt||f.setupValid!==1||f.setupVersion!==u.authVersion)return conflict();
    const bad=await consume(db,u,f,code,"totp",key);if(bad)return bad;
    const recovery=recoverySet();await db.execute("UPDATE user_totp SET enabledAt=UTC_TIMESTAMP(6),setupExpiresAt=NULL,recoveryHashes=? WHERE idPengguna=?",[JSON.stringify(recovery.hashes),u.idPengguna]);
    await invalidateSessions(db,u.idPengguna);return ok({enabled:true,recoveryCodes:recovery.codes,reauthenticate:true});
  });
}
export async function changeFactor(claims:SessionClaims,password:string,method:"totp"|"recovery",code:string,disable:boolean):Promise<Reply>{
  const key=keyOrNull();if(!key)return unavailable();return tx(async db=>{
    const u=await actor(db,claims,password);if(!u)return invalid();const f=await factorLock(db,u.idPengguna);if(!f?.enabledAt)return conflict();
    const bad=await consume(db,u,f,code,method,key);if(bad)return bad;
    await invalidateSessions(db,u.idPengguna);
    if(disable){await db.execute("DELETE FROM user_totp WHERE idPengguna=?",[u.idPengguna]);return ok({enabled:false,reauthenticate:true});}
    const recovery=recoverySet();await db.execute("UPDATE user_totp SET recoveryHashes=? WHERE idPengguna=?",[JSON.stringify(recovery.hashes),u.idPengguna]);
    return ok({enabled:true,recoveryCodes:recovery.codes,reauthenticate:true});
  });
}
