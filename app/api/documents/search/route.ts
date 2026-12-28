import {NextResponse} from "next/server";
import {browserCampaignActor,campaignBody,campaignError,problem} from "@/lib/campaign-policy";
import {searchPrivateText} from "@/lib/document-policy";
export async function POST(req:Request){
    try{
        const a=await browserCampaignActor(req),b=await campaignBody(req);
        if(b.teamId!==undefined)return problem(400,"Tenant override denied");
        const results=await searchPrivateText(a,b.query,b.documentIds,b.topK??5);
        return NextResponse.json({success:true,results,totalResults:results.length,mode:"local-text"},{headers:{"Cache-Control":"private, no-store"}});
    }catch(e){return campaignError(e);}
}
