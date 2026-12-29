import {prismadb} from "@/lib/prisma";
import {createHash} from "node:crypto";
import type {crm_Lead_Pools,crm_Lead_Candidates,crm_Leads} from "@prisma/client";
import {confirmActor,problem,type DB,campaignScope} from "@/lib/campaign-policy";
import {resolveMailboxActor,type MailboxActor} from "@/lib/mailbox-sync";
import {stores,findPool,poolAccess,poolScope,poolTxn,poolTouch,poolAudit} from "@/lib/pool-store";
import {projectId,projectResponse,boardAccess} from "@/lib/project-boundary";
import {plain,safeLink} from "@/lib/brand-boundary";
import {canonicalEmail} from "@/lib/session-policy";
import {isObjectId,leadScope,contactMutationScope} from "@/lib/tenant-policy";
import {browserList} from "@/lib/browser-crm";
import {checkTeamQuota,getTeamQuotaLimit} from "@/lib/quota-service";

const text=(v:unknown,max:number,empty=false)=>typeof v==="string"&&plain(v,max)===v&&(empty||v.trim())?v:problem(400,"Invalid text");
const stable=(...v:string[])=>createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0,24);
const accountScope=(a:MailboxActor)=>({team_id:a.teamId,...(a.isAdmin?{}:{OR:[{assigned_to:a.userId},{createdBy:a.userId}]})});
function keys(x:Record<string,unknown>,allowed:string[]){if(Object.keys(x).some(k=>!allowed.includes(k)))return problem(400,"Unsupported pool field");}
function ids(v:unknown,max=100){if(!Array.isArray(v)||v.length>max||!v.every(isObjectId)||new Set(v).size!==v.length)return problem(400,"Invalid ID list");return v as string[];}
const activeCandidate={OR:[{status:{not:"REJECTED" as const}},{status:null},{status:{isSet:false}}]};
async function localMember(a:MailboxActor,id:unknown){const user=await resolveMailboxActor(projectId(id));if(!user||user.teamId!==a.teamId)return problem(404,"Member unavailable");return user;}
async function localAccount(db:DB,a:MailboxActor,id:unknown){const r=await db.crm_Accounts.findFirst({where:{id:projectId(id),...accountScope(a)}});if(!r)return problem(404,"Account unavailable");return r;}
async function localLead(db:DB,a:MailboxActor,id:unknown){const l=await db.crm_Leads.findFirst({where:{id:projectId(id),...leadScope(a)}});if(!l||l.status==="ARCHIVED")return problem(404,"Lead unavailable");if(l.assigned_to)await localMember(a,l.assigned_to);if(l.accountsIDs)await localAccount(db,a,l.accountsIDs);if(l.project)await boardAccess(prismadb,a,l.project);return l;}
async function candidateAccess(db:DB,a:MailboxActor,p:crm_Lead_Pools,id:unknown){
 const c=await db.crm_Lead_Candidates.findFirst({where:{id:projectId(id),pool:p.id,...activeCandidate}});if(!c)return problem(404,"Candidate unavailable");if(c.accountsIDs)await localAccount(db,a,c.accountsIDs);return c;
}
function candidateContact(c:Record<string,any>){return {id:c.id,fullName:plain(c.fullName,255),title:plain(c.title,128),email:canonicalEmail(c.email),phone:plain(c.phone,40),emailStatus:"UNKNOWN",status:plain(c.status,64),confidence:null,linkedinUrl:null};}
async function candidateView(db:DB,a:MailboxActor,p:crm_Lead_Pools,c:crm_Lead_Candidates){
 await candidateAccess(db,a,p,c.id);const contacts=await db.crm_Contact_Candidates.findMany({where:{leadCandidate:c.id},take:50,orderBy:{id:"asc"}});
 return {id:c.id,companyName:plain(c.companyName,255),domain:plain(c.domain,255),homepageUrl:safeLink(c.homepageUrl)||null,description:plain(c.description,2000),industry:plain(c.industry,128),techStack:null,score:null,freshnessAt:c.freshnessAt,status:c.status,contacts:contacts.map(candidateContact)};
}
async function poolCandidates(db:DB,a:MailboxActor,p:crm_Lead_Pools){const rows:crm_Lead_Candidates[]=await db.crm_Lead_Candidates.findMany({where:{pool:p.id,...activeCandidate},take:200,orderBy:{id:"asc"}});const out=[];for(const r of rows){try{out.push(await candidateView(db,a,p,r));}catch{}}return out;}
function leadView(l:crm_Leads){
 return {id:l.id,firstName:plain(l.firstName,128),lastName:plain(l.lastName,128),company:plain(l.company,255),jobTitle:plain(l.jobTitle,128),email:canonicalEmail(l.email),phone:plain(l.phone,40),description:plain(l.description,2000),lead_source:plain(l.lead_source,64),status:l.status,type:l.type,outreach_status:l.outreach_status,pipeline_stage:l.pipeline_stage,createdAt:l.createdAt,updatedAt:l.updatedAt,assigned_to:l.assigned_to,opt_out:l.opt_out===true,accountsIDs:l.accountsIDs,additional_emails:[]};
}
async function mappedLeads(db:DB,a:MailboxActor,p:crm_Lead_Pools){
 const maps=await db.crm_Lead_Pools_Leads.findMany({where:{pool:p.id},take:200,orderBy:{createdAt:"desc"}}),out=[],seen=new Set<string>();
 for(const m of maps){if(seen.has(m.lead))continue;try{out.push(leadView(await localLead(db,a,m.lead)));seen.add(m.lead);}catch{}}
 return out;
}
async function poolView(db:DB,a:MailboxActor,p:crm_Lead_Pools){
 const assignedMembers=[];for(const id of p.assigned_members.slice(0,200)){try{await localMember(a,id);assignedMembers.push(id);}catch{}}
 const cfg=p.icpConfig as Record<string,unknown>|null,out:Record<string,unknown>={};
 if(isObjectId(cfg?.assignedProjectId)){try{const b=await boardAccess(prismadb,a,cfg.assignedProjectId);out.assignedProjectId=b.id;
  if(isObjectId(cfg?.assignedButtonSetId)&&await prismadb.project_Button_Sets.findFirst({where:{id:cfg.assignedButtonSetId,project:b.id,owner:null,isDefault:true},select:{id:true}}))out.assignedButtonSetId=cfg.assignedButtonSetId;
 }catch{}}
 if(isObjectId(cfg?.assignedCampaignId)&&await db.crm_Outreach_Campaigns.findFirst({where:{id:cfg.assignedCampaignId,pool:p.id,...campaignScope(a)},select:{id:true}}))out.assignedCampaignId=cfg.assignedCampaignId;
 const [candidates,leads,campaigns,job]=await Promise.all([poolCandidates(db,a,p),mappedLeads(db,a,p),db.crm_Outreach_Campaigns.count({where:{pool:p.id,...campaignScope(a)}}),db.crm_Lead_Gen_Jobs.findFirst({where:{pool:p.id},orderBy:{startedAt:"desc"},select:{id:true,status:true,startedAt:true,finishedAt:true,user:true}})]);
 let latestJob=null;if(job?.user){try{await localMember(a,job.user);latestJob={id:job.id,status:job.status,startedAt:job.startedAt,finishedAt:job.finishedAt};}catch{}}
 return {id:p.id,name:plain(p.name,255),description:plain(p.description,2000),createdAt:p.createdAt,updatedAt:p.updatedAt,user:p.user,status:p.status,color:typeof p.color==="string"&&/^#[0-9a-f]{6}$/i.test(p.color)?p.color:null,icpConfig:out,assignedMembers,assigned_members:assignedMembers,latestJob,candidatesCount:candidates.length+leads.length,outreachCount:campaigns,_count:{candidates:candidates.length,lead_maps:leads.length}};
}
export async function listPools(a:MailboxActor,mine=false){
 const result=[],seen=new Set<string>(),duplicate=new Set<string>();
 for(const s of stores()){const rows:crm_Lead_Pools[]=await s.db.crm_Lead_Pools.findMany({where:{AND:[poolScope(a),...(mine?[{assigned_members:{has:a.userId}}]:[])]},take:100,orderBy:{createdAt:"desc"}});
 for(const row of rows){if(seen.has(row.id)){duplicate.add(row.id);continue;}seen.add(row.id);try{const p=await poolAccess(s.db,a,row.id);result.push(await poolView(s.db,a,p));}catch{}}}
 await confirmActor(prismadb,a);return result.filter(r=>!duplicate.has(r.id));
}
export async function poolDetail(a:MailboxActor,id:unknown){const {store,pool}=await findPool(a,id);const out=await poolView(store.db,a,pool);await confirmActor(prismadb,a);await poolAccess(store.db,a,pool.id);return out;}
export async function renamePool(a:MailboxActor,id:unknown,x:Record<string,unknown>){keys(x,["name","description","color"]);const data:Record<string,unknown>={};if(x.name!==undefined)data.name=text(x.name,255);if(x.description!==undefined)data.description=text(x.description,2000,true);if(x.color!==undefined){if(typeof x.color!=="string"||!/^#[0-9a-f]{6}$/i.test(x.color))return problem(400,"Invalid color");data.color=x.color;}
 await poolTxn(a,id,async(db,p)=>{await poolTouch(db,a,p,data);await poolAudit(db,a,p.id,"LEAD_POOL_UPDATED");});return {id:projectId(id),...data};}
async function createPoolTx(db:DB,a:MailboxActor,name:string,description:string){const p=await db.crm_Lead_Pools.create({data:{name,description,user:a.userId,team_id:a.teamId,status:"ACTIVE",assigned_members:[],documentsIDs:[],icpConfig:{}}});await poolAudit(db,a,p.id,"LEAD_POOL_CREATED");return p;}
export async function createPool(a:MailboxActor,x:Record<string,unknown>){
 keys(x,["name","description"]);const name=text(x.name,255),description=text(x.description??"",2000,true);
 const p=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);return createPoolTx(db,a,name,description);});return poolDetail(a,p.id);
}
export async function archivePool(a:MailboxActor,id:unknown,deleteAccounts:boolean){
 await poolTxn(a,id,async(db,p)=>{
  if(deleteAccounts)return problem(409,"Pool archival never deletes CRM accounts or leads");
  if(await db.crm_Outreach_Campaigns.count({where:{pool:p.id,status:{in:["ACTIVE","PENDING_APPROVAL"]}}})||await db.crm_Lead_Gen_Jobs.count({where:{pool:p.id,status:{in:["QUEUED","RUNNING"]}}}))return problem(409,"Pause active campaigns or jobs before archive");
  await poolTouch(db,a,p,{status:"ARCHIVED"});await poolAudit(db,a,p.id,"LEAD_POOL_ARCHIVED");
 });return {success:true,message:"Pool archived; records retained"};
}
export async function poolMembers(a:MailboxActor,id:unknown){
 const {store,pool}=await findPool(a,id),out=[];for(const uid of pool.assigned_members.slice(0,200)){try{await localMember(a,uid);const u=await prismadb.users.findFirst({where:{id:uid,team_id:a.teamId,userStatus:"ACTIVE"},select:{id:true,name:true,email:true}});if(u)out.push({...u,name:plain(u.name,128),email:plain(u.email,320),avatar:null});}catch{}}
 await confirmActor(prismadb,a);await poolAccess(store.db,a,pool.id);return {members:out};
}
export async function setMember(a:MailboxActor,id:unknown,userId:unknown,add:boolean){
 if(!a.isAdmin)return problem(403,"Tenant manager required");const uid=projectId(userId);
 await poolTxn(a,id,async(db,p)=>{if(add){await localMember(a,uid);if(uid===p.user)return problem(409,"Owner already has access");if(p.assigned_members.length>=200&&!p.assigned_members.includes(uid))return problem(409,"Member limit");}
 if(!add&&!p.assigned_members.includes(uid))return problem(404,"Membership unavailable");
 const next=add?Array.from(new Set([...p.assigned_members,uid])):p.assigned_members.filter(x=>x!==uid);if(JSON.stringify(next)===JSON.stringify(p.assigned_members))return;
 await poolTouch(db,a,p,{assigned_members:{set:next}});await poolAudit(db,a,p.id,add?"LEAD_POOL_MEMBER_ASSIGNED":"LEAD_POOL_MEMBER_REVOKED");
 });return {success:true};
}
export async function poolDirectory(a:MailboxActor){
 const rows=await prismadb.users.findMany({where:{team_id:a.teamId,userStatus:"ACTIVE",mustChangePassword:false,...(a.isAdmin?{}:{id:a.userId})},take:200,select:{id:true,name:true,email:true}});const users=[];
 for(const u of rows){try{await localMember(a,u.id);users.push({...u,name:plain(u.name,128),email:plain(u.email,320),avatar:null,color:"#"+u.id.slice(0,6)});}catch{}}
 await confirmActor(prismadb,a);return {users,isAdmin:a.isAdmin};
}
export async function poolLeadList(a:MailboxActor,id:unknown){
 const {store,pool}=await findPool(a,id);const [leads,candidates]=await Promise.all([mappedLeads(store.db,a,pool),poolCandidates(store.db,a,pool)]);
 const items=[];for(const c of candidates){if(c.status==="CONVERTED")continue;for(const r of c.contacts){if(r.status==="REJECTED")continue;items.push({id:c.id+"_"+r.id,candidateId:c.id,contactId:r.id,company:c.companyName,firstName:"",lastName:r.fullName||c.companyName,email:r.email,phone:r.phone,jobTitle:r.title,type:"CANDIDATE",status:c.status,lead_source:"POOL_CANDIDATE",pipeline_stage:"Identify",outreach_status:"IDLE",opt_out:true,createdAt:c.freshnessAt,additional_emails:[]});}}
 await confirmActor(prismadb,a);await poolAccess(store.db,a,pool.id);return {leads:[...leads,...items].slice(0,400)};
}
export async function readCandidates(a:MailboxActor,id:unknown){const {store,pool}=await findPool(a,id);const rows=await poolCandidates(store.db,a,pool);await confirmActor(prismadb,a);await poolAccess(store.db,a,pool.id);return {candidates:rows};}
async function mapLead(db:DB,p:string,l:string){const existing=await db.crm_Lead_Pools_Leads.findFirst({where:{pool:p,lead:l}});if(existing)return;
 await db.crm_Lead_Pools_Leads.create({data:{id:stable("pool-lead",p,l),pool:p,lead:l,v:0}});}
