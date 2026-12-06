import { parseId, parsePagination, parseUtcDate, type Validation } from "./activity.validators.js";

const invalid = <T>(message: string): Validation<T> => ({ ok: false, message });
const object = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
const known = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every(k => keys.includes(k));
export const activityOrders = {
  newest: "a.idAktivitas DESC",
  oldest: "a.idAktivitas ASC",
  startAsc: "a.waktuMulai IS NULL ASC, a.waktuMulai ASC, a.idAktivitas ASC",
  startDesc: "a.waktuMulai IS NULL ASC, a.waktuMulai DESC, a.idAktivitas DESC",
  nameAsc: "a.namaAktivitas ASC, a.idAktivitas ASC",
  nameDesc: "a.namaAktivitas DESC, a.idAktivitas DESC",
} as const;
export type ActivitySearch = {limit:number;offset:number;q?:string;status?:string;kategori?:string;prioritas?:string;idKegiatan?:number|null;from?:string;to?:string;sort:keyof typeof activityOrders};
export function parseActivitySearch(value: unknown): Validation<ActivitySearch> {
  const q = object(value);
  if (!q || !known(q,["limit","offset","q","status","kategori","prioritas","idKegiatan","from","to","sort"])) return invalid("Unknown activity query field");
  const page = parsePagination(q);
  if (!page.ok) return page;
  const sort = q.sort ?? "newest";
  if (typeof sort !== "string" || !Object.hasOwn(activityOrders,sort)) return invalid("Invalid sort");
  const data: ActivitySearch = {...page.data,sort:sort as ActivitySearch["sort"]};
  for (const [field,max] of [["q",100],["status",50],["kategori",100],["prioritas",50]] as const) {
    if (!Object.hasOwn(q,field)) continue;
    const val = q[field];
    if (typeof val !== "string" || !val.trim() || val.trim().length > max) return invalid(`Invalid ${field}`);
    data[field] = val.trim();
  }
  if (Object.hasOwn(q,"idKegiatan")) {
    const id = q.idKegiatan === "null" ? null : parseId(q.idKegiatan);
    if (id === null && q.idKegiatan !== "null") return invalid("Invalid idKegiatan");
    data.idKegiatan = id;
  }
  if (Object.hasOwn(q,"from") || Object.hasOwn(q,"to")) {
    const from=parseUtcDate(q.from),to=parseUtcDate(q.to);
    if (typeof from!=="string"||typeof to!=="string"||from>=to||!/^\d{4}-/.test(from)||!/^\d{4}-/.test(to)) return invalid("from and to require ordered explicit-zone timestamps");
    data.from=from; data.to=to;
  }
  return {ok:true,data};
}
export function activityWhere(owner:number, q:ActivitySearch):{sql:string;params:(string|number)[]} {
  const clauses=["a.idPengguna = ?"],params:(string|number)[]=[owner];
  if(q.q!==undefined){clauses.push("a.namaAktivitas LIKE ? ESCAPE '!'");params.push(`%${q.q.replace(/[!%_]/g,m=>`!${m}`)}%`);}
  for(const field of ["status","kategori","prioritas"] as const){if(q[field]!==undefined){clauses.push(`a.${field} = ?`);params.push(q[field]);}}
  if(q.idKegiatan===null) clauses.push("a.idKegiatan IS NULL");
  else if(q.idKegiatan!==undefined){clauses.push("a.idKegiatan = ?");params.push(q.idKegiatan);}
  if(q.from!==undefined&&q.to!==undefined){clauses.push("a.waktuMulai >= ? AND a.waktuMulai < ?");params.push(q.from,q.to);}
  return {sql:clauses.join(" AND "),params};
}
export type DashboardQuery={timeZone:string;todayLimit:number;upcomingLimit:number};
export function parseDashboardQuery(value:unknown):Validation<DashboardQuery>{
  const q=object(value);
  if(!q||!known(q,["timeZone","todayLimit","upcomingLimit"]))return invalid("Invalid dashboard query");
  if(typeof q.timeZone!=="string"||q.timeZone.length<3||q.timeZone.length>80||!/[A-Za-z]/.test(q.timeZone))return invalid("timeZone must be an IANA time zone");
  try{new Intl.DateTimeFormat("en-US",{timeZone:q.timeZone}).format();}catch{return invalid("Invalid timeZone");}
  const limit=(v:unknown,d:number,max:number)=>v===undefined?d:typeof v==="string"&&/^[1-9]\d*$/.test(v)&&Number(v)<=max?Number(v):null;
  const todayLimit=limit(q.todayLimit,20,100),upcomingLimit=limit(q.upcomingLimit,5,20);
  if(todayLimit===null||upcomingLimit===null)return invalid("todayLimit must be 1-100 and upcomingLimit 1-20");
  return {ok:true,data:{timeZone:q.timeZone,todayLimit,upcomingLimit}};
}
export function parseInboxQuery(value:unknown):Validation<{limit:number;offset:number;read:"all"|"read"|"unread"}>{
  const q=object(value);
  if(!q||!known(q,["limit","offset","read"]))return invalid("Invalid inbox query");
  const p=parsePagination(q);if(!p.ok)return p;
  const read=q.read??"all";
  if(read!=="all"&&read!=="read"&&read!=="unread")return invalid("read must be all, read or unread");
  return {ok:true,data:{...p.data,read}};
}
export function parseInboxId(value:unknown):string|null{
  if(typeof value!=="string"||!/^[1-9]\d{0,19}$/.test(value)||BigInt(value)>18446744073709551615n)return null;
  return value;
}
