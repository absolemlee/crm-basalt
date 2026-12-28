import {browserCampaignActor,campaignError,problem} from "@/lib/campaign-policy";
import {prismadb} from "@/lib/prisma";
import {isObjectId} from "@/lib/tenant-policy";
export async function POST(req:Request,{params}:{params:Promise<{projectId:string}>}){
    try{
        const a=await browserCampaignActor(req),{projectId}=await params;
        if(!isObjectId(projectId))return problem(400,"Invalid project");
        if(!await prismadb.boards.findFirst({where:{id:projectId,team_id:a.teamId,...(a.isAdmin?{}:{OR:[{user:a.userId},{createdBy:a.userId},{sharedWith:{has:a.userId}},{project_members:{some:{user:a.userId}}}]})},select:{id:true}}))return problem(404,"Project unavailable");
        return problem(409,"Project attachment requires verified transactional linking");
    }catch(e){return campaignError(e);}
}
