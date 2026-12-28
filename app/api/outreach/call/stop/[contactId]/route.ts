import {NextResponse} from "next/server";
import {browserCampaignActor,campaignError} from "@/lib/campaign-policy";
import {terminateVoice} from "@/lib/voice-dispatch";
export async function POST(req:Request,{params}:{params:Promise<{contactId:string}>}){
    try{
        const actor=await browserCampaignActor(req);
        const {contactId}=await params;const result=await terminateVoice(actor,contactId);
        return NextResponse.json(result,{status:result.status==="ended"?200:409});
    }catch(e){return campaignError(e);}
}
