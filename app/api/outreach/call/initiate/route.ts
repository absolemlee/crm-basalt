import {NextResponse} from "next/server";
import {browserCampaignActor,campaignBody,campaignError} from "@/lib/campaign-policy";
import {parseVoice,dispatchVoice} from "@/lib/voice-dispatch";
export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req);
        const result=await dispatchVoice(actor,parseVoice(await campaignBody(req)));
        return NextResponse.json(result,{status:result.status==="accepted"?200:409});
    }catch(e){return campaignError(e);}
}
