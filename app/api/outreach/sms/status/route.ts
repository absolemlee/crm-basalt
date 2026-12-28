import {NextResponse} from "next/server";
import {prismadb} from "@/lib/prisma";
import {browserCampaignActor,campaignError} from "@/lib/campaign-policy";
import {configuredSms} from "@/lib/sms-dispatch";
import {requireFeature} from "@/lib/require-feature";
export async function GET(req:Request){
    try{
        const actor=await browserCampaignActor(req,false);
        const configured=!!await configuredSms(prismadb,actor)&&await requireFeature(actor.teamId,"sms");
        return NextResponse.json({configured,message:configured?"Verified marketing transport configured; each recipient requires explicit SMS consent":"Verified tenant marketing transport unavailable"},{headers:{"Cache-Control":"no-store"}});
    }catch(e){return campaignError(e);}
}
