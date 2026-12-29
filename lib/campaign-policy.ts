import { Prisma, OutreachChannelType, OutreachCampaignStatus } from "@prisma/client";
import { prismadb } from "@/lib/prisma";
import { mailboxBrowserActor, mailboxOrigin } from "@/lib/mailbox-connection";
import { resolveMailboxActor, type MailboxActor } from "@/lib/mailbox-sync";
import { isObjectId, leadScope, contactMutationScope } from "@/lib/tenant-policy";
import { canonicalEmail } from "@/lib/session-policy";
import { NextResponse } from "next/server";

export type DB = Prisma.TransactionClient;
export class CampaignError extends Error { constructor(public status:number,message:string){super(message);} }
export const problem=(status:number,message:string):never=>{throw new CampaignError(status,message)};
export const campaignError=(e:unknown)=>e instanceof CampaignError ? NextResponse.json({message:e.message},{status:e.status}):NextResponse.json({message:"Campaign unavailable"},{status:503});
export async function browserCampaignActor(req:Request,mutation=true) {
    const actor=await mailboxBrowserActor();
    if(!actor) return problem(401,"Unauthorized");
    const origin=req.headers.get("origin");
    if(mutation&&(req.headers.get("sec-fetch-site")==="cross-site"||(origin&&origin!==mailboxOrigin())))return problem(403,"Cross-origin campaign change denied");
    return actor;
}
export async function campaignBody(req:Request){
    const raw=await req.text();
    if(raw.length>512*1024)return problem(413,"Request too large");
    try {const b=JSON.parse(raw);if(!b||typeof b!=="object"||Array.isArray(b))return problem(400,"Invalid campaign");return b;}
    catch(e){if(e instanceof CampaignError)throw e;return problem(400,"Invalid campaign");}
}
export const campaignScope=(a:MailboxActor,write=false):Prisma.crm_Outreach_CampaignsWhereInput=>({
    team_id:a.teamId,...(a.isAdmin?{}:write?{user:a.userId}:{OR:[{user:a.userId},{assigned_users:{has:a.userId}}]})
});
export async function confirmActor(db:DB,a:MailboxActor){
    const current=await resolveMailboxActor(a.userId,db);
    if(!current||current.teamId!==a.teamId||current.version!==a.version||current.isAdmin!==a.isAdmin) return problem(401,"Campaign authorization changed");
}
export const campaignId=(id:unknown)=>isObjectId(id)?id:problem(400,"Invalid campaign ID");
export function manifest(value:unknown):string[]{
    if(!Array.isArray(value)||value.length>1000||!value.every(isObjectId))return problem(400,"Select up to 1000 persisted CRM leads");
    return Array.from(new Set<string>(value.map(v=>v.toLowerCase())));
}
export function channels(value:unknown):OutreachChannelType[]{
    if(!Array.isArray(value)||!value.length||value.length>4||!value.every(v=>["EMAIL","SMS","PHONE","LINKEDIN"].includes(v)))return problem(400,"Invalid campaign channels");
    return Array.from(new Set<OutreachChannelType>(value));
}
const poolScope=(a:MailboxActor):Prisma.crm_Lead_PoolsWhereInput=>({team_id:a.teamId,status:"ACTIVE",...(a.isAdmin?{}:{OR:[{user:a.userId},{assigned_members:{has:a.userId}}]})});
const boardScope=(a:MailboxActor):Prisma.BoardsWhereInput=>({team_id:a.teamId,...(a.isAdmin?{}:{OR:[{user:a.userId},{createdBy:a.userId},{sharedWith:{has:a.userId}},{project_members:{some:{user:a.userId}}}]})});
export async function validateLinks(db:DB,a:MailboxActor,ids:string[],pool:unknown,project:unknown,brand:unknown,active:boolean,ch:OutreachChannelType[]){
    if((pool!=null&&!isObjectId(pool))||(project!=null&&!isObjectId(project))||(brand!=null&&!isObjectId(brand)))return problem(400,"Invalid campaign relationship");
    if(pool&&!await db.crm_Lead_Pools.findFirst({where:{id:pool as string,...poolScope(a)},select:{id:true}}))return problem(403,"Pool unavailable");
    const board=project?await db.boards.findFirst({where:{id:project as string,...boardScope(a)},select:{id:true,require_approval:true}}):null;
    if(project&&!board)return problem(403,"Project unavailable");
    if(brand&&!await db.teamBrandIdentity.findFirst({where:{id:brand as string,team_id:a.teamId},select:{id:true}}))return problem(403,"Brand unavailable");
    const leads=await db.crm_Leads.findMany({where:{id:{in:ids},...leadScope(a)},select:{id:true,email:true,accountsIDs:true}});
    if(leads.length!==ids.length)return problem(403,"One or more leads unavailable");
    const accounts=Array.from(new Set(leads.map(l=>l.accountsIDs).filter(isObjectId)));
    if(leads.some(l=>l.accountsIDs&&!isObjectId(l.accountsIDs))||await db.crm_Accounts.count({where:{id:{in:accounts},team_id:a.teamId}})!==accounts.length)return problem(403,"Lead account unavailable");
    if(pool&&ids.length){
        const linked=await db.crm_Lead_Pools_Leads.findMany({where:{pool:pool as string,lead:{in:ids},assigned_pool:{is:poolScope(a)}},select:{lead:true}});
        if(new Set(linked.map(l=>l.lead)).size!==ids.length)return problem(403,"Lead not in authorized pool");
    }
    if(active&&ch.some(c=>c!=="EMAIL"))return problem(409,"Other delivery channels require independent security validation");
    if(active&&(!ids.length||leads.some(l=>!canonicalEmail(l.email))))return problem(409,"An active email campaign requires stored primary-email leads");
    return {board,leads};
}

