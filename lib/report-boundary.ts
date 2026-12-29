import {prismadb} from "@/lib/prisma";
import type {Prisma,SavedReport} from "@prisma/client";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
import {resolveMailboxActor} from "@/lib/mailbox-sync";
import {plain} from "@/lib/brand-boundary";
import {projectId,projectResponse} from "@/lib/project-boundary";
import {visualPreview} from "@/lib/scoped-insights";
import {REPORTABLE_OBJECTS} from "@/lib/reports-config";
import {isObjectId} from "@/lib/tenant-policy";
export const SCHEDULE_PRESETS=["0 9 * * *","0 9 * * 1-5","0 9 * * 1","0 17 * * 5","0 9 1,15 * *","0 9 1 * *","0 9 1 1,4,7,10 *"] as const;
const live={OR:[{uocArchivedAt:null},{uocArchivedAt:{isSet:false}}]};
const scope=(a:MailboxActor)=>({userId:a.userId,teamId:a.teamId});
const audit=(db:DB,a:MailboxActor,id:string,action:string)=>db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id,action}});
const text=(v:unknown,max:number,empty=false)=>typeof v==="string"&&plain(v,max)===v&&(empty||v.trim())?v:problem(400,"Invalid report text");
function keys(x:Record<string,unknown>,allow:string[]){if(Object.keys(x).some(k=>!allow.includes(k)))return problem(400,"Unsupported report field");}
function object(x:unknown):Record<string,unknown>{if(!x||typeof x!=="object"||Array.isArray(x))return problem(400,"Invalid configuration");return x as Record<string,unknown>;}
const configKeys=["objectType","fields","filters","chartType"];
function visualConfig(x:Record<string,unknown>){
 keys(x,configKeys);
 const target=REPORTABLE_OBJECTS.find(o=>o.id===x.objectType);if(!target||!Array.isArray(x.fields)||x.fields.length<1||x.fields.length>20||!Array.isArray(x.filters)||x.filters.length>10)return problem(400,"Invalid report configuration");
 const allowed=new Set(target.fields.map(f=>f.id)),fields=x.fields.map(f=>{if(typeof f!=="string"||!allowed.has(f))return problem(400,"Unsupported report field");return f;});
 if(fields.length!==new Set(fields).size)return problem(400,"Duplicate field");
 const filters=x.filters.map(raw=>{const f=object(raw);keys(f,["field","operator","value"]);if(typeof f.field!=="string"||!allowed.has(f.field)||typeof f.operator!=="string"||!["equals","contains","gt","lt","not_empty"].includes(f.operator))return problem(400,"Unsupported filter");
 return {field:f.field,operator:f.operator,value:text(f.value,256,true)};});
 const chartType=text(x.chartType??"table",32);if(!["table","bar","line","pie","area","scatter"].includes(chartType))return problem(400,"Unsupported chart type");
 return {objectType:target.id,fields,filters,chartType};
}
async function owned(db:DB,a:MailboxActor,id:unknown,includeArchived=false){
 const r=await db.savedReport.findFirst({where:{id:projectId(id),...scope(a),...(includeArchived?{}:live)}});
 if(!r)return problem(404,"Report unavailable");return r;
}
function view(r:SavedReport){
 const trusted=r.uocKind==="VISUAL_CONFIG"||r.uocKind==="USER_NOTE";
 let filters=null;if(r.uocKind==="VISUAL_CONFIG"){try{filters=visualConfig(object(r.filters));}catch{}}
 return {id:r.id,title:plain(r.title,160)||"Legacy report",type:r.uocKind==="VISUAL_CONFIG"?"VISUAL_REPORT":r.uocKind==="USER_NOTE"?"USER_NOTE":"LEGACY_REVIEW",content:trusted?plain(r.content,30000):"Legacy snapshot retained; provenance review required.",prompt:null,filters,createdAt:r.createdAt,updatedAt:r.updatedAt,schedule_enabled:false,review_enabled:trusted&&r.uocReviewEnabled===true,schedule_cron:trusted?r.schedule_cron:null,schedule_timezone:trusted?r.schedule_timezone:null,schedule_recipients:[] as string[],schedule_format:"HTML",delivery:"REVIEW_ONLY"};
}
export async function saveNote(a:MailboxActor,x:Record<string,unknown>){
 keys(x,["title","content","prompt","filters"]);const title=text(x.title,160),content=text(x.content,30000);
 // Caller-supplied text is a private note, not authenticated generated data. No caller filters or snapshots treated as executable configuration.
 const row=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const r=await db.savedReport.create({data:{...scope(a),title,content,type:"USER_NOTE",uocKind:"USER_NOTE",schedule_enabled:false,schedule_recipients:[],uocReviewEnabled:false}});await audit(db,a,r.id,"REPORT_NOTE_CREATED");return view(r);});
 return {success:true,report:row};
}
export async function saveVisual(a:MailboxActor,x:Record<string,unknown>){
 keys(x,["title","objectType","fields","filters","chartType","content"]);const title=text(x.title,160),cfg=visualConfig({objectType:x.objectType,fields:x.fields,filters:x.filters,chartType:x.chartType});
 // Validate live preview now; store only configuration, never the prior row snapshot or caller result.
 await visualPreview(a,cfg);
 const r=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const row=await db.savedReport.create({data:{...scope(a),title,type:"VISUAL_REPORT",uocKind:"VISUAL_CONFIG",content:"Saved report configuration. Preview uses current record permissions.",filters:cfg,schedule_enabled:false,schedule_recipients:[],uocReviewEnabled:false}});await audit(db,a,row.id,"REPORT_CONFIGURATION_CREATED");return row;});
 return {success:true,reportId:r.id};
}
export async function listReports(a:MailboxActor,scheduled=false){
 const rows:SavedReport[]=await prismadb.savedReport.findMany({where:{...scope(a),...live,...(scheduled?{uocReviewEnabled:true,uocKind:"VISUAL_CONFIG"}:{})},take:100,orderBy:{updatedAt:"desc"}});
 await confirmActor(prismadb,a);return rows.map(view);
}
export async function reportDetail(a:MailboxActor,id:unknown){
 const r=await owned(prismadb,a,id);await confirmActor(prismadb,a);return view(r);
}
export async function previewSaved(a:MailboxActor,id:unknown){
 const r=await owned(prismadb,a,id);if(r.uocKind!=="VISUAL_CONFIG")return problem(409,"Verified report configuration required");const cfg=visualConfig(object(r.filters));const result=await visualPreview(a,cfg);await owned(prismadb,a,r.id);return result;
}
export async function archiveReport(a:MailboxActor,id:unknown){
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const r=await owned(db,a,id,true);if(r.uocArchivedAt)return;
 const n=await db.savedReport.updateMany({where:{id:r.id,...scope(a),updatedAt:r.updatedAt,...live},data:{uocArchivedAt:new Date(),uocReviewEnabled:false,schedule_enabled:false,schedule_recipients:[]}});if(n.count!==1)return problem(409,"Report changed");await audit(db,a,r.id,"REPORT_ARCHIVED");});
 return {success:true};
}
function validCron(v:unknown):string{if(typeof v!=="string"||!(SCHEDULE_PRESETS as readonly string[]).includes(v))return problem(400,"Unsupported schedule");return v;}
function timezone(v:unknown):string{if(typeof v!=="string"||v.length>64)return problem(400,"Invalid timezone");try{return new Intl.DateTimeFormat("en-US",{timeZone:v}).resolvedOptions().timeZone;}catch{return problem(400,"Invalid timezone");}}
export async function scheduleReport(a:MailboxActor,x:Record<string,unknown>){
 keys(x,["reportId","schedule_enabled","schedule_cron","schedule_recipients","schedule_format","schedule_timezone"]);
 if(typeof x.schedule_enabled!=="boolean")return problem(400,"Invalid schedule flag");
 if(x.schedule_recipients!==undefined&&(!Array.isArray(x.schedule_recipients)||x.schedule_recipients.length))return problem(409,"External delivery requires separate verified transport; no recipients accepted");
 const enabled=x.schedule_enabled;const cron=enabled?validCron(x.schedule_cron):null,tz=enabled?timezone(x.schedule_timezone??"UTC"):null;
 if(x.schedule_format!==undefined&&x.schedule_format!=="HTML")return problem(409,"External report attachment delivery unavailable");
 const result=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const r=await owned(db,a,x.reportId);
 if(enabled&&r.uocKind!=="VISUAL_CONFIG")return problem(409,"Verified configuration required for review schedule");if(enabled)visualConfig(object(r.filters));
 const version=(r.uocReviewVersion??0)+1;
 const n=await db.savedReport.updateMany({where:{id:r.id,...scope(a),updatedAt:r.updatedAt,...live},data:{schedule_enabled:false,schedule_recipients:[],schedule_format:"HTML",schedule_cron:cron,schedule_timezone:tz,uocReviewEnabled:enabled,uocReviewVersion:version,uocReviewOwnerVersion:enabled?a.version:null,uocReviewOwnerAdmin:enabled?a.isAdmin:null}});if(n.count!==1)return problem(409,"Report changed");
 await audit(db,a,r.id,enabled?"REPORT_REVIEW_SCHEDULE_SET":"REPORT_REVIEW_SCHEDULE_DISABLED");return {ok:true,review_enabled:enabled,schedule_enabled:false,delivery:"REVIEW_ONLY"};
 });return projectResponse(result,enabled?202:200);
}
function match(field:string,v:number){if(field==="*")return true;if(field.includes(","))return field.split(",").some(n=>Number(n)===v);if(field.includes("-")){const [a,b]=field.split("-").map(Number);return v>=a&&v<=b;}return Number(field)===v;}
export function reportSlot(cron:string,tz:string,now:Date){
 validCron(cron);const fmt=new Intl.DateTimeFormat("en-US",{timeZone:timezone(tz),year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",weekday:"short",hourCycle:"h23"});
 const p=Object.fromEntries(fmt.formatToParts(now).map(x=>[x.type,x.value])),[mi,h,dom,mo,dow]=cron.split(" "),weekday=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].indexOf(p.weekday);
 if(![match(mi,Number(p.minute)),match(h,Number(p.hour)),match(dom,Number(p.day)),match(mo,Number(p.month)),match(dow,weekday)].every(Boolean))return null;
 // Local calendar minute; repeated DST hour cannot enqueue the same review twice.
 return [p.year,p.month,p.day,p.hour,p.minute].join("-");
}
export async function scheduleTick(now=new Date()){
 const rows:SavedReport[]=await prismadb.savedReport.findMany({where:{uocKind:"VISUAL_CONFIG",uocReviewEnabled:true,schedule_enabled:false,...live},take:201,orderBy:{id:"asc"}});
 let queued=0,skipped=0,errors=0;
 for(const r of rows.slice(0,200)){try{
 if(!isObjectId(r.teamId)||!isObjectId(r.userId)||!r.schedule_cron||!r.schedule_timezone||r.schedule_recipients.length||!Number.isSafeInteger(r.uocReviewVersion)){skipped++;continue;}
 const slot=reportSlot(r.schedule_cron,r.schedule_timezone,now);if(!slot)continue;
 const actor=await resolveMailboxActor(r.userId);if(!actor||actor.teamId!==r.teamId||actor.version!==r.uocReviewOwnerVersion||actor.isAdmin!==r.uocReviewOwnerAdmin){skipped++;continue;}
 // Cron never materializes data, sends email or advances delivery timestamps. Queue only a private review marker.
 const added=await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,actor);const current=await owned(db,actor,r.id);
  if(!current.uocReviewEnabled||current.uocReviewVersion!==r.uocReviewVersion||current.uocReviewOwnerVersion!==actor.version||current.uocReviewOwnerAdmin!==actor.isAdmin||current.schedule_enabled||current.updatedAt.getTime()!==r.updatedAt.getTime())return false;
  visualConfig(object(current.filters));
  const version=r.uocReviewVersion!;if(await db.uocReportReview.findUnique({where:{reportId_version_slot:{reportId:r.id,version,slot}}}))return false;
  // Serialize against archive/disable: update the exact current report, without writing last-sent.
  const touched=await db.savedReport.updateMany({where:{id:r.id,...scope(actor),updatedAt:current.updatedAt,uocReviewEnabled:true,uocReviewVersion:version,...live},data:{updatedAt:new Date()}});if(touched.count!==1)return false;
  await db.uocReportReview.create({data:{...scope(actor),reportId:r.id,version,slot}});await audit(db,actor,r.id,"REPORT_REVIEW_QUEUED");return true;
 });if(added)queued++;
 }catch(e){if(!["P2002","P2034"].includes((e as {code?:string})?.code||""))errors++;}}
 return {sent:0,queued,skipped,errors,partial:rows.length>200,delivery:"REVIEW_ONLY"};
}
export async function reportReviews(a:MailboxActor,id:unknown){
 const r=await owned(prismadb,a,id);const rows=await prismadb.uocReportReview.findMany({where:{...scope(a),reportId:r.id},orderBy:{createdAt:"desc"},take:50,select:{id:true,slot:true,createdAt:true}});await confirmActor(prismadb,a);return rows;
}
