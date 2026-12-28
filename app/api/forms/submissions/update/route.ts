import {prismadb} from "@/lib/prisma";
import {actor,body,reply,boundaryError} from "@/lib/brand-boundary";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {managedSubmission,submissionView} from "@/lib/form-boundary";
export async function PATCH(req:Request){try{
 const a=await actor(req),b=await body(req);if(!["NEW","VIEWED","SPAM","ARCHIVED"].includes(String(b.status)))return problem(400,"Invalid submission status");
 const result=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const{s,f}=await managedSubmission(db,a,b.submissionId,true);if(s.is_deleted||s.lead_id)return problem(409,"Converted/deleted submission retained");
 const row=await db.formSubmission.update({where:{id:s.id,team_id:a.teamId,form_id:f.id},data:{status:b.status as any}});await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:s.id,action:"FORM_SUBMISSION_STATUS_UPDATED"}});return submissionView(db,a,row,f);});return reply(result);
}catch(e){return boundaryError(e);}}
