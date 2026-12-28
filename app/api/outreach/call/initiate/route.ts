import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { browserCampaignActor,campaignBody,campaignError,problem } from "@/lib/campaign-policy";
import { authorizedLead } from "@/lib/lead-conversion";
export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req);
        const body=await campaignBody(req);
        const lead=await authorizedLead(prismadb,actor,body.leadId);
        if(body.phone!==undefined&&body.phone!==lead.phone||body.attributes!==undefined)return problem(400,"Unverified destination or call attributes");
        if(lead.opt_out)return problem(409,"Lead is opted out");
        return NextResponse.json({message:"Provider-bound call dispatch requires verified transport and durable claims; no call placed"},{status:409});
    }catch(e){return campaignError(e);}
}
