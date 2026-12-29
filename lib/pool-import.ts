import {parse} from "csv-parse/sync";
import {createHash} from "node:crypto";
import {prismadb} from "@/lib/prisma";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {plain} from "@/lib/brand-boundary";
import {canonicalEmail} from "@/lib/session-policy";
import {projectId} from "@/lib/project-boundary";
import {boundedBytes} from "@/lib/public-intake-boundary";
import {findPool,poolAccess,poolTouch,poolAudit,stores} from "@/lib/pool-store";
import type {MailboxActor} from "@/lib/mailbox-sync";
import type {UocPoolImport} from "@prisma/client";

const maxRows=50, maxBytes=128*1024;
const fields={companyName:"Company",domain:"Domain",industry:"Industry",description:"Company description",fullName:"Contact name",firstName:"First name",lastName:"Last name",title:"Title",email:"Contact email",phone:"Contact phone"} as const;
type Field=keyof typeof fields;
const aliases:Record<Field,string[]>={companyName:["company","companyname","account","accountname","organization","business"],domain:["domain"],industry:["industry"],description:["description","companydescription"],fullName:["name","fullname","contactname"],firstName:["firstname"],lastName:["lastname"],title:["title","jobtitle","position"],email:["email","contactemail"],phone:["phone","contactphone","mobilephone"]};
const fieldNames=Object.keys(fields) as Field[];
const group=(f:Field)=>["companyName","domain","industry","description"].includes(f)?"account":"contact";
const crmFields={account:fieldNames.filter(f=>group(f)==="account").map(key=>({key,label:fields[key]})),contact:fieldNames.filter(f=>group(f)==="contact").map(key=>({key,label:fields[key]}))};
const safe=(v:unknown,n:number,required=false)=>typeof v==="string"&&plain(v,n)===v&&(!required||v.trim())?v.trim():problem(400,"Invalid import text");
const known=(s:string):s is Field=>Object.hasOwn(fields,s);
const cleanHeader=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]/g,"");
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const stable=(...v:string[])=>digest(v).slice(0,24);
async function upload(req:Request,allowed:string[]){
 const ct=req.headers.get("content-type")||"";if(!ct.startsWith("multipart/form-data;")||ct.length>256)return problem(400,"Expected CSV multipart form");
 const bytes=await boundedBytes(req,maxBytes+4096);
 let form:FormData;try{form=await new Response(new Uint8Array(bytes),{headers:{"content-type":ct}}).formData();}catch{return problem(400,"Invalid upload");}
 const inputs:Record<string,FormDataEntryValue>=Object.create(null);
 for(const [k,v] of Array.from(form.entries())){if(!allowed.includes(k)||Object.hasOwn(inputs,k))return problem(400,"Unexpected or duplicate form field");inputs[k]=v;}
 const file=inputs.file;if(!file||typeof file==="string"||!file.name.toLowerCase().endsWith(".csv")||file.size>maxBytes)return problem(400,"Upload a CSV of up to 128 KiB and 50 rows");
 let matrix:string[][];try{matrix=parse(new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer()),{bom:true,skip_empty_lines:true,max_record_size:8192}) as string[][];}catch{return problem(400,"Invalid CSV");}
 const headers=matrix.shift()?.map(h=>h.trim())??[];
 if(!headers.length||headers.length>24||!matrix.length||matrix.length>maxRows||new Set(headers.map(h=>h.toLowerCase())).size!==headers.length||headers.some(h=>!h||plain(h,100)!==h||["__proto__","constructor","prototype"].includes(h.toLowerCase())))return problem(400,"Invalid columns or row limit exceeded");
 if(matrix.some(row=>row.length!==headers.length||row.some(v=>plain(v,2000)!==v)))return problem(400,"Invalid CSV cell");
 const rows=matrix.map(row=>Object.fromEntries(headers.map((h,i)=>[h,row[i]])));
 return {inputs,headers,rows};
}
export async function scanPool(a:MailboxActor,req:Request){
 const {headers,rows}=await upload(req,["file"]);const used=new Set<Field>();
 const mappings=headers.map(csvHeader=>{const proposed=fieldNames.find(f=>aliases[f].includes(cleanHeader(csvHeader))&&!used.has(f))||null;if(proposed)used.add(proposed);
 return {csvHeader,crmField:proposed,crmFieldLabel:proposed?fields[proposed]:null,fieldGroup:proposed?group(proposed):null,confidence:proposed?100:0,sampleValues:rows.slice(0,3).map(r=>r[csvHeader])};});
 await confirmActor(prismadb,a);return {headers,mappings,sampleRows:rows.slice(0,5),totalRows:rows.length,crmFields};
}
type Row={companyName:string;domain:string;industry:string;description:string;fullName:string;title:string;email:string|null;phone:string};
function normalize(x:Record<string,unknown>):Row{
 const companyName=safe(x.companyName??"",255),fullName=safe(x.fullName??"",255);
 if(!companyName&&!fullName)return problem(400,"Each row requires a company or contact name");
 const email=x.email?canonicalEmail(x.email):null;if(x.email&&!email)return problem(400,"Invalid contact email");
 const domain=safe(x.domain??"",255).toLowerCase();if(domain&&!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain))return problem(400,"Invalid domain");
 return {companyName:companyName||fullName,domain,industry:safe(x.industry??"",128),description:safe(x.description??"",2000),fullName:fullName||companyName,title:safe(x.title??"",128),email,phone:safe(x.phone??"",40)};
}
function checkRows(x:unknown){if(!Array.isArray(x)||!x.length||x.length>maxRows)return problem(400,"Invalid review rows");
 const out=x.map(raw=>{if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).some(k=>!["companyName","domain","industry","description","fullName","title","email","phone"].includes(k)))return problem(400,"Invalid row fields");return normalize(raw);});
 if(new Set(out.map(r=>r.companyName.toLowerCase())).size!==out.length||new Set(out.filter(r=>r.email).map(r=>r.email)).size!==out.filter(r=>r.email).length||new Set(out.filter(r=>r.domain).map(r=>r.domain)).size!==out.filter(r=>r.domain).length)return problem(400,"Duplicate rows require review");
 return out;
}
export async function previewPool(a:MailboxActor,req:Request){
 const {inputs,headers,rows}=await upload(req,["file","columnMap","poolId","newPoolName","newPoolDescription"]);
 let mapping:Record<string,unknown>;try{mapping=JSON.parse(typeof inputs.columnMap==="string"?inputs.columnMap:"{}");}catch{return problem(400,"Invalid mapping");}
 if(!mapping||typeof mapping!=="object"||Array.isArray(mapping)||!Object.keys(mapping).length||Object.keys(mapping).length>24||Object.entries(mapping).some(([k,v])=>!headers.includes(k)||typeof v!=="string"||!known(v))||new Set(Object.values(mapping)).size!==Object.keys(mapping).length)return problem(400,"Choose one supported field per column");
 const reviewed=checkRows(rows.map(row=>{const x:Record<string,string>=Object.create(null);for(const [k,v] of Object.entries(mapping))x[v as string]=row[k];x.fullName=x.fullName||[x.firstName,x.lastName].filter(Boolean).join(" ");delete x.firstName;delete x.lastName;return x;}));
 const selected=inputs.poolId?await findPool(a,inputs.poolId,true):null;
 if(selected&&(inputs.newPoolName||inputs.newPoolDescription))return problem(400,"Choose one destination");
 const name=selected?null:safe(inputs.newPoolName,255,true),description=selected?null:safe(inputs.newPoolDescription??"",2000);
 const store=selected?.store??stores()[0],now=new Date(),expiresAt=new Date(now.getTime()+15*60*1000);
 const receipt=await store.db.$transaction(async(db:DB)=>{
  await confirmActor(store.name==="primary"?db:prismadb,a);
  const p=selected?await poolAccess(db,a,selected.pool.id,true):null;
  if(p&&(!p.updatedAt||!selected!.pool.updatedAt||p.updatedAt.getTime()!==selected!.pool.updatedAt.getTime()))return problem(409,"Pool changed; review again");
  await db.uocPoolImport.deleteMany({where:{team_id:a.teamId,actor:a.userId,expiresAt:{lte:now}}});
  if(await db.uocPoolImport.count({where:{team_id:a.teamId,actor:a.userId,expiresAt:{gt:now}}})>=20)return problem(429,"Review limit; wait for older previews to expire");
  return db.uocPoolImport.create({data:{team_id:a.teamId,actor:a.userId,actorVersion:a.version,actorAdmin:a.isAdmin,pool:p?.id??null,poolVersion:p?.updatedAt??null,poolName:name,description,digest:digest(reviewed),rowCount:reviewed.length,expiresAt,committedAt:null,resultPool:null}});
 });
 const combined=reviewed.map(r=>({account:{companyName:r.companyName,domain:r.domain,industry:r.industry,description:r.description},contacts:[{fullName:r.fullName,title:r.title,email:r.email,phone:r.phone}]}));
 return {reviewId:receipt.id,reviewRows:reviewed,expiresAt,poolId:selected?.pool.id??null,poolName:name,poolMode:selected?"existing":"new",mapping:{usedColumns:Object.keys(mapping),unmappedColumns:headers.filter(h=>!Object.hasOwn(mapping,h))},stats:{totalRows:rows.length,validCandidates:reviewed.length,validContacts:reviewed.length,corruptRows:0,duplicates:{candidate:0,contact:0},creates:{candidate:reviewed.length,contact:reviewed.length},updates:{candidate:0,contact:0}},creates:{candidates:combined.map(r=>r.account),contacts:combined.map(r=>r.contacts[0])},updates:{candidates:[],contacts:[]},corruptRows:[],preview:combined};
}
export async function commitPool(a:MailboxActor,x:Record<string,unknown>){
 if(Object.keys(x).some(k=>!["reviewId","reviewRows"].includes(k)))return problem(400,"Commit only the reviewed rows");
 const id=projectId(x.reviewId),rows=checkRows(x.reviewRows),hash=digest(rows),now=new Date();
 const matches=[];for(const store of stores()){const r=await store.db.uocPoolImport.findFirst({where:{id,team_id:a.teamId,actor:a.userId}});if(r)matches.push({store,r});}
 if(matches.length!==1)return problem(404,"Review unavailable");
 const {store,r}=matches[0];
 const check=(v:UocPoolImport|null)=>{if(!v||v.expiresAt<=now||v.actorVersion!==a.version||v.actorAdmin!==a.isAdmin||v.rowCount!==rows.length||v.digest!==hash)return problem(409,"Review expired or changed; preview again");return v;};
 check(r);
 if(r.pool){const found=await findPool(a,r.pool,true);if(found.store.name!==store.name)return problem(409,"Pool store changed");}
 if(r.resultPool){const found=await findPool(a,r.resultPool,true);if(found.store.name!==store.name)return problem(409,"Pool store changed");}
 return store.db.$transaction(async(db:DB)=>{
  await confirmActor(store.name==="primary"?db:prismadb,a);
  const v=check(await db.uocPoolImport.findFirst({where:{id,team_id:a.teamId,actor:a.userId}}));
  const result=(pid:string)=>({poolId:pid,created:{candidates:v.rowCount,contacts:v.rowCount},updated:{candidates:0,contacts:0},reviewOnly:true});
  if(v.committedAt&&v.resultPool){await poolAccess(db,a,v.resultPool,true);return result(v.resultPool);}
  const p=v.pool?await poolAccess(db,a,v.pool,true):await db.crm_Lead_Pools.create({data:{id:stable("import-pool",id),name:v.poolName!,description:v.description??"",team_id:a.teamId,user:a.userId,status:"ACTIVE",assigned_members:[],documentsIDs:[],icpConfig:{}}});
  if(v.pool&&p.updatedAt?.getTime()!==v.poolVersion?.getTime())return problem(409,"Pool changed; review again");
  if(await db.crm_Lead_Candidates.count({where:{pool:p.id}})+rows.length>200)return problem(409,"Pool candidate limit");
  // Any duplicate existing candidate requires an explicit review; never merge or inherit consent.
  for(const row of rows){
   const existing=await db.crm_Lead_Candidates.findFirst({where:{pool:p.id,OR:[{companyName:{equals:row.companyName,mode:"insensitive"}},...(row.domain?[{domain:row.domain}]:[])]},select:{id:true}});
   if(existing)return problem(409,"Existing candidate requires explicit review; no records changed");
   if(row.email&&await db.crm_Contact_Candidates.findFirst({where:{email:{equals:row.email,mode:"insensitive"},candidate:{is:{pool:p.id}}},select:{id:true}}))return problem(409,"Existing candidate contact requires review; no records changed");
  }
  await poolTouch(db,a,p);
  for(const [i,row] of Array.from(rows.entries())){
   const c=await db.crm_Lead_Candidates.create({data:{id:stable("import-candidate",id,String(i)),pool:p.id,companyName:row.companyName,domain:row.domain||null,description:row.description||null,industry:row.industry||null,status:"NEW",freshnessAt:now,additional_emails:[],provenance:{source:"reviewed-csv",reviewId:id,actor:a.userId}}});
   await db.crm_Contact_Candidates.create({data:{id:stable("import-contact",id,String(i)),leadCandidate:c.id,fullName:row.fullName,title:row.title||null,email:row.email,phone:row.phone||null,emailStatus:"UNKNOWN",status:"NEW"}});
  }
  const updated=await db.uocPoolImport.updateMany({where:{id,team_id:a.teamId,actor:a.userId,actorVersion:a.version,committedAt:null,expiresAt:{gt:now}},data:{committedAt:now,resultPool:p.id}});
  if(updated.count!==1)return problem(409,"Review changed");
  await poolAudit(db,a,p.id,"LEAD_POOL_CSV_REVIEW_COMMITTED");return result(p.id);
 });
}
