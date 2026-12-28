import { NextResponse } from "next/server";
import { requireCronAuth } from "@/lib/api-auth-guard";
export const dynamic="force-dynamic";
function processVoiceCampaigns(req:Request){
    const auth=requireCronAuth(req);
    if(auth instanceof Response)return auth;
    return NextResponse.json({message:"Voice batch dispatch requires verified tenant transport and durable claims; no calls placed"},{status:409});
}
export const GET=processVoiceCampaigns;
export const POST=processVoiceCampaigns;
