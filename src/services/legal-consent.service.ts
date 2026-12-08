import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import { publicLegal, type LegalConfig } from "../config/legal-consent.js";
type Enabled = Exclude<LegalConfig,{mode:"disabled"}>;
type ConsentRow = RowDataPacket & { documentKind:"TERMS"|"PRIVACY"; documentVersion:string; documentUrl:string; acceptedAt:string };
export class LegalVersionConflict extends Error {}
async function currentRows(db:PoolConnection, owner:number, config:Enabled):Promise<ConsentRow[]> {
  const [rows]=await db.execute<ConsentRow[]>(`SELECT documentKind, documentVersion, documentUrl,
    DATE_FORMAT(acceptedAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS acceptedAt FROM user_legal_consents
    WHERE idPengguna=? AND ((documentKind='TERMS' AND documentVersion=?) OR (documentKind='PRIVACY' AND documentVersion=?))`,
    [owner,config.terms.version,config.privacy.version]);
  return rows;
}
// Caller must hold the parent user lock (or have inserted that user in this transaction).
// Existing acknowledgements and timestamps are never overwritten.
export async function recordLegalConsent(db:PoolConnection, owner:number, config:Enabled):Promise<void> {
  const rows=await currentRows(db,owner,config);
  for (const [kind,doc] of [["TERMS",config.terms],["PRIVACY",config.privacy]] as const) {
    const prior=rows.find(row=>row.documentKind===kind);
    if (prior) {
      if (prior.documentUrl!==doc.url) throw new LegalVersionConflict("Published version must not be reused for a different URL");
      continue;
    }
    await db.execute(`INSERT INTO user_legal_consents (idPengguna,documentKind,documentVersion,documentUrl,acceptedAt)
      VALUES (?,?,?,?,UTC_TIMESTAMP(6))`,[owner,kind,doc.version,doc.url]);
  }
}
export async function readLegalConsent(db:PoolConnection,owner:number,config:LegalConfig) {
  if(config.mode==="disabled") return {...publicLegal(config),currentAccepted:false};
  const rows=await currentRows(db,owner,config);
  const accepted=(kind:"TERMS"|"PRIVACY",url:string)=>rows.find(row=>row.documentKind===kind&&row.documentUrl===url)?.acceptedAt??null;
  const terms={...config.terms,acceptedAt:accepted("TERMS",config.terms.url)};
  const privacy={...config.privacy,acceptedAt:accepted("PRIVACY",config.privacy.url)};
  return {mode:config.mode,terms,privacy,currentAccepted:terms.acceptedAt!==null&&privacy.acceptedAt!==null};
}
