import {NextResponse} from "next/server";
import {browserCampaignActor,campaignBody,campaignError,problem} from "@/lib/campaign-policy";
import {isObjectId} from "@/lib/tenant-policy";
import {authorizedAsset} from "@/lib/private-storage";
import {prismadb} from "@/lib/prisma";
import {indexPrivateText} from "@/lib/document-policy";
export async function POST(req:Request){
    try{
        const a=await browserCampaignActor(req),b=await campaignBody(req),ids=b.documentIds??[b.documentId];
        if(b.teamId!==undefined||!Array.isArray(ids)||!ids.length||ids.length>10||!ids.every(isObjectId))return problem(400,"Select up to ten documents in your tenant");
        const unique=Array.from(new Set<string>(ids));
        for(const id of unique){
            const d=await prismadb.documents.findFirst({where:{id,team_id:a.teamId,status:"ACTIVE"},select:{key:true}});
            if(!d?.key)return problem(404,"Document unavailable");
            const {asset}=await authorizedAsset(a,d.key);
            if(!a.isAdmin&&asset.ownerId!==a.userId)return problem(403,"Only owner or manager can index the document");
            if(asset.documentId!==id||asset.mime!=="text/plain"||asset.bytes>65536)return problem(409,"Verified private UTF-8 text required");
        }
        const results=[];for(const id of unique)results.push(await indexPrivateText(a,id));
        return NextResponse.json({success:true,results,totalIngested:results.length,mode:"local-text"},{headers:{"Cache-Control":"private, no-store"}});
    }catch(e){return campaignError(e);}
}
