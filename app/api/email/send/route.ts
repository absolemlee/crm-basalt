import { NextResponse } from "next/server";
import { browserCampaignActor,campaignBody,campaignError } from "@/lib/campaign-policy";
import { parseDirectEmail,deliverDirectEmail } from "@/lib/direct-email";

export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req),r=parseDirectEmail(await campaignBody(req));
        const result=await deliverDirectEmail(actor,r);
        return result.status==="sent"?NextResponse.json({message:"Email delivery confirmed",...result}):NextResponse.json({message:"Delivery requires reconciliation; do not automatically retry",...result},{status:409});
    }catch(e){return campaignError(e);}
}
