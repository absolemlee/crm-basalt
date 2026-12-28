import type { DB } from "@/lib/campaign-policy";
import { NextResponse } from "next/server";
import { OutreachCampaignStatus } from "@prisma/client";
import { prismadb } from "@/lib/prisma";
import { browserCampaignActor,campaignBody,campaignError,campaignId,campaignScope,getManaged,problem,safeJson,safeCampaignView,validateActivation,auditCampaign } from "@/lib/campaign-policy";
type Context={params:Promise<{sequenceId:string}>};
export async function GET(req:Request,{params}:Context){
    try{
        const actor=await browserCampaignActor(req,false),id=campaignId((await params).sequenceId);
        const c=await prismadb.crm_Outreach_Campaigns.findFirst({where:{id,...campaignScope(actor)}});
        if(!c)return problem(404,"Campaign not found");
        // GET never modifies counters, campaign status or recipient items.
        return NextResponse.json(await safeCampaignView(prismadb,actor,c));
    }catch(e){return campaignError(e);}
}
const transitions:Record<OutreachCampaignStatus,OutreachCampaignStatus[]>={
    DRAFT:["PENDING_APPROVAL","ACTIVE","ARCHIVED"],PENDING_APPROVAL:["ARCHIVED"],
    ACTIVE:["PAUSED","COMPLETED","ARCHIVED"],PAUSED:["ACTIVE","COMPLETED","ARCHIVED"],COMPLETED:["ARCHIVED"],ARCHIVED:[]
};
export async function PATCH(req:Request,{params}:Context){
    try{
        const actor=await browserCampaignActor(req),id=campaignId((await params).sequenceId),body=await campaignBody(req);
        const result=await prismadb.$transaction(async (db:DB)=>{
            const c=await getManaged(db,actor,id);
            const target=body.status as OutreachCampaignStatus|undefined;
            if(target===undefined&&body.campaignBranding===undefined)return problem(400,"Status or branding required");
            if(target!==undefined&&target!==c.status&&!transitions[c.status].includes(target))return problem(409,"Invalid campaign status transition");
            if(c.status==="ARCHIVED")return problem(409,"Archived campaign is read-only");
            if(target==="ACTIVE"&&c.status!=="ACTIVE")await validateActivation(db,actor,c);
            const updated=await db.crm_Outreach_Campaigns.updateMany({where:{id,status:c.status,...campaignScope(actor,true)},data:{
                status:target,campaign_branding:safeJson(body.campaignBranding),...(target==="ARCHIVED"||target==="PAUSED"||target==="COMPLETED"?{repair_active:false}:{}),
            }});
            if(updated.count!==1)return problem(409,"Campaign changed");
            if(target==="PAUSED"||target==="ARCHIVED")await db.crm_Cron_Jobs.updateMany({where:{team_id:actor.teamId,campaign_id:id,status:{not:"COMPLETED"}},data:{status:target==="ARCHIVED"?"COMPLETED":"PAUSED"}});
            if(target==="ACTIVE")await db.crm_Cron_Jobs.updateMany({where:{team_id:actor.teamId,campaign_id:id,user_id:c.user||actor.userId,job_type:"AUTO_FOLLOWUP",status:"PAUSED"},data:{status:"ACTIVE"}});
            await auditCampaign(db,actor,id,"CAMPAIGN_UPDATED");
            return {status:"ok",campaign_status:target??c.status,previous_status:c.status};
        });
        return NextResponse.json(result);
    }catch(e){return campaignError(e);}
}
// Archive rather than erase tracked deliveries, unsubscribe evidence or reset unrelated lead history.
export async function DELETE(req:Request,{params}:Context){
    try{
        const actor=await browserCampaignActor(req),id=campaignId((await params).sequenceId);
        await prismadb.$transaction(async (db:DB)=>{
            const c=await getManaged(db,actor,id);
            const updated=await db.crm_Outreach_Campaigns.updateMany({where:{id,status:c.status,...campaignScope(actor,true)},data:{status:"ARCHIVED",repair_active:false,followup_enabled:false,auto_reply_enabled:false}});
            if(updated.count!==1)return problem(409,"Campaign changed");
            await db.crm_Cron_Jobs.updateMany({where:{team_id:actor.teamId,campaign_id:id,status:{not:"COMPLETED"}},data:{status:"COMPLETED"}});
            await auditCampaign(db,actor,id,"CAMPAIGN_ARCHIVED");
        });
        return NextResponse.json({message:"Campaign archived; delivery and consent history retained",status:"ARCHIVED"});
    }catch(e){return campaignError(e);}
}
