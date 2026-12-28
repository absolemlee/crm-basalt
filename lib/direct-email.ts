import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prismadb } from "@/lib/prisma";
import { canonicalEmail } from "@/lib/session-policy";
import { contactMutationScope,isObjectId,leadScope } from "@/lib/tenant-policy";
import { confirmActor,problem,type DB } from "@/lib/campaign-policy";
import type { MailboxActor } from "@/lib/mailbox-sync";
import { sanitizeHtml } from "@/lib/sanitize-html";

const hash=(data:string)=>createHash("sha256").update(data).digest("hex");
const suppressed=["bounced","complained","unsubscribed","invalid","blocked"];
const blocked=new Set(["UNSUBSCRIBED","CLOSED"]);
const simpleEmail=(v:unknown)=>{const e=canonicalEmail(v);return e&&/^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(e)?e:null;};
const accountScope=(a:MailboxActor):Prisma.crm_AccountsWhereInput=>({team_id:a.teamId,...(a.isAdmin?{}:{OR:[{assigned_to:a.userId},{createdBy:a.userId}]})});
export type DirectRequest={to:string;subject:string;text:string;html?:string;leadId?:string;contactId?:string;accountId?:string;requestId?:string};
type Target={leadId?:string;contactId?:string;accountId?:string;to:string};
export function parseDirectEmail(b:any):DirectRequest{
    const to=simpleEmail(b?.to);
    if(!to||typeof b.subject!=="string"||!b.subject.trim()||b.subject.length>200||/[\r\n]/.test(b.subject)||typeof b.text!=="string"||!b.text.trim()||b.text.length>50000)return problem(400,"Valid single recipient, subject and message required");
    if(b.trackClicks||b.trackOpens||b.test||b.from||b.replyTo||b.cc||b.bcc||b.attachments)return problem(409,"Tracking, test delivery, sender overrides and attachments require verified review");
    for(const id of [b.leadId,b.contactId,b.accountId])if(id!=null&&!isObjectId(id))return problem(400,"Invalid recipient record");
    if(b.requestId!==undefined&&(typeof b.requestId!=="string"||!(/^[0-9a-f-]{36}$/i.test(b.requestId))))return problem(400,"Invalid delivery request ID");
    const html=b.isHtml?sanitizeHtml(b.text):undefined;
    return {to,subject:b.subject.trim(),text:html?html.replace(/<[^>]*>/g," "):b.text,html,leadId:b.leadId||undefined,contactId:b.contactId||undefined,accountId:b.accountId||undefined,requestId:b.requestId};
}
async function resolveTarget(db:DB,a:MailboxActor,r:DirectRequest):Promise<Target>{
    await confirmActor(db,a);
    let lead=r.leadId?await db.crm_Leads.findFirst({where:{id:r.leadId,...leadScope(a)}}):null;
    let contact=r.contactId?await db.crm_Contacts.findFirst({where:{id:r.contactId,...contactMutationScope(a)}}):null;
    let account=r.accountId?await db.crm_Accounts.findFirst({where:{id:r.accountId,...accountScope(a)}}):null;
    if((r.leadId&&!lead)||(r.contactId&&!contact)||(r.accountId&&!account))return problem(403,"Recipient record unavailable");
    if(!lead&&!contact&&!account){
        const [ls,cs,acs]=await Promise.all([
            db.crm_Leads.findMany({where:{...leadScope(a),email:{equals:r.to,mode:"insensitive"}},take:2}),
            db.crm_Contacts.findMany({where:{...contactMutationScope(a),email:{equals:r.to,mode:"insensitive"}},take:2}),
            db.crm_Accounts.findMany({where:{...accountScope(a),email:{equals:r.to,mode:"insensitive"}},take:2})
        ]);
        if(ls.length>1||cs.length>1||acs.length>1)return problem(409,"Ambiguous recipient; choose a CRM record");
        // One lead and its explicitly tagged contact can refer to the same person.
        if(ls.length&&cs.length&&!cs[0].tags.includes("leadId:"+ls[0].id))return problem(409,"Ambiguous recipient; choose a CRM record");
        lead=ls[0]||null;contact=cs[0]||null;
        if(!lead&&!contact)account=acs[0]||null;
        if(!lead&&!contact&&!account)return problem(403,"Recipient must match an authorized CRM record");
    }
    if((lead&&simpleEmail(lead.email)!==r.to)||(contact&&simpleEmail(contact.email)!==r.to)||(!lead&&!contact&&account&&simpleEmail(account.email)!==r.to))return problem(403,"Recipient address does not match record");
    if(lead&&contact&&!contact.tags.includes("leadId:"+lead.id))return problem(409,"Recipient links require review");
    const links=Array.from(new Set([lead?.accountsIDs,contact?.accountsIDs,account?.id].filter(Boolean) as string[]));
    if(links.length>1)return problem(409,"Recipient account links disagree");
    if(links.length&&!await db.crm_Accounts.findFirst({where:{id:links[0],...accountScope(a)},select:{id:true}}))return problem(403,"Recipient account unavailable");
    if(account&&(lead||contact)&&!lead?.accountsIDs&&!contact?.accountsIDs)return problem(403,"Account is not linked to recipient");
    if(lead&&(lead.opt_out||lead.status==="ARCHIVED"||blocked.has(lead.outreach_status||"")||suppressed.includes((lead.email_status||"").toLowerCase()))||
        contact&&(contact.opt_out||contact.email_unsubscribed||!contact.status||suppressed.includes((contact.email_status||"").toLowerCase())))return problem(409,"Recipient has opted out or is unavailable");
    const [ls,cs]=await Promise.all([
        db.crm_Leads.count({where:{team_id:a.teamId,email:{equals:r.to,mode:"insensitive"},OR:[{opt_out:true},{outreach_status:"UNSUBSCRIBED"},{email_status:{in:suppressed}}]}}),
        db.crm_Contacts.count({where:{team_id:a.teamId,email:{equals:r.to,mode:"insensitive"},OR:[{opt_out:true},{email_unsubscribed:true},{email_status:{in:suppressed}}]}})
    ]);
    if(ls||cs)return problem(409,"Recipient suppressed in this tenant");
    return {to:r.to,leadId:lead?.id,contactId:contact?.id,accountId:links[0]};
}
type Deps={quota:(a:MailboxActor)=>Promise<boolean>;transport:(a:MailboxActor,r:DirectRequest)=>Promise<string|null>;record:(a:MailboxActor)=>Promise<void>};
const defaults:Deps={
    quota:async a=>(await(await import("@/lib/usage-quota")).checkUsageQuota(a.teamId,a.userId,"email")).allowed,
    transport:async(a,r)=>(await import("@/lib/email/team-mailer")).sendTeamEmail(a.teamId,{to:r.to,subject:r.subject,text:r.text,html:r.html,senderId:a.userId},"GENERAL"),
    record:async a=>(await import("@/lib/usage-quota")).recordUsage(a.teamId,a.userId,"email")
};
export async function deliverDirectEmail(a:MailboxActor,r:DirectRequest,deps:Deps=defaults){
    const target=await resolveTarget(prismadb,a,r);
    const digest=hash(JSON.stringify([target,r.subject,r.text,r.html||""]));
    const key=hash(JSON.stringify([a.teamId,a.userId,r.requestId||digest]));
    const existing=await prismadb.directEmailAttempt.findUnique({where:{key}});
    if(existing)return {status:existing.status==="SENT"&&existing.contentHash===digest?"sent":"review",replayed:true};
    if(!await deps.quota(a))return problem(429,"Email quota exceeded");
    try{
        await prismadb.$transaction(async(db:DB)=>{
            const current=await resolveTarget(db,a,r);
            if(JSON.stringify(current)!==JSON.stringify(target))return problem(409,"Recipient changed");
            await db.directEmailAttempt.create({data:{key,teamId:a.teamId,userId:a.userId,leadId:target.leadId,contactId:target.contactId,accountId:target.accountId,recipientHash:hash(r.to),contentHash:digest}});
        });
    }catch(e:any){if(e?.code==="P2002"||e?.code==="P2034")return {status:"review",replayed:true};throw e;}
    try{
        const current=await resolveTarget(prismadb,a,r);
        if(JSON.stringify(current)!==JSON.stringify(target))throw new Error("Recipient changed");
        const receipt=(await deps.transport(a,r))?.replace(/[<>]/g,"").trim();
        if(!receipt||receipt.length>2048)throw new Error("Delivery receipt unavailable");
        await prismadb.$transaction(async(db:DB)=>{
            const final=await resolveTarget(db,a,r);
            if(JSON.stringify(final)!==JSON.stringify(target))throw new Error("Recipient changed");
            const result=await db.directEmailAttempt.updateMany({where:{key,teamId:a.teamId,userId:a.userId,status:"CLAIMED"},data:{status:"SENT",messageId:receipt}});
            if(result.count!==1)throw new Error("Delivery claim changed");
            await db.crm_Lead_Activities.create({data:{lead:target.leadId,contact:target.contactId,user:a.userId,type:"EMAIL",direction:"OUTBOUND",channel:"EMAIL",subject:r.subject,body:r.text,metadata:{messageId:receipt,recipientEmail:r.to,accountId:target.accountId,deliveryKey:key}}});
            await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,action:"DIRECT_EMAIL_SENT",resource:target.leadId||target.contactId||target.accountId||"email"}});
        });
        await deps.record(a).catch(()=>{});
        return {status:"sent",replayed:false};
    }catch{
        await prismadb.directEmailAttempt.updateMany({where:{key,teamId:a.teamId,userId:a.userId,status:"CLAIMED"},data:{status:"REVIEW_REQUIRED"}});
        return {status:"review",replayed:false};
    }
}
