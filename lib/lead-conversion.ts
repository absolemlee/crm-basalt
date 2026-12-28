import { conversionId as stableId } from "@/lib/lead-identity";
import { Prisma, PipelineStage } from "@prisma/client";
import { prismadb } from "@/lib/prisma";
import { resolveMailboxActor, type MailboxActor } from "@/lib/mailbox-sync";
import { contactMutationScope, isObjectId, leadScope } from "@/lib/tenant-policy";
import { canonicalEmail } from "@/lib/session-policy";
import { problem, confirmActor, type DB } from "@/lib/campaign-policy";

const accountScope=(actor:MailboxActor):Prisma.crm_AccountsWhereInput=>({team_id:actor.teamId,...(actor.isAdmin?{}:{OR:[{assigned_to:actor.userId},{createdBy:actor.userId}]})});
const projectScope=(actor:MailboxActor):Prisma.BoardsWhereInput=>({team_id:actor.teamId,...(actor.isAdmin?{}:{OR:[{user:actor.userId},{createdBy:actor.userId},{sharedWith:{has:actor.userId}},{project_members:{some:{user:actor.userId}}}]})});
export const stages=new Set<string>(Object.values(PipelineStage));

export function scalarAccount(value:unknown):string|null|undefined {
    if(value===undefined)return undefined;
    if(value===null||value==="")return null;
    if(Array.isArray(value)){
        if(value.length===0)return null;
        if(value.length!==1)return problem(400,"A lead may link to only one account");
        value=value[0];
    }
    if(!isObjectId(value))return problem(400,"Invalid account ID");
    return value;
}
export async function authorizedLead(db:DB,actor:MailboxActor,id:unknown){
    await confirmActor(db,actor);
    if(!isObjectId(id))return problem(400,"Invalid lead ID");
    const lead=await db.crm_Leads.findFirst({where:{id,...leadScope(actor)}});
    if(!lead)return problem(404,"Lead not found");
    return lead;
}
export async function validateLeadLinks(db:DB,actor:MailboxActor,assignment:unknown,account:unknown,project:unknown) {
    if(!isObjectId(assignment)||(!actor.isAdmin&&assignment!==actor.userId))return problem(403,"Lead assignee unavailable");
    const assignee=await resolveMailboxActor(assignment,db);
    if(!assignee||assignee.teamId!==actor.teamId)return problem(403,"Lead assignee unavailable");
    if(account!=null&&(!isObjectId(account)||!await db.crm_Accounts.findFirst({where:{id:account,...accountScope(actor)},select:{id:true}})))return problem(403,"Account unavailable");
    if(project!=null&&(!isObjectId(project)||!await db.boards.findFirst({where:{id:project,...projectScope(actor)},select:{id:true}})))return problem(403,"Project unavailable");
}
async function contactForLead(db:DB,actor:MailboxActor,leadId:string) {
    const tag="leadId:"+leadId;
    const matching=await db.crm_Contacts.findMany({where:{team_id:actor.teamId,tags:{has:tag}},take:2});
    if(matching.length>1)return problem(409,"Multiple contacts claim this lead; review required");
    if(!matching.length)return null;
    const existing=await db.crm_Contacts.findFirst({where:{id:matching[0].id,...contactMutationScope(actor)}});
    if(!existing)return problem(409,"Existing contact requires authorized review");
    return existing;
}
async function tagsForLead(db:DB,actor:MailboxActor,lead:Awaited<ReturnType<typeof authorizedLead>>,existing:string[]) {
    const poolAccess:Prisma.crm_Lead_PoolsWhereInput={team_id:actor.teamId,...(actor.isAdmin?{}:{OR:[{user:actor.userId},{assigned_members:{has:actor.userId}}]})};
    const pools=await db.crm_Lead_Pools_Leads.findMany({where:{lead:lead.id,assigned_pool:{is:poolAccess}},select:{assigned_pool:{select:{name:true}}}});
    const board=lead.project?await db.boards.findFirst({where:{id:lead.project,...projectScope(actor)},select:{id:true,title:true}}):null;
    // Discard stale derived tags while retaining ordinary user-defined tags.
    const custom=existing.filter(t=>!t.startsWith("leadId:")&&!t.startsWith("lead_pool:")&&!t.startsWith("project:")&&!t.startsWith("projectId:"));
    return Array.from(new Set([...custom,"leadId:"+lead.id,...pools.flatMap(p=>p.assigned_pool?.name?["lead_pool:"+p.assigned_pool.name]:[]),...(board?["project:"+board.title,"projectId:"+board.id]:[])]));
}
/** Internal transactional conversion. Callers resolve trusted current actor, not browser-supplied actor IDs. */
export async function syncLeadContact(db:DB,actor:MailboxActor,leadId:string,previousAccount?:string|null){
    const lead=await authorizedLead(db,actor,leadId);
    if(!lead.pipeline_stage||lead.pipeline_stage==="Identify")return null;
    // An unassigned or corrupt legacy record is not silently reassigned.
    await validateLeadLinks(db,actor,lead.assigned_to,lead.accountsIDs,lead.project);
    const existing=await contactForLead(db,actor,lead.id);
    if(existing&&(existing.tags.some(t=>t.startsWith("leadId:")&&t!=="leadId:"+lead.id)||(!actor.isAdmin&&existing.assigned_to&&existing.assigned_to!==lead.assigned_to)))return problem(409,"Existing contact ownership requires review");
    if(existing?.accountsIDs&&existing.accountsIDs!==lead.accountsIDs&&existing.accountsIDs!==previousAccount)return problem(409,"Contact account link requires review");
    if(existing?.accountsIDs&&!await db.crm_Accounts.findFirst({where:{id:existing.accountsIDs,...accountScope(actor)},select:{id:true}}))return problem(409,"Existing contact account unavailable");
    const tags=await tagsForLead(db,actor,lead,existing?.tags||[]);
    const data={first_name:lead.firstName,last_name:lead.lastName,email:lead.email,mobile_phone:lead.phone,position:lead.jobTitle,description:lead.description,
        assigned_to:lead.assigned_to,accountsIDs:lead.accountsIDs,tags,updatedBy:actor.userId,
        ...(lead.opt_out?{opt_out:true}:{}),...(lead.email_status&&lead.email_status!=="active"?{email_status:lead.email_status}:{})};
    let contactId:string;
    if(existing){
        const changed=await db.crm_Contacts.updateMany({where:{id:existing.id,...contactMutationScope(actor),tags:{has:"leadId:"+lead.id}},data});
        if(changed.count!==1)return problem(409,"Contact changed");
        contactId=existing.id;
    }else{
        const contact=await db.crm_Contacts.create({data:{...data,id:stableId("contact",actor.teamId,lead.id),team_id:actor.teamId,v:1,created_by:actor.userId,createdBy:actor.userId,type:"Prospect"}});
        contactId=contact.id;
    }
    await db.crm_Lead_Activities.create({data:{lead:lead.id,contact:contactId,user:actor.userId,type:existing?"contact_synced":"contact_created",metadata:{contactId}}});
    return contactId;
}
export async function ensureLinkedAccount(db:DB,actor:MailboxActor,id:string){
    const lead=await authorizedLead(db,actor,id);
    if(lead.pipeline_stage!=="Closed"&&lead.pipeline_stage!=="Converted")return null;
    await validateLeadLinks(db,actor,lead.assigned_to,lead.accountsIDs,lead.project);
    if(lead.accountsIDs){await syncLeadContact(db,actor,id);return lead.accountsIDs;}
    const contact=await contactForLead(db,actor,id);
    if(contact?.accountsIDs)return problem(409,"Review existing contact account before creating another");
    const account=await db.crm_Accounts.create({data:{id:stableId("account",actor.teamId,id),v:1,team_id:actor.teamId,
        name:lead.company?.trim()||[lead.firstName,lead.lastName].filter(Boolean).join(" ")||"Lead "+id,
        email:lead.email,office_phone:lead.phone,status:"Active",type:"Customer",assigned_to:lead.assigned_to,createdBy:actor.userId}});
    const updated=await db.crm_Leads.updateMany({where:{id,...leadScope(actor),OR:[{accountsIDs:null},{accountsIDs:{isSet:false}}]},data:{accountsIDs:account.id,updatedBy:actor.userId}});
    if(updated.count!==1)return problem(409,"Lead account changed");
    await db.crm_Lead_Activities.create({data:{lead:id,user:actor.userId,type:"account_created",metadata:{accountId:account.id}}});
    await syncLeadContact(db,actor,id,null);
    return account.id;
}
export async function changeLeadStage(actor:MailboxActor,id:string,stage:unknown){
    if(typeof stage!=="string"||!stages.has(stage))return problem(400,"Invalid pipeline stage");
    return prismadb.$transaction(async (db:DB)=>{
        const lead=await authorizedLead(db,actor,id);
        const result=await db.crm_Leads.updateMany({where:{id,...leadScope(actor)},data:{pipeline_stage:stage as PipelineStage,updatedBy:actor.userId}});
        if(result.count!==1)return problem(409,"Lead changed");
        // Account conversion is explicit at closed/converted stages, within the same transaction.
        if(stage==="Closed"||stage==="Converted")await ensureLinkedAccount(db,actor,id);
        else if(stage!=="Identify")await syncLeadContact(db,actor,id);
        await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,resource:id,action:"LEAD_STAGE_CHANGED",details:JSON.stringify({from:lead.pipeline_stage,to:stage})}});
        return {success:true};
    });
}
export async function knownContact(actor:MailboxActor,id:string){return prismadb.$transaction((db:DB)=>syncLeadContact(db,actor,id));}
export async function knownAccount(actor:MailboxActor,id:string){return prismadb.$transaction((db:DB)=>ensureLinkedAccount(db,actor,id));}
export const newLeadId=(team:string,email:string)=>stableId("manual-lead",team,email);
export {canonicalEmail};
