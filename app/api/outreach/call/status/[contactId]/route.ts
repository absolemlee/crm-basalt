import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { browserCampaignActor,campaignError } from "@/lib/campaign-policy";
import { scopedCall } from "@/lib/voice-event";
export const dynamic="force-dynamic";
export async function GET(req:Request,{params}:{params:Promise<{contactId:string}>}){
    try{
        const actor=await browserCampaignActor(req,false);
        const {contactId}=await params;
        const lead=await scopedCall(prismadb,actor,contactId);
        return NextResponse.json({contactId,state:lead.call_status||"UNKNOWN"},{headers:{"Cache-Control":"no-store"}});
    }catch(e){return campaignError(e);}
}
