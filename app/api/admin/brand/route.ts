import {prismadb} from "@/lib/prisma";
import {actor,body,reply,boundaryError,brandFields,brandView,localBrand,defaultBrand} from "@/lib/brand-boundary";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {Prisma} from "@prisma/client";
import {createHash} from "node:crypto";
const plans=["ENTERPRISE","EXEMPT","SCALE"];
async function teamPlan(db:DB,team:string){const row=await db.team.findFirst({where:{id:team,status:"ACTIVE"},select:{subscription_plan:true}});if(!row)return problem(404,"Team unavailable");return String(row.subscription_plan||"FREE");}
export async function GET(req:Request){try{
 const a=await actor(req,false),plan=await teamPlan(prismadb,a.teamId);
 if(plans.includes(plan)){const rows=await prismadb.teamBrandIdentity.findMany({where:{team_id:a.teamId},orderBy:[{is_default:"desc"},{createdAt:"asc"}],take:100});await confirmActor(prismadb,a);return reply({brands:rows.map(brandView),multiBrand:true,plan});}
 const brand=await defaultBrand(prismadb,a);await confirmActor(prismadb,a);return reply(brand?brandView(brand):{});
}catch(e){return boundaryError(e);}}
export async function POST(req:Request){try{
 const a=await actor(req);if(!a.isAdmin)return problem(403,"Local manager required");
 const b=await body(req),data=brandFields(b);
 const result=await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const plan=await teamPlan(db,a.teamId);
  const createNew=b._createNew===true;if(createNew&&(b.brandId||!plans.includes(plan)||!b.brand_label))return problem(400,"Invalid additional brand");
  const existing=b.brandId!==undefined?await localBrand(db,a,b.brandId):createNew?null:await defaultBrand(db,a);
  if(existing&&!existing.is_default&&!plans.includes(plan))return problem(403,"Additional brand unavailable");
  let brand;
  if(existing){const r=await db.teamBrandIdentity.updateMany({where:{id:existing.id,team_id:a.teamId},data:{...data,setup_completed:true}});if(r.count!==1)return problem(409,"Brand changed");brand=await localBrand(db,a,existing.id);}
  else{if(await db.teamBrandIdentity.count({where:{team_id:a.teamId}})>=100)return problem(409,"Brand limit reached");
   // Server derives unique default ID so concurrent initial setup cannot create duplicates.
   const id=createNew?undefined:createHash("sha256").update("uoc-brand-default:"+a.teamId).digest("hex").slice(0,24);
   brand=await db.teamBrandIdentity.create({data:{...(data as Prisma.TeamBrandIdentityUncheckedCreateInput),id,team_id:a.teamId,is_default:!createNew,setup_completed:true}});
  }
  await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:brand.id,action:"BRAND_UPDATED"}});return brand;
 });return reply(brandView(result));
}catch(e){return boundaryError(e);}}
export async function DELETE(req:Request){try{
 const a=await actor(req);if(!a.isAdmin)return problem(403,"Local manager required");await localBrand(prismadb,a,new URL(req.url).searchParams.get("id"));return problem(409,"Brand deletion requires retention and relation review");
}catch(e){return boundaryError(e);}}
