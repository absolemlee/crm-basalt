import {actor,body,reply,boundaryError,plain} from "@/lib/brand-boundary";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {prismadb} from "@/lib/prisma";
import {authorizedAsset,keyFromReference} from "@/lib/private-storage";
import {isObjectId} from "@/lib/tenant-policy";
import {createHash} from "node:crypto";
import type {MediaItem} from "@prisma/client";
import type {MailboxActor} from "@/lib/mailbox-sync";
const fields=["title","caption","altText","description"] as const;
function metadata(b:Record<string,unknown>){const out:Record<string,string>={};for(const k of fields){if(b[k]!==undefined){if(typeof b[k]!=="string"||plain(b[k],2000)!==b[k])return problem(400,"Invalid metadata");out[k]=b[k] as string;}}return out;}
const scope=(a:MailboxActor)=>({uocTeamId:a.teamId,userId:a.userId,isPublic:false});
async function mediaAsset(a:MailboxActor,url:unknown){
 const key=keyFromReference(url);
 if(!key||url!=="/api/media/"+key)return problem(400,"Verified local file reference required");
 const {asset}=await authorizedAsset(a,key);
 if(asset.ownerId!==a.userId||asset.purpose!=="DOCUMENT")return problem(404,"Media unavailable");
 return asset;
}
async function view(a:MailboxActor,m:MediaItem){
 if(!m.uocAssetId)return null;
 try{const asset=await mediaAsset(a,m.url);if(asset.id!==m.uocAssetId)return null;
 return {id:m.id,url:m.url,filename:asset.name,mimeType:asset.mime,size:asset.bytes,isPublic:false,title:plain(m.title),caption:plain(m.caption),altText:plain(m.altText),description:plain(m.description),createdAt:m.createdAt,updatedAt:m.updatedAt};}catch{return null;}
}
export async function GET(req:Request){try{
 const a=await actor(req,false),p=new URL(req.url).searchParams;
 const limit=Number(p.get("limit")??50),page=Number(p.get("page")??1),search=p.get("search")??"";
 if(!Number.isInteger(limit)||limit<1||limit>100||!Number.isInteger(page)||page<1||page>100||search.length>128)return problem(400,"Invalid media filter");
 if(p.get("public")==="true")return reply({items:[],total:0,totalPages:0});
 const rows=await prismadb.mediaItem.findMany({where:{...scope(a),...(search?{OR:[{filename:{contains:search,mode:"insensitive"}},{title:{contains:search,mode:"insensitive"}},{description:{contains:search,mode:"insensitive"}}]}:{})},take:100,orderBy:{createdAt:"desc"}});
 const verified=(await Promise.all(rows.map((m:MediaItem)=>view(a,m)))).filter(Boolean);await confirmActor(prismadb,a);
 return reply({items:verified.slice((page-1)*limit,page*limit),total:verified.length,totalPages:Math.ceil(verified.length/limit)});
}catch(e){return boundaryError(e);}}
export async function POST(req:Request){try{
 const a=await actor(req),b=await body(req);if(b.isPublic===true)return problem(409,"Public media is not supported");
 const asset=await mediaAsset(a,b.url),url="/api/media/"+asset.objectKey,data=metadata(b);
 const id=createHash("sha256").update("uoc-media:"+asset.id).digest("hex").slice(0,24);
 const row=await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);
  if(!await db.uocStoredAsset.findFirst({where:{id:asset.id,teamId:a.teamId,ownerId:a.userId,state:"READY",documentId:asset.documentId,digest:asset.digest}})||!await db.documents.findFirst({where:{id:asset.documentId!,team_id:a.teamId,status:"ACTIVE",created_by_user:a.userId,key:asset.objectKey}}))return problem(409,"Media changed");
  const existing=await db.mediaItem.findUnique({where:{id}});
  if(existing){if(existing.uocTeamId!==a.teamId||existing.userId!==a.userId||existing.uocAssetId!==asset.id||existing.isPublic||existing.url!==url)return problem(409,"Media requires review");return existing;}
  const m=await db.mediaItem.create({data:{id,uocTeamId:a.teamId,uocAssetId:asset.id,userId:a.userId,url,filename:asset.name,mimeType:asset.mime,size:asset.bytes,isPublic:false,...data}});
  await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id,action:"PRIVATE_MEDIA_REGISTERED"}});return m;
 });return reply(await view(a,row));
}catch(e){return boundaryError(e);}}
async function own(a:MailboxActor,id:unknown){if(!isObjectId(id))return problem(400,"Invalid media ID");const row=await prismadb.mediaItem.findFirst({where:{id,...scope(a)}});if(!row||!await view(a,row))return problem(404,"Media unavailable");return row;}
export async function PUT(req:Request){try{
 const a=await actor(req),b=await body(req),row=await own(a,b.id);
 if(b.isPublic===true)return problem(409,"Public media is not supported");const data=metadata(b);
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const result=await db.mediaItem.updateMany({where:{id:row.id,...scope(a),url:row.url,uocAssetId:row.uocAssetId},data});if(result.count!==1)return problem(409,"Media changed");await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:row.id,action:"PRIVATE_MEDIA_UPDATED"}});});
 return reply(await view(a,await own(a,row.id)));
}catch(e){return boundaryError(e);}}
export async function DELETE(req:Request){try{const a=await actor(req);await own(a,new URL(req.url).searchParams.get("id"));return problem(409,"Media deletion requires retention review");}catch(e){return boundaryError(e);}}
