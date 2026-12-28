import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prismadb } from "@/lib/prisma";
import { leadSchema } from "@/lib/validations/crm";
import { checkTeamQuota } from "@/lib/quota-service";
import { browserCampaignActor,campaignBody,campaignError,confirmActor,problem,safeString,type DB } from "@/lib/campaign-policy";
import { authorizedLead,canonicalEmail,newLeadId,scalarAccount,syncLeadContact,validateLeadLinks } from "@/lib/lead-conversion";
import { isObjectId,leadScope } from "@/lib/tenant-policy";

export async function GET(req:Request){
    try{
        const actor=await browserCampaignActor(req,false);
        const leads=await prismadb.crm_Leads.findMany({where:leadScope(actor),select:{id:true,firstName:true,lastName:true,company:true,email:true,assigned_to:true,accountsIDs:true},orderBy:{createdAt:"desc"}});
        const assignees=await prismadb.users.findMany({where:{team_id:actor.teamId,id:{in:leads.map((l:any)=>l.assigned_to).filter(isObjectId)}},select:{id:true}});
        const accounts=await prismadb.crm_Accounts.findMany({where:{team_id:actor.teamId,id:{in:leads.map((l:any)=>l.accountsIDs).filter(isObjectId)}},select:{id:true}});
        const userIds=new Set(assignees.map((u:any)=>u.id)),accountIds=new Set(accounts.map((a:any)=>a.id));
        return NextResponse.json(leads.map((l:any)=>({...l,assigned_to:userIds.has(l.assigned_to)?l.assigned_to:null,accountsIDs:accountIds.has(l.accountsIDs)?l.accountsIDs:null})));
    }catch(e){return campaignError(e);}
}
export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req),raw=await campaignBody(req),parsed=leadSchema.safeParse(raw);
        if(!parsed.success)return problem(400,"Invalid lead data");
        const b=parsed.data,email=canonicalEmail(b.email);
        if(!email)return problem(400,"Invalid email");
        const quota=await checkTeamQuota(actor.teamId,"LEADS",actor.userId);
        if(!quota.allowed)return problem(403,"Lead quota reached");
        const result=await prismadb.$transaction(async(db:DB)=>{
            await confirmActor(db,actor);
            const assigned=b.assigned_to||actor.userId,account=scalarAccount(b.accountIDs)??null,project=b.project||null;
            await validateLeadLinks(db,actor,assigned,account,project);
            const matches=await db.crm_Leads.findMany({where:{team_id:actor.teamId,OR:[{email:{equals:email,mode:"insensitive"}},...(b.phone?.trim()?[{phone:b.phone.trim()}]:[])]},take:2});
            if(matches.length){
                if(matches.length===1&&(actor.isAdmin||matches[0].assigned_to===actor.userId))return {duplicate:matches[0].id};
                return problem(409,"Possible duplicate lead requires authorized review");
            }
            const lead=await db.crm_Leads.create({data:{id:newLeadId(actor.teamId,email),v:1,team_id:actor.teamId,createdBy:actor.userId,updatedBy:actor.userId,
                firstName:b.first_name,lastName:b.last_name,company:b.company,jobTitle:b.jobTitle,email,phone:b.phone?.trim(),
                description:b.description,lead_source:b.lead_source,refered_by:b.refered_by,social_twitter:b.social_twitter,social_facebook:b.social_facebook,social_linkedin:b.social_linkedin,
                assigned_to:assigned,accountsIDs:account,project,status:"NEW",type:"DEMO",pipeline_stage:"Engage_Human"}});
            await syncLeadContact(db,actor,lead.id);
            await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,action:"LEAD_CREATED",resource:lead.id}});
            return {lead};
        });
        if("duplicate" in result)return NextResponse.json({message:"Lead already exists",leadId:result.duplicate},{status:409});
        return NextResponse.json({newLead:result.lead});
    }catch(e:any){return e?.code==="P2002"||e?.code==="P2034"?NextResponse.json({message:"Concurrent lead change; refresh and review"},{status:409}):campaignError(e);}
}

export async function PUT(req:Request){
    try{
        const actor=await browserCampaignActor(req),b=await campaignBody(req);
        const lead=await prismadb.$transaction(async(db:DB)=>{
            const old=await authorizedLead(db,actor,b.id);
            const assignment=b.assigned_to===undefined||b.assigned_to===null||b.assigned_to===""?old.assigned_to:b.assigned_to;
            const account=b.accountIDs===undefined?old.accountsIDs:scalarAccount(b.accountIDs);
            const project=b.project===undefined?old.project:b.project||null;
            await validateLeadLinks(db,actor,assignment,account,project);
            const email=b.email===undefined?old.email:canonicalEmail(b.email);
            if(b.email!==undefined&&!email)return problem(400,"Invalid email");
            const phone=b.phone===undefined?old.phone:safeString(b.phone,50)?.trim()||null;
            const duplicates:Prisma.crm_LeadsWhereInput[]=[...(email?[{email:{equals:email,mode:"insensitive" as const}}]:[]),...(phone?[{phone}]:[])];
            if(duplicates.length&&await db.crm_Leads.count({where:{team_id:actor.teamId,id:{not:old.id},OR:duplicates}}))return problem(409,"Possible duplicate lead requires authorized review");
            const lastName=safeString(b.lastName,100);
            if(lastName!==undefined&&!lastName?.trim())return problem(400,"Last name required");
            const data:Prisma.crm_LeadsUncheckedUpdateManyInput={
                updatedBy:actor.userId,firstName:safeString(b.firstName,100),lastName:lastName??undefined,company:safeString(b.company,200),jobTitle:safeString(b.jobTitle,100),
                email,phone,description:safeString(b.description,2000),lead_source:safeString(b.lead_source,100),refered_by:safeString(b.refered_by,100),
                social_twitter:safeString(b.social_twitter,255),social_facebook:safeString(b.social_facebook,255),social_linkedin:safeString(b.social_linkedin,255),
                status:safeString(b.status,100),type:safeString(b.type,100),assigned_to:assignment,accountsIDs:account,project
            };
            const changed=await db.crm_Leads.updateMany({where:{id:old.id,...leadScope(actor)},data});
            if(changed.count!==1)return problem(409,"Lead changed");
            await syncLeadContact(db,actor,old.id,old.accountsIDs);
            await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,action:"LEAD_UPDATED",resource:old.id}});
            const current=await db.crm_Leads.findFirst({where:{id:old.id,team_id:actor.teamId}});
            if(!current)return problem(409,"Lead unavailable");
            return current;
        });
        return NextResponse.json({updatedLead:lead});
    }catch(e:any){return e?.code==="P2002"||e?.code==="P2034"?NextResponse.json({message:"Concurrent lead change; refresh and review"},{status:409}):campaignError(e);}
}
