import {NextResponse} from "next/server";
import {browserCampaignActor,campaignBody,campaignError} from "@/lib/campaign-policy";
import {scopedCall} from "@/lib/voice-event";
import {prismadb} from "@/lib/prisma";
export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req);
        const body=await campaignBody(req);
        await scopedCall(prismadb,actor,body.callSid||body.transactionId);
        return NextResponse.json({error:"ElevenLabs/Twilio receipt binding requires independent verification; no call stopped"},{status:409});
    }catch(e){return campaignError(e);}
}
