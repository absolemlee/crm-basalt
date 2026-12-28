import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { browserCampaignActor,campaignError } from "@/lib/campaign-policy";
import { scopedCall } from "@/lib/voice-event";
export async function POST(req:Request,{params}:{params:Promise<{contactId:string}>}){
    try{
        const actor=await browserCampaignActor(req);
        const {contactId}=await params;
        await scopedCall(prismadb,actor,contactId);
        return NextResponse.json({message:"Provider-bound call termination requires verified transport; no call stopped"},{status:409});
    }catch(e){return campaignError(e);}
}
