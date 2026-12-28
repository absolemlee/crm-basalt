import {prismadb} from "@/lib/prisma";
import {reply,boundaryError} from "@/lib/brand-boundary";
import {problem,type DB} from "@/lib/campaign-policy";
import {publicForm} from "@/lib/form-boundary";
import {securityRate} from "@/lib/password-reset";
export async function POST(_req:Request,{params}:{params:Promise<{formId:string}>}){try{
 const f=await publicForm(prismadb,(await params).formId,true);
 if(!await securityRate("form-view",f.id,300,3600000))return problem(429,"View limit reached");
 await prismadb.$transaction(async(db:DB)=>{await publicForm(db,f.id,true);const r=await db.form.updateMany({where:{id:f.id,team_id:f.team_id,status:"ACTIVE",visibility:"PUBLIC"},data:{view_count:{increment:1}}});if(r.count!==1)return problem(409,"Form changed");await db.formView.create({data:{form_id:f.id}});});return reply({success:true});
}catch(e){return boundaryError(e);}}
