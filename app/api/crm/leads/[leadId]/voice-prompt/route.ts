import {prismadb} from "@/lib/prisma";
import {actor,body,reply,boundaryError} from "@/lib/brand-boundary";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {draftText,scopedLead} from "@/lib/prompt-boundary";
import {leadScope} from "@/lib/tenant-policy";
export async function POST(req:Request,{params}:{params:Promise<{leadId:string}>}){try{
 const a=await actor(req),{leadId}=await params,b=await body(req),prompt=b.prompt===null?null:draftText(b.prompt,10000);
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const lead=await scopedLead(db,a,leadId);const r=await db.crm_Leads.updateMany({where:{id:lead.id,...leadScope(a)},data:{voice_prompt_override:prompt}});if(r.count!==1)return problem(409,"Lead changed");await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:lead.id,action:"VOICE_PROMPT_SAVED"}});});return reply({ok:true});
}catch(e){return boundaryError(e);}}
