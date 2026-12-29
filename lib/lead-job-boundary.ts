import {prismadb} from "@/lib/prisma";
import {problem,confirmActor,type DB} from "@/lib/campaign-policy";
import {projectId} from "@/lib/project-boundary";
import {findPool,poolScope,poolAccess,poolTxn,poolTouch,poolAudit,stores} from "@/lib/pool-store";
import {resolveMailboxActor,type MailboxActor} from "@/lib/mailbox-sync";
import {plain} from "@/lib/brand-boundary";
import {isObjectId,leadScope} from "@/lib/tenant-policy";
import {canonicalEmail} from "@/lib/session-policy";
import type {crm_Lead_Gen_Jobs,crm_Lead_Pools} from "@prisma/client";
async function jobActor(a:MailboxActor,j:crm_Lead_Gen_Jobs){if(!j.user)return problem(404,"Job unavailable");const u=await resolveMailboxActor(j.user);if(!u||u.teamId!==a.teamId)return problem(404,"Job unavailable");}
const jobView=(j:crm_Lead_Gen_Jobs,p:crm_Lead_Pools)=>({id:j.id,status:j.status,startedAt:j.startedAt,finishedAt:j.finishedAt,counters:{},logs:[],poolId:p.id,poolName:plain(p.name,255),executionAvailable:false});
async function getJob(a:MailboxActor,id:unknown,write=false){
 const jid=projectId(id),matches=[];
 for(const s of stores()){
  const jobs:crm_Lead_Gen_Jobs[]=await s.db.crm_Lead_Gen_Jobs.findMany({where:{id:jid},take:1});
  for(const j of jobs){try{const found=await findPool(a,j.pool,write);if(found.store.name!==s.name)continue;await jobActor(a,j);if(write&&!a.isAdmin&&j.user!==a.userId)continue;matches.push({store:s,job:j,pool:found.pool});}catch{}}
 }
 if(matches.length!==1)return problem(404,"Job unavailable");return matches[0];
}
export async function jobs(a:MailboxActor){
 const result=[];for(const s of stores()){
 const pools:crm_Lead_Pools[]=await s.db.crm_Lead_Pools.findMany({where:poolScope(a),take:100});
 for(const p of pools){try{const found=await findPool(a,p.id);if(found.store.name!==s.name)continue;
 const rows:crm_Lead_Gen_Jobs[]=await s.db.crm_Lead_Gen_Jobs.findMany({where:{pool:p.id},take:20,orderBy:{startedAt:"desc"}});
 for(const j of rows){try{await jobActor(a,j);result.push(jobView(j,p));}catch{}}
 }catch{}}
 }await confirmActor(prismadb,a);return {jobs:result.sort((x,y)=>(y.startedAt?.getTime()??0)-(x.startedAt?.getTime()??0)).slice(0,100),executionAvailable:false};
}
export async function jobStatus(a:MailboxActor,id:unknown){
 const {store,job,pool}=await getJob(a,id);await confirmActor(prismadb,a);await poolAccess(store.db,a,pool.id);
 return {job:jobView(job,pool),pool:{id:pool.id,name:plain(pool.name,255)},sourceEventsCount:0,candidatesCount:0,executionAvailable:false,notice:"Legacy job data withheld; external execution requires verified authorization."};
}
export async function controlJob(a:MailboxActor,id:unknown,x:Record<string,unknown>){
 if(Object.keys(x).some(k=>k!=="action")||!["stop","pause","resume"].includes(String(x.action)))return problem(400,"Invalid action");
 const {store,job,pool}=await getJob(a,id,true);
 if(x.action==="resume")return problem(409,"External lead generation requires verified execution");
 return poolTxn(a,pool.id,async(db,p,s)=>{
 if(s.name!==store.name)return problem(409,"Job store changed");
 const current=await db.crm_Lead_Gen_Jobs.findFirst({where:{id:job.id,pool:p.id,user:job.user}});if(!current)return problem(404,"Job unavailable");await jobActor(a,current);
 const next=x.action==="pause"?"PAUSED":"STOPPED";
 if(current.status===next)return {success:true,jobId:job.id,action:x.action,newStatus:next};
 if(x.action==="pause"?current.status!=="RUNNING":!["RUNNING","PAUSED","QUEUED"].includes(current.status??""))return problem(409,"Job state changed");
 await poolTouch(db,a,p);
 const n=await db.crm_Lead_Gen_Jobs.updateMany({where:{id:job.id,pool:p.id,user:job.user,status:current.status},data:{status:next,...(next==="STOPPED"?{finishedAt:new Date()}: {})}});
 if(n.count!==1)return problem(409,"Job changed");await poolAudit(db,a,p.id,next==="STOPPED"?"LEAD_JOB_STOPPED":"LEAD_JOB_PAUSED");return {success:true,jobId:job.id,action:x.action,newStatus:next};
 });
}
export async function eligibility(a:MailboxActor,x:Record<string,unknown>){
 if(Object.keys(x).some(k=>k!=="leadIds")||!Array.isArray(x.leadIds)||!x.leadIds.length||x.leadIds.length>100||!x.leadIds.every(isObjectId))return problem(400,"Select up to 100 leads");
 const ids=Array.from(new Set<string>(x.leadIds)),rows=await prismadb.crm_Leads.findMany({where:{AND:[leadScope(a),{id:{in:ids}}]},select:{id:true,email:true,phone:true,opt_out:true,accountsIDs:true,project:true,assigned_to:true,status:true}});
 const perLead=[];
 for(const r of rows){if(r.status==="ARCHIVED"||r.opt_out!==false)continue;
  if(r.assigned_to){const u=await resolveMailboxActor(r.assigned_to);if(!u||u.teamId!==a.teamId)continue;}
  if(r.accountsIDs&&!await prismadb.crm_Accounts.findFirst({where:{id:r.accountsIDs,team_id:a.teamId,...(a.isAdmin?{}:{OR:[{assigned_to:a.userId},{createdBy:a.userId}]})},select:{id:true}}))continue;
  if(r.project){const {boardAccess}=await import("@/lib/project-boundary");try{await boardAccess(prismadb,a,r.project);}catch{continue;}}
  perLead.push({id:r.id,hasEmail:!!canonicalEmail(r.email),hasPhone:typeof r.phone==="string"&&r.phone.trim().length>0});
 }
 await confirmActor(prismadb,a);return {counts:{total:perLead.length,emailsPresent:perLead.filter(r=>r.hasEmail).length,phonesPresent:perLead.filter(r=>r.hasPhone).length},perLead,notice:"Contact presence only; delivery requires separate consent verification"};
}
