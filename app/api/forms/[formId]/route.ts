import {prismadb} from "@/lib/prisma";
import {actor,body,reply,boundaryError} from "@/lib/brand-boundary";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {managedForm,formSettings,adminView,publicFields} from "@/lib/form-boundary";
type P={params:Promise<{formId:string}>};
export async function GET(req:Request,{params}:P){try{const a=await actor(req,false);return reply(await adminView(prismadb,a,await managedForm(prismadb,a,(await params).formId)));}catch(e){return boundaryError(e);}}
export async function PATCH(req:Request,{params}:P){try{
 const a=await actor(req),id=(await params).formId,b=await body(req),data=formSettings(b);
 const result=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const f=await managedForm(db,a,id,true);
 if(data.status==="ACTIVE")publicFields(await db.formField.findMany({where:{form_id:id},take:51}));
 const r=await db.form.updateMany({where:{id,team_id:a.teamId,created_by:f.created_by},data});if(r.count!==1)return problem(409,"Form changed");
 await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id,action:"FORM_UPDATED"}});return managedForm(db,a,id);});return reply(await adminView(prismadb,a,result));
}catch(e){return boundaryError(e);}}
export async function DELETE(req:Request,{params}:P){try{const a=await actor(req);await managedForm(prismadb,a,(await params).formId,true);return problem(409,"Archive form instead; permanent deletion requires retention review");}catch(e){return boundaryError(e);}}
