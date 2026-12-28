import {prismadb} from "@/lib/prisma";
import {actor,body,reply,boundaryError} from "@/lib/brand-boundary";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {draftText} from "@/lib/prompt-boundary";
export async function GET(req:Request){try{
 const a=await actor(req,false),u=await prismadb.users.findFirst({where:{id:a.userId,team_id:a.teamId},select:{outreach_prompt_default:true,outreach_prompt_updated_at:true}});
 if(!u)return problem(404,"Account unavailable");await confirmActor(prismadb,a);return reply({promptText:u.outreach_prompt_default?.slice(0,50000)||"",updatedAt:u.outreach_prompt_updated_at});
}catch(e){return boundaryError(e);}}
export async function POST(req:Request){try{
 const a=await actor(req),b=await body(req),promptText=draftText(b.promptText,50000);
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const r=await db.users.updateMany({where:{id:a.userId,team_id:a.teamId,session_version:a.version},data:{outreach_prompt_default:promptText,outreach_prompt_updated_at:new Date()}});if(r.count!==1)return problem(409,"Account changed");await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:a.userId,action:"OUTREACH_PROMPT_SAVED"}});});return reply({status:"ok"});
}catch(e){return boundaryError(e);}}
