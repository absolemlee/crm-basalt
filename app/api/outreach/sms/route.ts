import {NextResponse} from "next/server";
import {browserCampaignActor,campaignBody,campaignError} from "@/lib/campaign-policy";
import {parseSms,dispatchSms} from "@/lib/sms-dispatch";
export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req);
        const result=await dispatchSms(actor,parseSms(await campaignBody(req)));
        return NextResponse.json(result,{status:result.errors?409:200});
    }catch(e){return campaignError(e);}
}
