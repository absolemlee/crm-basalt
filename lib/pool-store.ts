import {prismadb} from "@/lib/prisma";
import {prismadbCrm} from "@/lib/prisma-crm";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {resolveMailboxActor,type MailboxActor} from "@/lib/mailbox-sync";
import {projectId} from "@/lib/project-boundary";
import type {crm_Lead_Pools} from "@prisma/client";
type Store={name:"primary"|"crm";db:any};
const primary:Store={name:"primary",db:prismadb};
function distinct(){try{const base=new URL(process.env.DATABASE_URL||""),crm=new URL(process.env.CRM_DATABASE_URL||base.toString());if(!process.env.CRM_DATABASE_URL&&!base.pathname.replace("/",""))crm.pathname="/"+(process.env.PRISMA_DB_NAME||"BasaltCRM");return base.toString()!==crm.toString();}catch{return Boolean(process.env.CRM_DATABASE_URL&&process.env.CRM_DATABASE_URL!==process.env.DATABASE_URL);}}
export const stores=():Store[]=>distinct()?[primary,{name:"crm",db:prismadbCrm}]:[primary];
export const poolScope=(a:MailboxActor,write=false)=>({team_id:a.teamId,status:"ACTIVE",...(a.isAdmin?{}:write?{user:a.userId}:{OR:[{user:a.userId},{assigned_members:{has:a.userId}}]})});
export async function poolAccess(db:DB,a:MailboxActor,id:unknown,write=false){
 const p=await db.crm_Lead_Pools.findFirst({where:{id:projectId(id),...poolScope(a,write)}});if(!p)return problem(404,"Pool unavailable");
 const owner=await resolveMailboxActor(p.user);if(!owner||owner.teamId!==a.teamId)return problem(404,"Pool owner unavailable");return p;
}
export async function findPool(a:MailboxActor,id:unknown,write=false){
 const pid=projectId(id),matches=[];for(const s of stores()){const p=await s.db.crm_Lead_Pools.findFirst({where:{id:pid,team_id:a.teamId}});if(p)matches.push(s);}
 if(matches.length!==1)return problem(matches.length?409:404,"Pool unavailable or requires review");const store=matches[0],pool=await poolAccess(store.db,a,pid,write);return {store,pool};
}
export async function poolTxn<T>(a:MailboxActor,id:unknown,fn:(db:DB,p:crm_Lead_Pools,store:Store)=>Promise<T>){
 const {store,pool}=await findPool(a,id,true);return store.db.$transaction(async(db:DB)=>{await confirmActor(store.name==="primary"?db:prismadb,a);const p=await poolAccess(db,a,pool.id,true);return fn(db,p,store);}) as Promise<T>;
}
export async function poolTouch(db:DB,a:MailboxActor,p:crm_Lead_Pools,data:Record<string,unknown>={}){
 const n=await db.crm_Lead_Pools.updateMany({where:{id:p.id,...poolScope(a,true),updatedAt:p.updatedAt},data:{...data,updatedAt:new Date()}});if(n.count!==1)return problem(409,"Pool changed");
}
export async function poolAudit(db:DB,a:MailboxActor,id:string,action:string){return db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id,action}});}
