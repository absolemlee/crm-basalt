import {Prisma,type Boards,type Project_Button_Sets,type Project_Opportunities} from "@prisma/client";
import {prismadb} from "@/lib/prisma";
import {prismadbCrm} from "@/lib/prisma-crm";
import {confirmActor,problem,campaignScope,type DB} from "@/lib/campaign-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
import {boardAccess,boardTouch,projectId,projectResponse} from "@/lib/project-boundary";
import {taskAccess} from "@/lib/project-task-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {plain,safeLink,color} from "@/lib/brand-boundary";
import {isObjectId,leadScope} from "@/lib/tenant-policy";
const audit=(db:DB,a:MailboxActor,id:string,action:string)=>db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id,action}});
function obj(v:unknown):Record<string,unknown>{if(!v||typeof v!=="object"||Array.isArray(v))return problem(400,"Invalid object");return v as Record<string,unknown>;}
function keys(v:Record<string,unknown>,allow:string[]){if(Object.keys(v).some(k=>!allow.includes(k)))return problem(400,"Unsupported field");}
function str(v:unknown,max:number,empty=false){if(typeof v!=="string"||plain(v,max)!==v||(!empty&&!v.trim()))return problem(400,"Invalid text");return v;}
async function memberWrite(db:DB,a:MailboxActor,b:Boards){
 if(b.status==="ARCHIVED")return problem(409,"Archived project is read-only");
 if(a.isAdmin||b.user===a.userId||b.createdBy===a.userId)return;
 if(!await db.projectMember.findFirst({where:{project:b.id,user:a.userId,role:{in:["LEAD","MEMBER"]}},select:{id:true}}))return problem(403,"Project write denied");
}
export function buttonConfig(value:unknown):Prisma.InputJsonObject{
 const x=Array.isArray(value)?{buttons:value}:obj(value??{});
 keys(x,["buttons","theme"]);const list=x.buttons??[];
 if(!Array.isArray(list)||list.length>20)return problem(400,"Invalid buttons");
 const seen=new Set<string>(),buttons=list.map(v=>{
  const b=obj(v);keys(b,["id","label","href","type","iconUrl","iconType","enabled"]);
  const id=str(b.id,64),label=str(b.label,128);if(!/^[a-zA-Z0-9_-]+$/.test(id)||seen.has(id))return problem(400,"Invalid button ID");seen.add(id);
  const href=safeLink(b.href);if(!href)return problem(400,"HTTPS button link required");
  if(b.type!==undefined&&!["primary","secondary"].includes(String(b.type)))return problem(400,"Invalid button type");
  if(b.enabled!==undefined&&typeof b.enabled!=="boolean")return problem(400,"Invalid enabled flag");
  if(b.iconUrl!==undefined&&b.iconUrl!=="")return problem(409,"Remote and legacy icon URLs require verified private media");
  if(b.iconType!==undefined&&!["upload","lucide"].includes(String(b.iconType)))return problem(400,"Invalid icon type");
  return {id,label,href,type:b.type==="primary"?"primary":"secondary",enabled:b.enabled!==false};
 });
 const theme=obj(x.theme??{});keys(theme,["primary","secondary"]);
 const out:Record<string,string>={};for(const k of ["primary","secondary"]){if(theme[k]!==undefined){const c=color(theme[k]);if(!c)return problem(400,"Invalid theme color");out[k]=c;}}
 return {buttons,theme:out};
}
function setView(s:Project_Button_Sets){return {id:s.id,project:s.project,owner:s.owner,isDefault:s.isDefault,name:str(s.name,128),config:buttonConfig(s.config),updatedAt:s.updatedAt};}
async function accessibleSet(db:DB,a:MailboxActor,b:Boards,id:unknown){
 const row=await db.project_Button_Sets.findFirst({where:{id:projectId(id),project:b.id,OR:[{owner:null,isDefault:true},{owner:a.userId,isDefault:false}]}});
 if(!row)return problem(404,"Preset unavailable");return row;
}
export async function listSets(a:MailboxActor,id:unknown){
 const b=await boardAccess(prismadb,a,id),rows:Project_Button_Sets[]=await prismadb.project_Button_Sets.findMany({where:{project:b.id,OR:[{owner:null,isDefault:true},{owner:a.userId,isDefault:false}]},take:100,orderBy:{updatedAt:"desc"}});
 const sets=[];for(const r of rows){try{sets.push(setView(r));}catch{}}
 await confirmActor(prismadb,a);await boardAccess(prismadb,a,b.id);return projectResponse({sets});
}
export async function createSet(req:Request,a:MailboxActor,id:unknown){
 const x=await boundedJson(req);keys(x,["name","config","isDefault"]);if(x.isDefault!==undefined&&typeof x.isDefault!=="boolean")return problem(400,"Invalid default flag");
 const isDefault=x.isDefault===true,config=buttonConfig(x.config??{}),name=str(x.name??(isDefault?"Default":"Preset"),128);
 return projectResponse({set:await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const b=await boardAccess(db,a,id,isDefault?"manage":"read");await memberWrite(db,a,b);await boardTouch(db,a,b);
  if(isDefault&&await db.project_Button_Sets.count({where:{project:b.id,owner:null,isDefault:true}}))return problem(409,"Default already exists or requires review");
  if(await db.project_Button_Sets.count({where:{project:b.id,owner:isDefault?null:a.userId}})>=50)return problem(409,"Preset limit");
  const s=await db.project_Button_Sets.create({data:{project:b.id,owner:isDefault?null:a.userId,isDefault,name,config}});await audit(db,a,s.id,"PROJECT_BUTTON_SET_CREATED");return setView(s);
 })},201);
}
export async function changeSet(req:Request,a:MailboxActor,id:unknown,setId:unknown){
 const x=await boundedJson(req);keys(x,["name","config"]);if(!Object.keys(x).length)return problem(400,"No changes");
 return projectResponse({set:await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const b=await boardAccess(db,a,id);const s=await accessibleSet(db,a,b,setId);await memberWrite(db,a,b);if(s.isDefault)await boardAccess(db,a,b.id,"manage");
  await boardTouch(db,a,b);const data={...(x.name!==undefined?{name:str(x.name,128)}:{}),...(x.config!==undefined?{config:buttonConfig(x.config)}:{})};
  const updated=await db.project_Button_Sets.update({where:{id:s.id,project:b.id,owner:s.owner,isDefault:s.isDefault},data});await audit(db,a,s.id,"PROJECT_BUTTON_SET_UPDATED");return setView(updated);
 })});
}
export async function duplicateSet(a:MailboxActor,id:unknown,setId:unknown){
 return projectResponse({set:await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const b=await boardAccess(db,a,id);await memberWrite(db,a,b);const source=await accessibleSet(db,a,b,setId);const config=buttonConfig(source.config);await boardTouch(db,a,b);
  if(await db.project_Button_Sets.count({where:{project:b.id,owner:a.userId}})>=50)return problem(409,"Preset limit");
  const s=await db.project_Button_Sets.create({data:{project:b.id,owner:a.userId,isDefault:false,name:"Copy of "+str(source.name,128).slice(0,120),config}});await audit(db,a,s.id,"PROJECT_BUTTON_SET_DUPLICATED");return setView(s);
 })},201);
}
async function oppView(db:DB,a:MailboxActor,b:Boards,o:Project_Opportunities){
 const relatedTasksIDs:string[]=[];for(const id of o.relatedTasksIDs.slice(0,100)){try{const t=await taskAccess(db,a,id);if(t.b?.id===b.id)relatedTasksIDs.push(id);}catch{}}
 return {id:o.id,project:b.id,title:plain(o.title,255),description:plain(o.description,5000),category:o.category,status:o.status,valueEstimate:o.valueEstimate,createdAt:o.createdAt,relatedTasksIDs};
}
export async function listProjectOpps(a:MailboxActor,id:unknown){
 const b=await boardAccess(prismadb,a,id),rows:Project_Opportunities[]=await prismadb.project_Opportunities.findMany({where:{project:b.id},take:100,orderBy:{createdAt:"desc"}}),opportunities=[];
 for(const o of rows)opportunities.push(await oppView(prismadb,a,b,o));
 await confirmActor(prismadb,a);await boardAccess(prismadb,a,b.id);return projectResponse({project:{id:b.id,title:plain(b.title,255)},opportunities});
}
export async function createProjectOpp(req:Request,a:MailboxActor,id:unknown){
 const x=await boundedJson(req);keys(x,["title","description","category","valueEstimate"]);
 const title=str(x.title,255),description=str(x.description??"",5000,true),category=x.category??"FEATURE_BUILDOUT",estimate=x.valueEstimate;
 if(category!=="FEATURE_BUILDOUT"&&category!=="COMMISSIONED_WORK"&&category!=="OTHER")return problem(400,"Invalid category");
 if(estimate!=null&&(typeof estimate!=="number"||!Number.isInteger(estimate)||estimate<0||estimate>2147483647))return problem(400,"Invalid estimate");
 const opportunity=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const b=await boardAccess(db,a,id);await memberWrite(db,a,b);await boardTouch(db,a,b);
  const o=await db.project_Opportunities.create({data:{v:0,project:b.id,title,description,category,status:"OPEN",valueEstimate:typeof estimate==="number"?estimate:null,createdBy:a.userId,assignedTo:a.userId,relatedTasksIDs:[],invoiceIDs:[]}});
  await audit(db,a,o.id,"PROJECT_OPPORTUNITY_CREATED");return oppView(db,a,b,o);
 });return projectResponse({ok:true,opportunity});
}
export async function linkOppTask(req:Request,a:MailboxActor,id:unknown,oppId:unknown,link:boolean){
 const x=await boundedJson(req);keys(x,["taskId"]);const taskId=projectId(x.taskId);
 await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const b=await boardAccess(db,a,id,"structure"),o=await db.project_Opportunities.findFirst({where:{id:projectId(oppId),project:b.id}});if(!o)return problem(404,"Opportunity unavailable");
  const t=await taskAccess(db,a,taskId,true);if(t.b?.id!==b.id)return problem(404,"Task unavailable");
  if(o.status==="ARCHIVED")return problem(409,"Archived opportunity is read-only");
  const prev=o.relatedTasksIDs;if(link&&prev.length>=100&&!prev.includes(taskId))return problem(409,"Link limit");
  if(link){for(const tid of prev){const cur=await taskAccess(db,a,tid);if(cur.b?.id!==b.id)return problem(409,"Existing relationships require review");}}
  const next=link?Array.from(new Set([...prev,taskId])):prev.filter(v=>v!==taskId);if(JSON.stringify(next)===JSON.stringify(prev))return;
  await boardTouch(db,a,b);const n=await db.project_Opportunities.updateMany({where:{id:o.id,project:b.id,relatedTasksIDs:{equals:prev}},data:{relatedTasksIDs:{set:next}}});if(n.count!==1)return problem(409,"Opportunity changed");
  await audit(db,a,o.id,link?"PROJECT_OPPORTUNITY_TASK_LINKED":"PROJECT_OPPORTUNITY_TASK_UNLINKED");
 });return projectResponse({ok:true,linked:link});
}
// CRM pool bindings are references only; never a grant of project access. Recheck on consumption.
// CRM may live in a separate database, so do not pretend the two writes share a transaction.
export async function bindPool(req:Request,a:MailboxActor,id:unknown,withSet:boolean){
 const x=await boundedJson(req);keys(x,withSet?["projectId","buttonSetId"]:["projectId"]);const b=await boardAccess(prismadb,a,x.projectId);await memberWrite(prismadb,a,b);const poolId=projectId(id);
 const set=withSet?await accessibleSet(prismadb,a,b,x.buttonSetId):null;
 if(set){buttonConfig(set.config);if(!set.isDefault)return problem(409,"Shared pool requires a project default preset");}
 const result=await prismadbCrm.$transaction(async(db:DB)=>{
  await confirmActor(prismadb,a);const p=await db.crm_Lead_Pools.findFirst({where:{id:poolId,team_id:a.teamId,status:"ACTIVE",...(a.isAdmin?{}:{user:a.userId})}});
  if(!p)return problem(404,"Pool unavailable");
  if(p.icpConfig!==null&&(!p.icpConfig||typeof p.icpConfig!=="object"||Array.isArray(p.icpConfig)))return problem(409,"Legacy pool configuration requires review");
  const current=(p.icpConfig??{}) as Prisma.InputJsonObject;
  const next={...current,assignedProjectId:b.id,assignedButtonSetId:set?.id??null};const currentBoard=await boardAccess(prismadb,a,b.id);await memberWrite(prismadb,a,currentBoard);
  const n=await db.crm_Lead_Pools.updateMany({where:{id:p.id,team_id:a.teamId,status:"ACTIVE",updatedAt:p.updatedAt,...(a.isAdmin?{}:{user:a.userId})},data:{icpConfig:next}});if(n.count!==1)return problem(409,"Pool changed");await audit(db,a,p.id,"POOL_PROJECT_BINDING_UPDATED");return {assignedProjectId:b.id,assignedButtonSetId:set?.id??null};
 });return projectResponse({ok:true,icpConfig:result});
}
export async function leadBrand(a:MailboxActor,id:unknown){
 const lead=await prismadbCrm.crm_Leads.findFirst({where:{id:projectId(id),...leadScope(a)},select:{id:true}});if(!lead)return problem(404,"Lead unavailable");
 const maps=await prismadbCrm.crm_Lead_Pools_Leads.findMany({where:{lead:lead.id},take:50,orderBy:{createdAt:"desc"},select:{pool:true}});
 for(const m of maps){const p=await prismadbCrm.crm_Lead_Pools.findFirst({where:{id:m.pool,team_id:a.teamId,status:"ACTIVE",...(a.isAdmin?{}:{OR:[{user:a.userId},{assigned_members:{has:a.userId}}]})},select:{icpConfig:true}});if(!p)continue;const cfg=p.icpConfig as Record<string,unknown>|null;
  if(isObjectId(cfg?.assignedCampaignId)){const c=await prismadbCrm.crm_Outreach_Campaigns.findFirst({where:{id:cfg.assignedCampaignId,...campaignScope(a),pool:m.pool},select:{id:true,campaign_branding:true}});if(c){await confirmActor(prismadb,a);const brand=c.campaign_branding as Record<string,unknown>|null;return projectResponse({campaignId:c.id,projectId:null,brand_logo_url:null,brand_primary_color:color(brand?.primary_brand_color)||null});}}
  if(isObjectId(cfg?.assignedProjectId)){try{const b=await boardAccess(prismadb,a,cfg.assignedProjectId);if(b.status==="ARCHIVED")continue;await confirmActor(prismadb,a);return projectResponse({campaignId:null,projectId:b.id,brand_logo_url:null,brand_primary_color:color(b.brand_primary_color)||null});}catch{}}
 }
 await confirmActor(prismadb,a);return projectResponse({campaignId:null,projectId:null,brand_logo_url:null,brand_primary_color:null});
}
