import {prismadb} from "@/lib/prisma";
import {actor,body,reply,boundaryError,plain} from "@/lib/brand-boundary";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {accessiblePool,draftState} from "@/lib/prompt-boundary";
export async function GET(req:Request){try{
 const a=await actor(req,false),id=new URL(req.url).searchParams.get("poolId");
 if(!id)return reply({draft:null});
 const p=await accessiblePool(prismadb,a,id);
 const draft=await prismadb.crm_Outreach_Drafts.findFirst({where:{user_id:a.userId,pool_id:p.id,uocTeamId:a.teamId},select:{id:true,name:true,state:true,updatedAt:true}});
 if(!draft)return reply({draft:null});
 const state=await draftState(prismadb,a,draft.state);await confirmActor(prismadb,a);await accessiblePool(prismadb,a,id);
 return reply({draft:{...draft,name:plain(draft.name,256),state}});
}catch(e){return boundaryError(e);}}
export async function POST(req:Request){try{
 const a=await actor(req),b=await body(req);
 const draft=await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const p=await accessiblePool(db,a,b.poolId);const state=await draftState(db,a,b.state);
  const name=b.name===undefined?"Untitled Draft":plain(b.name,256);if(!name)return problem(400,"Invalid draft name");
  const existing=await db.crm_Outreach_Drafts.findUnique({where:{user_id_pool_id:{user_id:a.userId,pool_id:p.id}}});
  if(existing&&existing.uocTeamId!==a.teamId)return problem(409,"Existing draft requires ownership review");
  const row=await db.crm_Outreach_Drafts.upsert({where:{user_id_pool_id:{user_id:a.userId,pool_id:p.id}},create:{user_id:a.userId,pool_id:p.id,uocTeamId:a.teamId,name,state},update:{name,state},select:{id:true,name:true,updatedAt:true}});
  await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:row.id,action:"OUTREACH_DRAFT_SAVED"}});return row;
 });return reply({draft});
}catch(e){return boundaryError(e);}}
export async function DELETE(req:Request){try{
 const a=await actor(req),id=new URL(req.url).searchParams.get("poolId");
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const p=await accessiblePool(db,a,id);const result=await db.crm_Outreach_Drafts.deleteMany({where:{user_id:a.userId,pool_id:p.id,uocTeamId:a.teamId}});if(result.count)await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:p.id,action:"OUTREACH_DRAFT_REMOVED"}});});
 return reply({ok:true});
}catch(e){return boundaryError(e);}}
