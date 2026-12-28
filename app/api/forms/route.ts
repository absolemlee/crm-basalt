import {prismadb} from "@/lib/prisma";
import {actor,body,reply,boundaryError} from "@/lib/brand-boundary";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {listForms,fieldInput,formSettings,adminView,validSlug} from "@/lib/form-boundary";
import {projectAccess} from "@/lib/project-document-policy";
import {SUBSCRIPTION_PLANS,resolveSlug} from "@/config/subscriptions";
import {randomBytes} from "node:crypto";
import {Prisma} from "@prisma/client";
export async function GET(req:Request){try{const a=await actor(req,false);return reply(await listForms(a,new URL(req.url).searchParams.get("project_id")||undefined));}catch(e){return boundaryError(e);}}
export async function POST(req:Request){try{
 const a=await actor(req),b=await body(req),data=formSettings(b);
 if(typeof data.name!=="string"||!data.name.trim())return problem(400,"Form name required");
 if(!Array.isArray(b.fields)||!b.fields.length||b.fields.length>50)return problem(400,"Invalid fields");
 const fields=b.fields.map(fieldInput);if(new Set(fields.map(f=>f.name)).size!==fields.length)return problem(400,"Duplicate fields");
 if(b.slug!==undefined&&!validSlug(b.slug))return problem(400,"Invalid slug");
 const slug=b.slug||(data.name.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/(^-|-$)/g,"").slice(0,90)||"form")+"-"+randomBytes(8).toString("hex");
 const f=await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const project=b.project_id&&b.project_id!=="__none__"?await projectAccess(db,a,b.project_id,true):null;
  const team=await db.team.findFirst({where:{id:a.teamId,status:"ACTIVE"},include:{assigned_plan:true}});if(!team)return problem(404,"Team unavailable");
  const max=SUBSCRIPTION_PLANS[resolveSlug(team.assigned_plan?.slug||team.subscription_plan||"STARTER")].limits.max_forms;
  if(max!==-1&&await db.form.count({where:{team_id:a.teamId}})>=max)return problem(403,"Form plan limit reached");
  if((data.status??"ACTIVE")==="ACTIVE"&&fields.some(f=>f.field_type==="FILE"&&f.is_visible))return problem(409,"File intake requires verified private upload");
  const f=await db.form.create({data:{...(data as Prisma.FormUncheckedCreateInput),slug,team_id:a.teamId,created_by:a.userId,project_id:project?.id||null,status:(data.status??"ACTIVE") as any,fields:{create:fields}}});
  await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:f.id,action:"FORM_CREATED"}});return f;
 });return reply(await adminView(prismadb,a,f));
}catch(e){return boundaryError(e);}}