export async function getManaged(db:DB,a:MailboxActor,id:string){
    await confirmActor(db,a);
    const c=await db.crm_Outreach_Campaigns.findFirst({where:{id,...campaignScope(a,true)}});
    if(!c)return problem(404,"Campaign not found");
    return c;
}
export async function validateActivation(db:DB,a:MailboxActor,c:Awaited<ReturnType<typeof getManaged>>,approved=false){
    if(!c.manifest_locked)return problem(409,"Review and lock the legacy recipient manifest before activation");
    if(!c.user)return problem(409,"Campaign owner unavailable");
    const owner=await resolveMailboxActor(c.user,db);
    if(!owner||owner.teamId!==a.teamId)return problem(409,"Campaign owner unavailable");
    const {board}=await validateLinks(db,owner,c.manifest_lead_ids,c.pool,c.project,null,true,c.channels);
    if(board?.require_approval&&!approved&&!a.isAdmin&&c.status!=="PAUSED")return problem(409,"Project requires manager approval");
}
export async function auditCampaign(db:DB,a:MailboxActor,id:string,action:string){
    await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id,action}});
}
export function safeString(v:unknown,max:number):string|null|undefined{
    if(v===undefined)return undefined;if(v===null)return null;if(typeof v!=="string"||v.length>max)return problem(400,"Invalid campaign text");return v;
}
export function safeJson(v:unknown):Prisma.InputJsonValue|undefined{
    if(v===undefined||v===null)return undefined;
    if(typeof v!=="object"||JSON.stringify(v).length>65536)return problem(400,"Invalid campaign settings");return v as Prisma.InputJsonValue;
}
export async function syncDraftManifest(db:DB,a:MailboxActor,campaign:string,ids:string[],ch:OutreachChannelType[]){
    const items=await db.crm_Outreach_Items.findMany({where:{campaign},select:{id:true,status:true,message_id:true,sentAt:true,repliedAt:true,unsubscribed_at:true}});
    if(items.some(i=>i.status!=="PENDING"||i.message_id||i.sentAt||i.repliedAt||i.unsubscribed_at)||
        await db.outboundDeliveryAttempt.count({where:{campaignId:campaign}}))return problem(409,"Delivery history retained; create a new campaign");
    // Only untouched draft planning rows, never actual delivery history.
    await db.crm_Outreach_Items.deleteMany({where:{campaign,status:"PENDING",assigned_campaign:{is:campaignScope(a,true)}}});
    if(ids.length)await db.crm_Outreach_Items.createMany({data:ids.flatMap(lead=>ch.map(channel=>({campaign,lead,channel,status:"PENDING" as const})))});
}
export async function safeCampaignView(db:DB,a:MailboxActor,c:Prisma.crm_Outreach_CampaignsGetPayload<{}>){
    const [user,pool,project,items]=await Promise.all([
        c.user?db.users.findFirst({where:{id:c.user,team_id:a.teamId},select:{id:true,name:true,email:true,avatar:true}}):null,
        c.pool?db.crm_Lead_Pools.findFirst({where:{id:c.pool,...poolScope(a)},select:{id:true,name:true,icpConfig:true}}):null,
        c.project?db.boards.findFirst({where:{id:c.project,...boardScope(a)},select:{id:true,title:true}}):null,
        db.crm_Outreach_Items.findMany({where:{campaign:c.id},select:{id:true,status:true,channel:true,auto_reply_count:true,lead:true,account_id:true,contact_id:true}}),
    ]);
    const leadIds=items.map(i=>i.lead).filter(isObjectId),accounts=items.map(i=>i.account_id).filter(isObjectId),contacts=items.map(i=>i.contact_id).filter(isObjectId);
    const [ls,accts,cs,members,docs]=await Promise.all([
        db.crm_Leads.findMany({where:{id:{in:leadIds},...leadScope(a)},select:{id:true}}),
        db.crm_Accounts.findMany({where:{id:{in:accounts},team_id:a.teamId},select:{id:true}}),
        db.crm_Contacts.findMany({where:{id:{in:contacts},...contactMutationScope(a)},select:{id:true}}),
        db.users.findMany({where:{id:{in:c.assigned_users||[]},team_id:a.teamId},select:{id:true}}),
        db.documents.findMany({where:{id:{in:c.document_ids||[]},team_id:a.teamId,...(a.isAdmin?{}:{OR:[{createdBy:a.userId},{created_by_user:a.userId},{assigned_user:a.userId}]})},select:{id:true}}),
    ]);
    const l=new Set(ls.map(x=>x.id)),ac=new Set(accts.map(x=>x.id)),co=new Set(cs.map(x=>x.id));
    const visible=items.filter(i=>(i.lead?l.has(i.lead):true)&&(i.account_id?ac.has(i.account_id):true)&&(i.contact_id?co.has(i.contact_id):true)&&(!c.manifest_locked||!!i.lead&&c.manifest_lead_ids.includes(i.lead)));
    return {...c,user:user?.id??null,pool:pool?.id??null,project:project?.id??null,manifest_lead_ids:(c.manifest_lead_ids||[]).filter(id=>l.has(id)),assigned_users:members.map(m=>m.id),document_ids:docs.map(d=>d.id),
        assigned_user:user,assigned_pool:pool,assigned_project:project,outreach_items:visible};
}
