import { createHash } from "node:crypto";

// Documentation data is read only from the bundled, version-controlled OpenAPI file.
type Dict = Record<string, unknown>;
const object = (value: unknown): Dict => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Dict : {};
const arr = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const string = (value: unknown, fallback = ""): string => typeof value === "string" ? value : fallback;
const esc = (value: unknown): string => String(value ?? "").replace(/[&<>"']/g, c => (({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"} as Record<string,string>)[c]!));
const pretty = (value: unknown): string => JSON.stringify(value, null, 2) ?? "null";
const methods = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];
const names: Record<string,string> = { Health:"Public service",Authentication:"Authentication & account",Dashboard:"Dashboard",Kegiatan:"Kegiatan",Aktivitas:"Aktivitas",Schedule:"Schedule & calendar",History:"Activity history",Reminders:"Reminders",Devices:"Devices",Notifications:"Notifications",NLP:"AI & conversation",Assistance:"Smart assistance" };
const order = Object.keys(names);
const moduleNotes: Record<string,string> = {
 Authentication:"OTP untuk verifikasi email dan recovery password. Login akun verified tidak membutuhkan OTP lagi. Access token sesi baru 15 menit; refresh token berotasi. Logout dan reset/change password mencabut sesi sesuai kontrak.",
 Dashboard:"Kirim IANA timeZone; counters mencakup seluruh agenda hari lokal, bukan hanya preview. DONE dan CANCELLED terminal; overdue adalah subset pending hari itu. Ambil profil melalui GET /api/auth/me.",
 Kegiatan:"Kegiatan adalah grouping opsional. Aktivitas dapat berdiri sendiri dengan idKegiatan null. Seluruh resource dibatasi owner.",
 Aktivitas:"Gunakan GET /api/aktivitas untuk search/filter/sort dan pagination.total. Timestamps berzona eksplisit. Status masih memiliki vocabulary terbuka; jangan asumsikan lifecycle transition enforcement. Konfirmasi penghapusan di UI.",
 Schedule:"Rentang kalender maksimum 90 hari, half-open [from,to). Conflict query menggunakan startAt/endAt dan optional excludeActivityId. Perubahan jadwal memakai endpoint Aktivitas.",
 History:"CREATED, UPDATED, DELETED dan attribution actor dapat dibaca; event lama dapat UNKNOWN. Tidak ada endpoint untuk mengedit audit history.",
 Reminders:"Trigger harus di masa depan; expiry setelah trigger. PENDING dapat diperbarui; PENDING atau DUE dapat dibatalkan. DUE bukan bukti push terkirim.",
 Devices:"FCM token terkait installation dan permission. Jangan log token. Gunakan registration/upsert dan update permission sesuai perangkat.",
 Notifications:"GET /api/notifications adalah riwayat pengiriman per perangkat, bukan inbox. GET /api/notifications/inbox menyediakan readAt dan unreadCount; mark-read memakai idInbox string, bukan notificationId FCM.",
 NLP:"Parse atau conversation message membuat preview, bukan aktivitas. Draft yang direvisi diganti dengan ID baru; draft superseded tidak dapat dikonfirmasi. Gunakan expectedInterpretationId untuk mencegah stale update, lalu konfirmasi eksplisit. V1 mendukung satu draft aktivitas, bukan chatbot bebas.",
 Assistance:"Buat saran slot, tinjau availableSlots, lalu confirm slotIndex. Preview bersifat advisory dan dapat kedaluwarsa; konflik diperiksa kembali saat konfirmasi. Priority ranking bersifat heuristic, bukan prediksi perilaku.",
};
export type DocsOperation = { method:string; path:string; tag:string; id:string; op:Dict; inherited:Dict };
export function collectOperations(input:unknown):DocsOperation[] {
  const doc=object(input), result:DocsOperation[]=[];
  if(doc.openapi!=="3.0.3") throw Error("Expected SARA OpenAPI 3.0.3");
  for(const [path,raw] of Object.entries(object(doc.paths))){
    if(path!=="/api"&&!path.startsWith("/api/")) throw Error("Unexpected API path");
    const inherited=object(raw);
    for(const method of methods){
      if(!Object.hasOwn(inherited,method))continue;
      const op=object(inherited[method]);
      const tag=string(arr(op.tags)[0],"Other");
      const id=`op-${method}-${path.replace(/^\//,"").replace(/[^a-zA-Z0-9]+/g,"-").replace(/-$/g,"")}`;
      if(!string(op.summary)||!Object.keys(object(op.responses)).length)throw Error(`Missing summary or responses for ${method} ${path}`);
      result.push({method:method.toUpperCase(),path,tag,id,op,inherited});
    }
  }
  if(!result.length||new Set(result.map(x=>x.id)).size!==result.length)throw Error("Empty or duplicate API inventory");
  return result.sort((a,b)=>(order.indexOf(a.tag)<0?999:order.indexOf(a.tag))-(order.indexOf(b.tag)<0?999:order.indexOf(b.tag)));
}
function deref(doc:Dict,input:unknown):Dict {
  let v=object(input); const seen=new Set<string>();
  while(typeof v.$ref==="string"){
    const ref=v.$ref;
    if(!ref.startsWith("#/components/")||seen.has(ref))throw Error("Unsupported/cyclic documentation reference: "+ref);
    seen.add(ref);
    let target:unknown=doc;
    for(const segment of ref.slice(2).split("/"))target=object(target)[segment.replace(/~1/g,"/").replace(/~0/g,"~")];
    if(!target||typeof target!=="object")throw Error("Missing documentation reference: "+ref);
    v=object(target);
  }
  return v;
}
function expand(doc:Dict,value:unknown,depth=0):unknown {
  if(depth>16)return {description:"Nested schema; see OpenAPI."};
  if(Array.isArray(value))return value.map(x=>expand(doc,x,depth+1));
  if(value===null||typeof value!=="object")return value;
  return Object.fromEntries(Object.entries(deref(doc,value)).map(([k,v])=>[k,expand(doc,v,depth+1)]));
}
function example(doc:Dict,raw:unknown,field="",depth=0):unknown {
  if(depth>10)return null;
  const s=deref(doc,raw);
  if(Object.hasOwn(s,"example"))return s.example;
  if(Object.hasOwn(s,"default"))return s.default;
  if(Array.isArray(s.enum)&&s.enum.length)return s.enum[0];
  if(Array.isArray(s.oneOf)&&s.oneOf.length)return example(doc,s.oneOf[0],field,depth+1);
  if(Array.isArray(s.anyOf)&&s.anyOf.length)return example(doc,s.anyOf[0],field,depth+1);
  if(s.type==="object"||s.properties){
    const required=new Set(arr(s.required));
    const fields=Object.entries(object(s.properties));
    const chosen=fields.filter(([k])=>required.has(k));
    const minimum=typeof s.minProperties==="number"?s.minProperties:0;
    for(const pair of fields){if(chosen.length>=minimum)break;if(!required.has(pair[0]))chosen.push(pair);}
    return Object.fromEntries(chosen.map(([k,v])=>[k,example(doc,v,k,depth+1)]));
  }
  if(s.type==="array")return [example(doc,s.items,field,depth+1)];
  if(s.type==="integer"||s.type==="number")return typeof s.minimum==="number"?s.minimum:1;
  if(s.type==="boolean")return true;
  if(field==="timeZone")return "Asia/Makassar";
  if(field==="locale")return "id-ID";
  if(field==="status")return "TO DO";
  if(field==="text")return "Ingatkan saya meeting besok jam 8 malam";
  if(field==="namaAktivitas")return "Review tugas SARA";
  if(field==="namaKegiatan")return "Proyek SARA";
  if(field==="fullName"||field==="name")return "Demo User";
  if(field==="code")return "<6-digit-otp>";
  if(s.format==="email")return "user@example.test";
  if(s.format==="password")return "<password>";
  if(s.format==="date-time")return "<ISO-8601-with-timezone>";
  if(s.format==="date")return "<YYYY-MM-DD>";
  if(s.format==="uuid")return "<owned-uuid>";
  if(s.format==="binary")return "<binary-file>";
  if(s.nullable===true)return null;
  return `<${field||"value"}>`;
}
function schemaType(raw:unknown):string {
  const s=object(raw);
  return [string(s.type,s.properties?"object":"unspecified"),s.format?`(${s.format})`:"",s.nullable===true?"· nullable":""].filter(Boolean).join(" ");
}
function constraints(raw:unknown):string {
  const s=object(raw), fields=["minimum","maximum","minLength","maxLength","minItems","maxItems","minProperties","maxProperties","default","pattern","enum"];
  return fields.filter(k=>Object.hasOwn(s,k)).map(k=>`${k}: ${Array.isArray(s[k])?arr(s[k]).map(x=>String(x)).join(" | "):String(s[k])}`).join("; ");
}
function codeBlock(text:string,label:string):string {
  return `<div class="code-box"><div class="code-head"><span>${esc(label)}</span><button type="button" data-copy>Copy</button></div><pre tabindex="0"><code>${esc(text)}</code></pre></div>`;
}
function schemaView(doc:Dict,raw:unknown,kind:"request"|"response"):string {
  const s=deref(doc,raw), props=object(s.properties), req=new Set(arr(s.required));
  const rows=Object.entries(props).map(([k,v])=>{const child=deref(doc,v);return `<tr><td><code>${esc(k)}</code></td><td>${esc(schemaType(child))}</td><td>${req.has(k)?"Required":"Optional"}</td><td>${esc([string(child.description),constraints(child)].filter(Boolean).join(" · ")||"—")}</td></tr>`;}).join("");
  const generic=(!Object.keys(props).length&&s.type==="object")||string(object(raw).$ref).endsWith("/ApiEnvelope")||string(object(raw).$ref).endsWith("/FlexibleObject");
  const table=rows?`<div class="table-wrap"><table><thead><tr><th>Field</th><th>Type</th><th>Presence</th><th>Rules / description</th></tr></thead><tbody>${rows}</tbody></table></div>`:"";
  return (generic?`<p class="notice">Schema ini masih generik; jangan menganggap payload lengkap telah dispesifikasikan.</p>`:"")+table+`<details class="nested"><summary>Full ${kind} schema (JSON Schema / OpenAPI)</summary>${codeBlock(pretty(expand(doc,raw)),"Schema")}</details>`;
}
function paramsFor(doc:Dict,item:DocsOperation):Dict[]{
  const map=new Map<string,Dict>();
  for(const raw of [...arr(item.inherited.parameters),...arr(item.op.parameters)]){const p=deref(doc,raw);map.set(`${p.in}:${p.name}`,p);}
  return [...map.values()];
}
function paramTable(doc:Dict,params:Dict[]):string {
  if(!params.length)return `<p class="muted">Tidak ada path/query parameter yang tercantum.</p>`;
  return `<div class="table-wrap"><table><thead><tr><th>Parameter</th><th>Location</th><th>Type</th><th>Required</th><th>Rules / description</th></tr></thead><tbody>${params.map(p=>{const s=deref(doc,p.schema);return `<tr><td><code>${esc(p.name)}</code></td><td>${esc(p.in)}</td><td>${esc(schemaType(s))}</td><td>${p.required===true?"Yes":"No"}</td><td>${esc([string(p.description),constraints(s)].filter(Boolean).join(" · ")||"—")}</td></tr>`;}).join("")}</tbody></table></div>`;
}
function authFor(doc:Dict,item:DocsOperation):string {
  const sec=Object.hasOwn(item.op,"security")?arr(item.op.security):arr(doc.security);
  return item.path==="/api/auth/refresh"?"Refresh token":sec.length===0||sec.some(s=>!Object.keys(object(s)).length)?"Public":"Bearer JWT";
}
function shellQuote(s:string):string{return "'"+s.replace(/'/g,"'\\''")+"'";}
function operationHtml(doc:Dict,item:DocsOperation):string {
  const {method,path,tag,id,op}=item,params=paramsFor(doc,item),auth=authFor(doc,item);
  const request=deref(doc,op.requestBody), content=object(request.content), requestMedia=Object.entries(content);
  const responseEntries=Object.entries(object(op.responses)).sort(([a],[b])=>a.localeCompare(b));
  const bodyDocs=requestMedia.map(([mime,raw])=>{const media=object(raw),schema=media.schema;return `<h4>${esc(mime)} · ${request.required===true?"Required body":"Optional body"}</h4>${schema?schemaView(doc,schema,"request"):"<p class=muted>No body schema in contract.</p>"}${mime==="application/json"&&schema?codeBlock(pretty(Object.hasOwn(media,"example")?media.example:example(doc,schema)),"JSON request template · replace placeholders"):""}`;}).join("");
  const requiredQuery=params.filter(p=>p.in==="query"&&p.required===true).map(p=>`${encodeURIComponent(string(p.name))}=${encodeURIComponent(string(example(doc,p.schema,string(p.name)),"<value>"))}`).join("&");
  const curlPath=path+(requiredQuery?"?"+requiredQuery:"");
  const url=`"$BASE_URL${curlPath}"`;
  const curl=[`curl --globoff -i -X ${method} ${url}`,`  -H 'Accept: ${path==="/api/auth/me/photo"&&method==="GET"?"image/*":"application/json"}'`];
  if(auth==="Bearer JWT")curl.push('  -H "Authorization: Bearer $ACCESS_TOKEN"');
  if(content["application/json"]){const media=object(content["application/json"]);curl.push("  -H 'Content-Type: application/json'",`  --data ${shellQuote(pretty(Object.hasOwn(media,"example")?media.example:example(doc,media.schema)))}`);}
  else if(requestMedia.length){const mime=requestMedia[0][0];curl.push(`  -H 'Content-Type: ${mime}'`,"  --data-binary @path/to/file");}
  const responses=responseEntries.map(([status,raw])=>{
    const r=deref(doc,raw), media=Object.entries(object(r.content));
    return `<details class="response"><summary><span class="status ${status.startsWith("2")?"ok":""}">${esc(status)}</span><span>${esc(string(r.description,"Response"))}</span></summary><div class="response-inner">${media.length?media.map(([mime,m])=>{const v=object(m),schema=v.schema;return `<h4>${esc(mime)}</h4>${schema?schemaView(doc,schema,"response"):"<p class=muted>No response schema in contract.</p>"}${Object.hasOwn(v,"example")?codeBlock(pretty(v.example),"Documented example"):mime==="application/json"&&schema&&status.startsWith("2")&&!string(object(schema).$ref).endsWith("/ApiEnvelope")?codeBlock(pretty(example(doc,schema)),"Illustrative response template · not a live result"):""}`;}).join(""):status==="204"?"<p>No response body. Jangan memanggil response.json().</p>":"<p class=muted>Detail payload belum tersedia dalam OpenAPI; status dan deskripsi di atas adalah referensi yang tercatat.</p>"}${Object.keys(object(r.headers)).length?`<h4>Response headers</h4>${codeBlock(pretty(expand(doc,r.headers)),"Headers")}`:""}</div></details>`;
  }).join("");
  return `<details class="operation" id="${esc(id)}" data-operation data-key="${esc(method+" "+path)}" data-search="${esc([method,path,tag,op.summary,op.description,...params.map(p=>p.name),...Object.keys(object(deref(doc,object(content["application/json"]).schema).properties))].join(" ").toLowerCase())}"><summary class="op-summary"><span class="method ${method.toLowerCase()}">${method}</span><span class="op-main"><code>${esc(path)}</code><span>${esc(op.summary)}</span></span><span class="auth">${esc(auth)}</span><span class="chevron" aria-hidden="true">›</span></summary><div class="op-body"><div class="op-meta"><span>${esc(tag)}</span><a href="#${esc(id)}" data-deep-link>Permalink</a></div>${op.description?`<p>${esc(op.description)}</p>`:""}<h3>Authentication</h3><p>${auth==="Bearer JWT"?"Kirim Authorization: Bearer &lt;access_token&gt;. Ownership selalu berasal dari sesi terautentikasi.":auth==="Refresh token"?"Kirim refreshToken pada JSON body; tidak memerlukan access token.":"Tidak membutuhkan access token. Validasi dan rate limit tetap berlaku."}</p><h3>Parameters</h3>${paramTable(doc,params)}<h3>Request body</h3>${bodyDocs||'<p class="muted">Tidak ada request body yang didefinisikan.</p>'}<h3>Request example</h3><p class="muted">Template Git Bash; ganti placeholder path, token dan waktu. Tidak dieksekusi oleh portal.</p>${codeBlock(curl.join(" \\\n"),"cURL") }<h3>Responses</h3>${responses}</div></details>`;
}
// Fixed script: no API requests, no evaluation of contract content, no token input/storage.
const clientScript = `(()=>{const q=document.getElementById('search'),count=document.getElementById('result-count'),method=document.getElementById('method-filter'),auth=document.getElementById('auth-filter'),ops=[...document.querySelectorAll('[data-operation]')],groups=[...document.querySelectorAll('[data-group]')];function filter(){const words=q.value.trim().toLowerCase().split(/\\s+/).filter(Boolean);let n=0;for(const el of ops){const match=words.every(w=>el.dataset.search.includes(w))&&(!method.value||el.dataset.key.startsWith(method.value+' '))&&(!auth.value||el.querySelector('.auth').textContent===auth.value);el.hidden=!match;if(match)n++;}for(const g of groups)g.hidden=![...g.querySelectorAll('[data-operation]')].some(x=>!x.hidden);count.textContent=n+' of '+ops.length+' operations';document.getElementById('empty').hidden=n!==0;}q.addEventListener('input',filter);method.addEventListener('change',filter);auth.addEventListener('change',filter);document.getElementById('clear').addEventListener('click',()=>{q.value='';method.value='';auth.value='';filter();q.focus();});document.addEventListener('click',async e=>{const b=e.target.closest('[data-copy]');if(!b)return;const text=b.closest('.code-box').querySelector('pre').textContent;try{await navigator.clipboard.writeText(text);b.textContent='Copied';}catch{const selection=getSelection(),range=document.createRange();range.selectNodeContents(b.closest('.code-box').querySelector('pre'));selection.removeAllRanges();selection.addRange(range);b.textContent='Select & copy';}});function reveal(){const id=location.hash.slice(1),el=document.getElementById(id);if(el&&el.matches('[data-operation]')){el.open=true;if(el.hidden){q.value='';method.value='';auth.value='';filter();}el.scrollIntoView({block:'start'});}}addEventListener('hashchange',reveal);reveal();filter();})();`;
export const docsCsp = `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'sha256-${createHash("sha256").update(clientScript).digest("base64")}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
const css = `
:root{--brand:#0f6a58;--soft:#e6f0e8;--paper:#f8faf7;--ink:#173c32;--text:#293d35;--muted:#65756d;--line:#dce6de;--code:#142c25;color-scheme:light}*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:92px}body{margin:0;background:var(--paper);color:var(--text);font:14px/1.65 "Saira","Segoe UI",Arial,sans-serif;font-weight:400}a{color:var(--brand);text-decoration:none}a:hover{text-decoration:underline}button,input,select{font:inherit}button,summary{cursor:pointer}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:2px solid var(--brand);outline-offset:3px}[hidden]{display:none!important}.top{height:72px;position:sticky;top:0;z-index:5;background:rgba(248,250,247,.98);border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;padding:0 max(24px,calc((100vw - 1540px)/2));gap:22px}.identity{display:flex;align-items:center;gap:16px;color:var(--ink);font-weight:600}.brand-logo{display:block;width:114px;height:auto}.identity span{padding-left:16px;border-left:1px solid var(--line)}.top-links{display:flex;gap:20px;align-items:center;font-size:13px}.layout{max-width:1540px;margin:auto;display:grid;grid-template-columns:238px minmax(0,1fr);gap:0}.sidebar{position:sticky;top:72px;height:calc(100vh - 72px);overflow:auto;border-right:1px solid var(--line);padding:25px 16px 36px 22px}.side-label{font-size:10px;letter-spacing:1.6px;text-transform:uppercase;color:var(--muted);font-weight:700;margin:16px 0 8px}.sidebar a{display:flex;align-items:center;justify-content:space-between;gap:9px;padding:7px 10px;color:var(--text);border-radius:6px;font-size:13px}.sidebar a:hover{background:var(--soft);color:var(--brand);text-decoration:none}.sidebar a small{color:var(--muted);font:11px ui-monospace,monospace}.main{min-width:0;padding:42px clamp(18px,4vw,58px) 80px;max-width:1230px}.breadcrumb{font-size:12px;color:var(--muted)}.hero{padding:24px 0 30px;border-bottom:1px solid var(--line)}.kicker{font-size:11px;letter-spacing:1.8px;color:var(--brand);font-weight:700;text-transform:uppercase}h1{margin:8px 0 8px;font-size:clamp(30px,3.1vw,45px);line-height:1.2;letter-spacing:-1.6px;color:var(--ink);font-weight:600}h2{font-size:24px;font-weight:600;letter-spacing:-.5px;color:var(--ink);margin:0 0 12px}h3{margin:24px 0 8px;font-size:16px;color:var(--ink);font-weight:600}h4{font-size:13px;margin:12px 0;color:var(--ink)}p{margin:8px 0}.lead{max-width:700px;font-size:15px;color:var(--muted)}.meta{display:flex;flex-wrap:wrap;gap:10px;margin-top:19px}.meta span{border:1px solid var(--line);border-radius:6px;background:white;padding:7px 12px;font-size:12px}.meta .responding{background:var(--soft);color:var(--brand);border-color:transparent}.section{padding-top:30px;scroll-margin-top:92px}.overview-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}.intro-card{background:white;padding:18px;border:1px solid var(--line);border-radius:9px}.intro-card strong{color:var(--ink);font-size:14px}.intro-card p{color:var(--muted);font-size:13px}.notice{background:var(--soft);border-left:3px solid var(--brand);padding:11px 14px;font-size:13px;margin:12px 0;color:var(--ink)}.muted{color:var(--muted);font-size:13px}.toolbar{display:grid;grid-template-columns:minmax(160px,1fr) 135px 155px auto;gap:8px;margin:12px 0 5px}input,select,button{border:1px solid #cbdad0;border-radius:6px;background:white;color:var(--text);padding:9px 11px;min-width:0}button{color:var(--brand);font-weight:600;font-size:12px}button:hover{background:var(--soft)}.result{font-size:12px;color:var(--muted);margin:5px 0 20px}.group{margin:30px 0 34px}.group-header{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin-bottom:12px}.group-header h2{margin:0}.group-header span{font-size:12px;color:var(--muted)}.operation{border:1px solid var(--line);border-radius:8px;background:white;margin-bottom:8px;scroll-margin-top:92px;overflow:hidden}.operation[open]{border-color:#b2cdbd}.op-summary{list-style:none;display:grid;grid-template-columns:67px minmax(0,1fr) 100px 15px;gap:13px;align-items:center;padding:13px 14px}.op-summary::-webkit-details-marker{display:none}.op-summary:hover{background:#f1f6f2}.op-main{min-width:0;display:flex;flex-direction:column;gap:2px}.op-main code{font-size:13px;overflow-wrap:anywhere;color:var(--ink);font-weight:600}.op-main>span{font-size:12px;color:var(--muted)}.method{font:700 11px ui-monospace,Consolas,monospace;text-align:center;background:#e2efe7;color:#175f45;padding:7px 4px;border-radius:5px}.method.post{background:#e5edf6;color:#315e8b}.method.patch,.method.put{background:#f5ead6;color:#7b521c}.method.delete{background:#f7e5e4;color:#9b3830}.auth{font-size:11px;color:var(--muted);text-align:right}.chevron{font-size:21px;line-height:1;color:var(--muted)}.operation[open]>.op-summary .chevron{transform:rotate(90deg)}.op-body{border-top:1px solid var(--line);padding:20px 22px 25px}.op-meta{display:flex;align-items:center;justify-content:space-between;color:var(--muted);font-size:12px}.code-box{background:var(--code);border-radius:8px;overflow:hidden;margin:12px 0;color:#e8f3eb}.code-head{display:flex;align-items:center;justify-content:space-between;padding:8px 13px;border-bottom:1px solid #314941;font-size:11px;color:#b6d3c2;gap:12px}.code-head button{background:transparent;color:#d1eadb;border:1px solid #4c675a;padding:4px 9px}.code-head button:hover{background:#314941}pre{margin:0;padding:15px;overflow:auto;font:12px/1.65 ui-monospace,Consolas,"Liberation Mono",monospace;tab-size:2}code{font-family:ui-monospace,Consolas,"Liberation Mono",monospace}.table-wrap{overflow:auto;margin:10px 0}table{border-collapse:collapse;width:100%;font-size:12px}td,th{text-align:left;vertical-align:top;padding:9px 10px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}th{background:#f0f5f1;color:var(--ink);font-size:11px;white-space:nowrap}td code{font-weight:600}.nested{margin:12px 0;font-size:13px}.nested>summary{color:var(--brand);font-weight:600}.response{border:1px solid var(--line);border-radius:6px;margin:6px 0}.response>summary{display:flex;align-items:center;gap:10px;padding:10px;font-size:13px}.status{font:600 12px ui-monospace,monospace;background:#f0f1ef;color:#52635b;padding:4px 8px;border-radius:4px}.status.ok{background:var(--soft);color:var(--brand)}.response-inner{padding:8px 14px 15px;border-top:1px solid var(--line)}.health-links{display:flex;flex-wrap:wrap;gap:10px;margin-top:10px}.health-links a{padding:7px 12px;border:1px solid var(--line);background:white;border-radius:6px}.footer{border-top:1px solid var(--line);padding-top:22px;margin-top:34px;color:var(--muted);font-size:12px}@media(max-width:920px){.layout{grid-template-columns:190px minmax(0,1fr)}.sidebar{padding:16px 10px}.main{padding:26px 20px}.toolbar{grid-template-columns:1fr 1fr}.op-summary{grid-template-columns:56px minmax(0,1fr) 75px 11px;gap:7px;padding:11px 9px}.top{padding:0 18px}.identity span{display:none}}@media(max-width:640px){.top{height:58px}.brand-logo{width:90px}.top-links{gap:13px;font-size:11px}.layout{display:block}.sidebar{position:static;height:auto;max-height:200px;border-right:0;border-bottom:1px solid var(--line);padding:10px 16px;display:grid;grid-template-columns:1fr 1fr;gap:2px}.side-label{grid-column:1/-1;margin:5px 0}.sidebar a{font-size:11px;padding:4px 6px}.main{padding:22px 15px 40px}.overview-grid{grid-template-columns:1fr}.op-summary{grid-template-columns:50px minmax(0,1fr) 12px;gap:9px}.auth{grid-column:2;grid-row:2;text-align:left}.chevron{grid-column:3;grid-row:1}.op-body{padding:12px}.toolbar{grid-template-columns:1fr 1fr}.toolbar input{grid-column:1/-1}.toolbar button{grid-column:1/-1}.hero{padding-top:14px}html{scroll-padding-top:68px}}@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
`;
export function renderApiDocs(input:unknown,brand:{logo:string;favicon:string},environment:string):string {
  const doc=object(input),ops=collectOperations(doc), groups=new Map<string,DocsOperation[]>();
  for(const o of ops){const g=groups.get(o.tag)??[];g.push(o);groups.set(o.tag,g);}
  const groupId=(tag:string)=>`group-${tag.toLowerCase().replace(/[^a-z0-9]+/g,"-")}`;
  const nav=[...groups.entries()].map(([tag,items])=>`<a href="#${esc(groupId(tag))}">${esc(names[tag]??tag)}<small>${items.length}</small></a>`).join("");
  const sections=[...groups.entries()].map(([tag,items])=>`<section class="group" id="${esc(groupId(tag))}" data-group><div class="group-header"><h2>${esc(names[tag]??tag)}</h2><span>${items.length} operations</span></div>${moduleNotes[tag]?`<p class="muted">${esc(moduleNotes[tag])}</p>`:""}${items.map(item=>operationHtml(doc,item)).join("")}</section>`).join("");
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#f8faf7"><title>SARA | API Reference</title><link rel="icon" type="image/webp" href="${esc(brand.favicon)}"><style>${css}</style></head><body><header class="top"><a class="identity" href="#overview"><img class="brand-logo" src="${esc(brand.logo)}" alt="SARA"><span>Developer documentation</span></a><nav class="top-links" aria-label="Top navigation"><a href="#endpoints">Reference</a><a href="https://github.com/ryanazryan/sara-backend/blob/main/docs/api/SARA_OpenAPI_v1.yaml" target="_blank" rel="noopener noreferrer">OpenAPI</a><a href="https://github.com/ryanazryan/sara-backend/blob/main/postman/SARA_Backend.postman_collection.json" target="_blank" rel="noopener noreferrer">Postman</a></nav></header><div class="layout"><nav class="sidebar" aria-label="Documentation navigation"><div class="side-label">Getting started</div><a href="#overview">Overview</a><a href="#integration">Integration guide</a><a href="#endpoints">All endpoints <small>${ops.length}</small></a><div class="side-label">API Reference</div>${nav}</nav><main class="main"><div class="breadcrumb">Documentation / API Reference</div><section class="hero" id="overview"><div class="kicker">Smart Assistant for Responsive Automation</div><h1>SARA Backend API</h1><p class="lead">Referensi integrasi mobile dalam satu halaman: endpoint, authentication, parameter, request body, contoh cURL dan response schema dari kontrak OpenAPI yang dibundel dengan backend.</p><div class="meta"><span class="responding" title="API merespons; kesehatan database dan provider diperiksa terpisah">Operational (API)</span><span>${ops.length} HTTP methods</span><span>${groups.size} modules</span><span>API v1</span><span>Environment: ${esc(environment)}</span></div><div class="health-links"><a href="/api/health">Health check</a><a href="/api/ready">Readiness check</a></div></section><section class="section" id="integration"><h2>Getting started</h2><div class="overview-grid"><div class="intro-card"><strong>01 · Base URL</strong><p>Gunakan host deployment yang sedang dipakai + <code>/api</code>. Contoh cURL menggunakan BASE_URL tanpa suffix /api untuk mencegah prefix ganda.</p>${codeBlock('BASE_URL="http://localhost:3000"\n# VPS: ganti dengan https://sara-api.duckdns.org',"Git Bash")}</div><div class="intro-card"><strong>02 · Authentication</strong><p>Register → verify email → login. HTTP 202 untuk akun 2FA: kirim challengeToken dan faktor ke /api/auth/2fa/verify sebelum menyimpan token. Access token sesi baru berlaku 15 menit. Rotasi refresh token secara single-flight, simpan pasangan token baru secara atomik, dan hapus sesi lokal ketika refresh tidak valid. Gunakan secure storage perangkat.</p>${codeBlock('Authorization: Bearer <access_token>',"HTTP header")}</div><div class="intro-card"><strong>03 · Data conventions</strong><p>Gunakan JSON kecuali foto profil, voice input, gambar dan PDF raw binary. Timestamps menggunakan ISO 8601 dengan timezone eksplisit; data jadwal disimpan UTC. ID conversation/session/interpretation/suggestion berupa UUID; ID inbox berupa string desimal.</p></div><div class="intro-card"><strong>04 · Handling responses</strong><p>Periksa HTTP status dan success; tampilkan message/code yang relevan. HTTP 204 tidak memiliki body. 401 sesi tidak valid, 422 input ditolak, 409 konflik state. Pagination total hanya pada endpoint yang mendefinisikannya.</p></div></div><div class="notice">Portal ini menampilkan seluruh operasi yang tercatat pada OpenAPI. Contoh otomatis adalah template, bukan hasil live. Beberapa schema lama bersifat generik; batasan itu ditandai. Tidak ada form token atau tombol eksekusi request mutasi.</div></section><section class="section" id="endpoints"><h2>Endpoint reference</h2><div class="toolbar"><input id="search" type="search" placeholder="Search endpoint, feature or parameter…" aria-label="Search endpoints"><select id="method-filter" aria-label="HTTP method"><option value="">All methods</option>${[...new Set(ops.map(o=>o.method))].map(m=>`<option>${esc(m)}</option>`).join("")}</select><select id="auth-filter" aria-label="Authentication"><option value="">All access types</option><option>Bearer JWT</option><option>Public</option><option>Refresh token</option></select><button id="clear" type="button">Clear</button></div><div class="result" id="result-count" aria-live="polite">${ops.length} of ${ops.length} operations</div><p id="empty" hidden>No matching endpoints.</p>${sections}</section><footer class="footer">SARA · Backend API documentation · OpenAPI ${esc(doc.openapi)} / ${esc(object(doc.info).version)}. Metadata and available schemas reflect the bundled contract, not an assertion that dependencies are healthy.</footer></main></div><script>${clientScript}</script></body></html>`;
}
