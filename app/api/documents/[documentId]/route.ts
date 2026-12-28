import {browserCampaignActor,campaignError,problem} from "@/lib/campaign-policy";
import {prismadb} from "@/lib/prisma";
import {isObjectId} from "@/lib/tenant-policy";
export async function DELETE(req:Request,{params}:{params:Promise<{documentId:string}>}){
 try{
    const a=await browserCampaignActor(req),{documentId}=await params;
    if(!isObjectId(documentId))return problem(400,"Invalid document");
    if(!await prismadb.documents.findFirst({where:{id:documentId,team_id:a.teamId,...(a.isAdmin?{}:{OR:[{created_by_user:a.userId},{createdBy:a.userId},{assigned_user:a.userId}]})},select:{id:true}}))return problem(404,"Document unavailable");
    return problem(409,"Document retention-safe removal requires review");
 }catch(e){return campaignError(e);}
}
