import {NextResponse} from "next/server";
import {browserCampaignActor,campaignError,problem} from "@/lib/campaign-policy";
import {scopedCall} from "@/lib/voice-event";
import {prismadb} from "@/lib/prisma";
export async function GET(req:Request){
    try{
        const actor=await browserCampaignActor(req,false);
        const id=new URL(req.url).searchParams.get("callSid");
        if(!id||!/^CA[0-9a-f]{32}$/i.test(id))return problem(400,"Invalid Twilio call ID");
        const lead=await scopedCall(prismadb,actor,id);
        const states:Record<string,string>={INITIATED:"queued",CONNECTED:"in-progress",ENDED:"completed"};
        return NextResponse.json({status:states[lead.call_status||""]||"unknown"},{headers:{"Cache-Control":"no-store"}});
    }catch(e){return campaignError(e);}
}
