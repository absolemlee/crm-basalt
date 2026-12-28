import {NextResponse} from "next/server";
import {browserCampaignActor,campaignBody,campaignError,problem} from "@/lib/campaign-policy";
import {authorizedLead} from "@/lib/lead-conversion";
import {prismadb} from "@/lib/prisma";
export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req);
        const body=await campaignBody(req);
        const lead=await authorizedLead(prismadb,actor,body.leadId);
        if(body.destination!==lead.phone||body.agentId!==undefined)return problem(400,"Unverified destination or agent override");
        return NextResponse.json({error:"ElevenLabs/Twilio transport requires independent tenant verification; no call placed"},{status:409});
    }catch(e){return campaignError(e);}
}
