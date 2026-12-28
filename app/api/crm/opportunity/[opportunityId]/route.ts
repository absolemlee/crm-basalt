import {prismadb} from "@/lib/prisma";
import {actor,body,reply,boundaryError} from "@/lib/brand-boundary";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {opportunity,changeStage,oppView,oppScope} from "@/lib/v1-boundary";
import type {crm_Opportunities} from "@prisma/client";
type P={params:Promise<{opportunityId:string}>};
export async function PUT(req:Request,{params}:P){try{
 const a=await actor(req),b=await body(req),{opportunityId}=await params;
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const o=await opportunity(db,a,opportunityId);if(b.source!==undefined&&b.source!==o.sales_stage)return problem(409,"Opportunity stage changed");return changeStage(db,a,o,b.destination);});
 const rows:crm_Opportunities[]=await prismadb.crm_Opportunities.findMany({where:oppScope(a),take:100,orderBy:{createdAt:"desc"}});const data=[];for(const o of rows){try{data.push(await oppView(prismadb,a,o));}catch{}}
 await confirmActor(prismadb,a);return reply({message:"Opportunity updated",data});
}catch(e){return boundaryError(e);}}
export async function DELETE(req:Request,{params}:P){try{const a=await actor(req);await opportunity(prismadb,a,(await params).opportunityId);return problem(409,"Opportunity deletion requires retention review");}catch(e){return boundaryError(e);}}
