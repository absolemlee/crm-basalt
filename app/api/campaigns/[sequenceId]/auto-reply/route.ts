import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { browserCampaignActor,campaignBody,campaignError,campaignId,campaignScope,getManaged,problem,auditCampaign,type DB } from "@/lib/campaign-policy";
export async function POST(req:Request,{params}:{params:Promise<{sequenceId:string}>}){
    try{
        const actor=await browserCampaignActor(req),id=campaignId((await params).sequenceId);
        if(!actor.isAdmin)return problem(403,"Tenant manager required");
        const body=await campaignBody(req);
        await prismadb.$transaction(async (db:DB)=>{
            await getManaged(db,actor,id);
            if(body.enabled!==false||body.backfill_only)return problem(409,"Auto-reply activation requires verified inbound event processing");
            const updated=await db.crm_Outreach_Campaigns.updateMany({where:{id,...campaignScope(actor,true)},data:{auto_reply_enabled:false}});
            if(updated.count!==1)return problem(404,"Campaign not found");
            await auditCampaign(db,actor,id,"CAMPAIGN_AUTO_REPLY_DISABLED");
        });
        return NextResponse.json({success:true,enabled:false,backfillCount:0});
    }catch(e){return campaignError(e);}
}
