import {NextResponse} from "next/server";
import {prismadb} from "@/lib/prisma";
import {browserCampaignActor,campaignBody,campaignError,problem} from "@/lib/campaign-policy";
import {managedPortal,linkedRecipient} from "@/lib/portal-access";
import {isObjectId} from "@/lib/tenant-policy";
export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req);const b=await campaignBody(req);
        const p=await managedPortal(prismadb,actor,b.portalId);
        if(!isObjectId(b.messageId))return problem(400,"Invalid message ID");
        if(!await prismadb.crm_Portal_Message.findFirst({where:{id:b.messageId,portal:p.id},select:{id:true}}))return problem(404,"Message unavailable");
        if(!Array.isArray(b.recipientIds)||!b.recipientIds.length||b.recipientIds.length>100)return problem(400,"Explicit recipients required");
        for(const id of b.recipientIds){
            await linkedRecipient(prismadb,actor,p.id,id);
            if(!await prismadb.crm_Portal_Message_Recipient.findFirst({where:{message:b.messageId,recipient:id},select:{id:true}}))return problem(404,"Message recipient unavailable");
        }
        return NextResponse.json({message:"Transactional SMS transport and consent require independent verification; no notification sent"},{status:409});
    }catch(e){return campaignError(e);}
}
