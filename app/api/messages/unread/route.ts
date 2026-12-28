import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { browserCampaignActor,campaignError } from "@/lib/campaign-policy";
export async function GET(req:Request){
    try{
        const actor=await browserCampaignActor(req,false);
        const count=await prismadb.internalMessageRecipient.count({where:{recipient_id:actor.userId,is_read:false,is_deleted:false,is_archived:false,OR:[{is_hidden:false},{is_hidden:null},{is_hidden:{isSet:false}}],recipient_type:{in:["TO","CC"]},message:{is:{team_id:actor.teamId,status:{not:"DRAFT"}}}}});
        return NextResponse.json({count});
    }catch(e){return campaignError(e);}
}
