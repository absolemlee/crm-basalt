import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { browserCampaignActor,campaignError,campaignId,getManaged,problem } from "@/lib/campaign-policy";
import { runManualBatch } from "@/lib/manual-outreach";
export async function POST(req:Request,{params}:{params:Promise<{sequenceId:string}>}){
    try{
        const actor=await browserCampaignActor(req),id=campaignId((await params).sequenceId);
        const c=await getManaged(prismadb,actor,id);
        if(c.status!=="ACTIVE"||!c.manifest_locked||!c.channels.includes("EMAIL"))return problem(409,"Repair requires an active reviewed email manifest");
        // Never discover new recipients from a live pool or forward browser cookies to a supplied Host.
        const pending=await prismadb.crm_Outreach_Items.findMany({where:{campaign:id,lead:{in:c.manifest_lead_ids},channel:"EMAIL",status:"PENDING",assigned_campaign:{is:{team_id:actor.teamId}}},select:{lead:true},take:50});
        const leadIds=Array.from(new Set<string>(pending.flatMap((i:{lead:string|null})=>i.lead?[i.lead]:[])));
        if(!leadIds.length)return NextResponse.json({message:"No pending manifest recipients",count:0});
        const result=await runManualBatch(actor,{campaignId:id,leadIds});
        if(!result)return problem(403,"Manifest recipients unavailable");
        return NextResponse.json({...result,count:result.sent,message:"Reviewed pending campaign recipients processed"});
    }catch(e){return campaignError(e);}
}
