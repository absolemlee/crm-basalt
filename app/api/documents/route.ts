import {NextResponse} from "next/server";
import {browserCampaignActor,campaignError} from "@/lib/campaign-policy";
import {listDocuments} from "@/lib/document-policy";
export async function GET(req:Request){
    try{return NextResponse.json({documents:await listDocuments(await browserCampaignActor(req,false))},{headers:{"Cache-Control":"private, no-store"}});}
    catch(e){return campaignError(e);}
}