export async function addPoolLead(a:MailboxActor,id:unknown,x:Record<string,unknown>){
 keys(x,["leadId","companyName","firstName","lastName","email","phone","jobTitle"]);return poolTxn(a,id,async(db,p)=>{
  if(x.leadId!==undefined){const l=await localLead(db,a,x.leadId);await poolTouch(db,a,p);await mapLead(db,p.id,l.id);await poolAudit(db,a,p.id,"LEAD_POOL_LEAD_LINKED");return {id:l.id,message:"Lead linked"};}
  const name=text(x.companyName??"",255,true)||[text(x.firstName??"",128,true),text(x.lastName??"",128,true)].filter(Boolean).join(" ");if(!name)return problem(400,"Contact or company name required");
  const email=x.email?canonicalEmail(x.email):null;if(x.email&&!email)return problem(400,"Invalid email");
  const phone=text(x.phone??"",40,true),fullName=[text(x.firstName??"",128,true),text(x.lastName??"",128,true)].filter(Boolean).join(" ")||name;
  if(await db.crm_Lead_Candidates.count({where:{pool:p.id,...activeCandidate}})>=200)return problem(409,"Pool candidate limit");
  await poolTouch(db,a,p);const c=await db.crm_Lead_Candidates.create({data:{pool:p.id,companyName:name,status:"NEW",freshnessAt:new Date(),additional_emails:[],provenance:{source:"manual",addedBy:a.userId}}});
  await db.crm_Contact_Candidates.create({data:{leadCandidate:c.id,fullName,title:text(x.jobTitle??"",128,true),email,phone:phone||null,emailStatus:"UNKNOWN",status:"NEW"}});
  await poolAudit(db,a,p.id,"LEAD_POOL_CANDIDATE_CREATED");return {id:c.id,message:"Candidate staged for review"};
 });
}
export async function removePoolLead(a:MailboxActor,id:unknown,value:unknown){
 if(typeof value!=="string")return problem(400,"Missing lead ID");
 await poolTxn(a,id,async(db,p)=>{
  const parts=value.split("_");if(parts.length>2||!parts.every(isObjectId))return problem(400,"Invalid lead or candidate ID");
  const mapping=parts.length===1?await db.crm_Lead_Pools_Leads.findFirst({where:{pool:p.id,lead:parts[0]}}):null;
  const candidate=await db.crm_Lead_Candidates.findFirst({where:{id:parts[0],pool:p.id,...activeCandidate}});
  if(mapping&&candidate)return problem(409,"Ambiguous record; review required");
  await poolTouch(db,a,p);
  if(mapping){await localLead(db,a,mapping.lead);await db.crm_Lead_Pools_Leads.delete({where:{id:mapping.id,pool:p.id,lead:mapping.lead}});}
  else if(candidate){await candidateAccess(db,a,p,candidate.id);if(candidate.status==="CONVERTED")return problem(409,"Converted candidate retained; remove explicit lead mapping");
   if(parts.length===2){const c=await db.crm_Contact_Candidates.findFirst({where:{id:parts[1],leadCandidate:candidate.id}});if(!c)return problem(404,"Contact candidate unavailable");await db.crm_Contact_Candidates.update({where:{id:c.id,leadCandidate:candidate.id},data:{status:"REJECTED"}});}
   else await db.crm_Lead_Candidates.update({where:{id:candidate.id,pool:p.id},data:{status:"REJECTED"}});
  }else return problem(404,"Pool record unavailable");await poolAudit(db,a,p.id,"LEAD_POOL_RECORD_REMOVED");
 });return {message:"Removed from pool; source records retained"};
}
async function newLead(db:DB,a:MailboxActor,p:crm_Lead_Pools,id:string,data:{firstName:string;lastName:string;company?:string;jobTitle?:string;email?:string|null;phone?:string|null;account?:string|null;uid:string}){
 const current=await db.crm_Leads.findFirst({where:{id,team_id:a.teamId}});if(current){if(current.assigned_to!==data.uid||current.accountsIDs!==(data.account??null)||current.email!==(data.email??null)||!await db.crm_Lead_Pools_Leads.findFirst({where:{pool:p.id,lead:id}}))return problem(409,"Existing lead requires review");return current;}
 if(data.email&&await db.crm_Leads.findFirst({where:{team_id:a.teamId,email:{equals:data.email,mode:"insensitive"}},select:{id:true}}))return problem(409,"Duplicate lead requires explicit review");
 const l=await db.crm_Leads.create({data:{id,v:0,team_id:a.teamId,assigned_to:data.uid,createdBy:a.userId,updatedBy:a.userId,firstName:data.firstName,lastName:data.lastName,company:data.company,jobTitle:data.jobTitle,email:data.email??null,phone:data.phone??null,accountsIDs:data.account??null,status:"NEW",type:"MANUAL",lead_source:"Pool review",opt_out:true,opt_in_boolean:false,double_opt_in_boolean:false,documentsIDs:[],additional_emails:[]}});
 await mapLead(db,p.id,l.id);return l;
}
export async function assignCandidates(a:MailboxActor,id:unknown,x:Record<string,unknown>){
 keys(x,["assignments"]);if(!Array.isArray(x.assignments)||x.assignments.length<1||x.assignments.length>20)return problem(400,"Invalid assignment batch");
 return poolTxn(a,id,async(db,p,store)=>{
  // Cross-store identity reconciliation is separate; never create primary leads from separate-CRM candidate IDs.
  if(store.name!=="primary")return problem(409,"Separate CRM candidate conversion requires verified store reconciliation");
  const quota=await checkTeamQuota(a.teamId,"LEADS");if(!quota.allowed)return problem(403,"Lead quota reached");
  const limit=await getTeamQuotaLimit(a.teamId,"LEADS");
  const created=[],seen=new Set<string>();await poolTouch(db,a,p);
  for(const input of x.assignments as unknown[]){if(!input||typeof input!=="object"||Array.isArray(input))return problem(400,"Invalid assignment");const item=input as Record<string,unknown>;keys(item,["candidateId","userId"]);
   const uid=projectId(item.userId);if(!a.isAdmin&&uid!==a.userId)return problem(403,"Assignment requires manager");await localMember(a,uid);const c=await candidateAccess(db,a,p,item.candidateId);if(seen.has(c.id))return problem(400,"Duplicate candidate");seen.add(c.id);
   if(c.accountsIDs){const ac=await localAccount(db,a,c.accountsIDs);if(uid!==a.userId&&uid!==ac.assigned_to&&uid!==ac.createdBy)return problem(409,"Assignee requires account access");}
   const contacts=await db.crm_Contact_Candidates.findMany({where:{leadCandidate:c.id,OR:[{status:{not:"REJECTED"}},{status:null},{status:{isSet:false}}]},take:21});if(!contacts.length||contacts.length>20)return problem(409,"Candidate contacts require review");
   if(created.length+contacts.length>100)return problem(409,"Batch limit");
   for(const contact of contacts){
    const existing=await db.crm_Contact_Candidate_Leads.findMany({where:{candidate:contact.id},take:2});const leadId=stable("pool-candidate-lead",p.id,contact.id);
    if(existing.length&& (existing.length!==1||existing[0].lead!==leadId))return problem(409,"Existing conversion requires review");
    if(limit!==-1&&!await db.crm_Leads.findFirst({where:{id:leadId,team_id:a.teamId},select:{id:true}})&&await db.crm_Leads.count({where:{team_id:a.teamId}})>=limit)return problem(403,"Lead quota reached");
    const l=await newLead(db,a,p,leadId,{firstName:"",lastName:plain(contact.fullName,128)||plain(c.companyName,128)||"Contact",company:plain(c.companyName,255),jobTitle:plain(contact.title,128),email:canonicalEmail(contact.email),phone:plain(contact.phone,40),account:c.accountsIDs,uid});
    if(!existing.length)await db.crm_Contact_Candidate_Leads.create({data:{id:stable("pool-candidate-map",p.id,contact.id),candidate:contact.id,lead:l.id,v:0}});created.push(l.id);
   }await db.crm_Lead_Candidates.update({where:{id:c.id,pool:p.id},data:{status:"CONVERTED"}});
  }await poolAudit(db,a,p.id,"LEAD_POOL_CANDIDATES_CONVERTED");return {success:true,results:created};
 });
}
export async function manualResources(a:MailboxActor){
 const accounts=(await browserList(a,"accounts")).filter(r=>canonicalEmail(r.email)).map(r=>({id:r.id,name:r.name,email:r.email}));
 const contacts=(await browserList(a,"contacts")).filter(r=>canonicalEmail(r.email)).map(r=>({id:r.id,first_name:r.first_name,last_name:r.last_name,email:r.email,assigned_accounts:r.assigned_accounts}));return {accounts,contacts};
}
export async function manualPool(a:MailboxActor,x:Record<string,unknown>){
 keys(x,["name","accounts","contacts","existingPoolId"]);const ac=ids(x.accounts??[],50),cs=ids(x.contacts??[],50);if(!ac.length&&!cs.length)return problem(400,"Select records");if(ac.length+cs.length>50)return problem(400,"List size limit");
 const quota=await checkTeamQuota(a.teamId,"LEADS");if(!quota.allowed)return problem(403,"Lead quota reached");const limit=await getTeamQuotaLimit(a.teamId,"LEADS");
 const existing=x.existingPoolId?await findPool(a,x.existingPoolId,true):null;if(existing&&existing.store.name!=="primary")return problem(409,"Separate CRM pool requires store reconciliation");
 const result=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const p=existing?await poolAccess(db,a,existing.pool.id,true):await createPoolTx(db,a,text(x.name,255),"Manual list");
 await poolTouch(db,a,p);
 if(limit!==-1&&await db.crm_Leads.count({where:{team_id:a.teamId}})+ac.length+cs.length>limit)return problem(403,"Lead quota reached");
 for(const id of ac){const c=await localAccount(db,a,id);await newLead(db,a,p,stable("manual-pool-account",p.id,id),{firstName:"",lastName:plain(c.name,128)||"Account",company:plain(c.name,255),email:canonicalEmail(c.email),phone:plain(c.office_phone,40),account:c.id,uid:a.userId});}
 for(const id of cs){const c=await db.crm_Contacts.findFirst({where:{id,...contactMutationScope(a)}});if(!c)return problem(404,"Contact unavailable");if(c.account&&c.accountsIDs&&c.account!==c.accountsIDs)return problem(409,"Contact relationship mismatch");const aid=c.accountsIDs||c.account||null,account=aid?await localAccount(db,a,aid):null;
 await newLead(db,a,p,stable("manual-pool-contact",p.id,id),{firstName:plain(c.first_name,128),lastName:plain(c.last_name,128)||"Contact",company:account?plain(account.name,255):undefined,email:canonicalEmail(c.email),phone:plain(c.mobile_phone||c.office_phone,40),jobTitle:plain(c.position,128),account:aid,uid:a.userId});}
 await poolAudit(db,a,p.id,"LEAD_POOL_MANUAL_LIST_UPDATED");return p.id;});return {...await poolDetail(a,result),candidatesCount:ac.length,contactsCount:cs.length};
}
export async function mergePools(a:MailboxActor,x:Record<string,unknown>){
 keys(x,["sourcePoolIds","name","deleteOriginals"]);const sources=ids(x.sourcePoolIds,10);if(sources.length<2)return problem(400,"Select at least two lists");if(x.deleteOriginals===true)return problem(409,"Merge does not destroy original pools");
 const matches=await Promise.all(sources.map(id=>findPool(a,id,true)));if(matches.some(m=>m.store.name!=="primary"))return problem(409,"Separate CRM pool merge requires store reconciliation");
 const id=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const linked=new Set<string>();
 for(const pid of sources){const p=await poolAccess(db,a,pid,true);if(await db.crm_Lead_Candidates.count({where:{pool:p.id,...activeCandidate}})||await db.crm_Lead_Gen_Jobs.count({where:{pool:p.id}}))return problem(409,"Candidate/job merge requires retention review");
 const members=await db.crm_Lead_Pools_Leads.findMany({where:{pool:p.id},take:201});if(members.length>200)return problem(409,"Merge limit");for(const m of members){const l=await localLead(db,a,m.lead);linked.add(l.id);}await poolTouch(db,a,p);}
 if(linked.size>200)return problem(409,"Merge limit");const p=await createPoolTx(db,a,text(x.name,255),"Merged lead references; originals retained");for(const lid of Array.from(linked))await mapLead(db,p.id,lid);await poolAudit(db,a,p.id,"LEAD_POOL_MERGED_REFERENCES");return p.id;
 });return {success:true,pool:await poolDetail(a,id)};
}
