import {prismadb} from "@/lib/prisma";
import {actor,body,reply,boundaryError} from "@/lib/brand-boundary";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {managedSubmission,submissionView} from "@/lib/form-boundary";
export async function PATCH(req:Request){try{
 const a=await actor(req),b=await body(req);if(!["restore","archive","delete"].includes(String(b.action)))return problem(400,"Invalid action");
 const result=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const{s,f}=await managedSubmission(db,a,b.submissionId,true);if(s.lead_id)return problem(409,"Converted submission retained");const data=b.action==="restore"?{status:"NEW" as const,is_deleted:false}:b.action==="archive"?{status:"ARCHIVED" as const,is_deleted:false}:{is_deleted:true};
 const row=await db.formSubmission.update({where:{id:s.id,team_id:a.teamId,form_id:f.id},data});await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:s.id,action:"FORM_SUBMISSION_RETENTION_UPDATED"}});return submissionView(db,a,row,f);});return reply({success:true,submission:result});
}catch(e){return boundaryError(e);}}
export async function DELETE(req:Request){try{const a=await actor(req);await managedSubmission(prismadb,a,new URL(req.url).searchParams.get("submissionId"),true);return problem(409,"Permanent deletion requires retention review");}catch(e){return boundaryError(e);}}
