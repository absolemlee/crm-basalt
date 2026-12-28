import type { DB } from "@/lib/campaign-policy";
import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { browserCampaignActor,campaignError,campaignId,campaignScope,getManaged,problem,validateActivation,auditCampaign } from "@/lib/campaign-policy";
type Context={params:Promise<{sequenceId:string}>};
async function decide(req:Request,{params}:Context,approve:boolean){
    try{
        const actor=await browserCampaignActor(req),id=campaignId((await params).sequenceId);
        if(!actor.isAdmin)return problem(403,"Only tenant managers can decide campaign approval");
        const result=await prismadb.$transaction(async (db:DB)=>{
            const c=await getManaged(db,actor,id);
            if(c.status!=="PENDING_APPROVAL")return problem(409,"Sequence is not pending approval");
            if(approve)await validateActivation(db,actor,c,true);
            const status=approve?"ACTIVE":"DRAFT";
            const updated=await db.crm_Outreach_Campaigns.updateMany({where:{id,status:"PENDING_APPROVAL",...campaignScope(actor,true)},data:{status}});
            if(updated.count!==1)return problem(409,"Campaign changed");
            await auditCampaign(db,actor,id,approve?"CAMPAIGN_APPROVED":"CAMPAIGN_REJECTED");
            return {id,status,message:approve?"Sequence approved successfully":"Sequence returned to draft"};
        });
        return NextResponse.json(result);
    }catch(e){return campaignError(e);}
}
export const POST=(req:Request,ctx:Context)=>decide(req,ctx,true);
export const DELETE=(req:Request,ctx:Context)=>decide(req,ctx,false);
