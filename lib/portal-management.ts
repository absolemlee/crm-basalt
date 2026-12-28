import {randomBytes} from "node:crypto";
import {NextResponse} from "next/server";
import {prismadb} from "@/lib/prisma";
import {browserCampaignActor,campaignBody,campaignError,problem,confirmActor,type DB} from "@/lib/campaign-policy";
import {requireManager,managedPortal,noStore} from "@/lib/portal-access";
import {isObjectId} from "@/lib/tenant-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
const reserved=new Set(["demo","preview","admin","api","static","assets","login","logout","signup","register","settings","dashboard","profile","help","support","about","terms","privacy","contact","blog","docs"]);
const slugFor=(name:string)=>(name.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,35)||"portal")+"-"+randomBytes(6).toString("hex");
const count={_count:{select:{recipients:true,messages:true}}} as const;
async function actorFor(req:Request,teamId?:string,mutation=true){
 const a=await browserCampaignActor(req,mutation);requireManager(a);
 if(teamId!==undefined&&(!isObjectId(teamId)||teamId!==a.teamId))return problem(403,"Tenant unavailable");
 return a;
}
async function list(a:MailboxActor,project?:string|null){
 if(project&&!isObjectId(project))return problem(400,"Invalid project");
 return prismadb.crm_Message_Portal.findMany({where:{team_id:a.teamId,...(project?{project}:{}),OR:[{project:null},{project:{isSet:false}},{assigned_project:{is:{team_id:a.teamId}}}]},include:count,orderBy:{createdAt:"desc"},take:100});
}
function color(x:unknown,fallback:string){if(x===undefined||x===null)return fallback;if(typeof x!=="string"||!/^#[0-9a-f]{6}$/i.test(x))return problem(400,"Invalid color");return x;}
function str(x:unknown,max:number){if(x===undefined||x===null)return null;if(typeof x!=="string"||x.length>max)return problem(400,"Invalid portal text");return x;}
async function dataFor(db:DB,a:MailboxActor,b:any){
 if(b.team_id!==undefined&&b.team_id!==a.teamId)return problem(403,"Tenant override denied");
 const project=b.projectId??b.project_id??b.project??null;
 if(project!==null&&(!isObjectId(project)||!await db.boards.findFirst({where:{id:project,team_id:a.teamId},select:{id:true}})))return problem(404,"Project unavailable");
 const name=str(b.name??b.portalName??b.portal_name,150);
 if(!name?.trim())return problem(400,"Portal name required");
 const logo=str(b.logo_url??b.logoUrl,2000);
 if(logo){try{const url=new URL(logo);if(url.protocol!=="https:"||url.username||url.password)return problem(400,"Invalid logo URL");}catch{return problem(400,"Invalid logo URL");}}
 const mode=b.theme_mode??"AUTO";if(!["AUTO","LIGHT","DARK"].includes(mode))return problem(400,"Invalid theme");
 const blur=b.background_blur??20;if(!Number.isInteger(blur)||blur<0||blur>100)return problem(400,"Invalid blur");
 return{portal_name:name,project,logo_url:logo,logo_type:b.logo_type==="project_symbol"?"project_symbol":"custom",
 primary_color:color(b.primary_color??b.primaryColor,"#14b8a6"),secondary_color:color(b.secondary_color??b.secondaryColor,"#f5f5f5"),accent_color:color(b.accent_color??b.accentColor,"#10b981"),
 welcome_message:str(b.welcome_message??b.welcomeMessage,2000),show_sender_info:(b.show_sender_info??b.showSenderInfo)!==false,theme_mode:mode as "AUTO"|"LIGHT"|"DARK",
 dark_primary_color:color(b.dark_primary_color,"#14b8a6"),dark_secondary_color:color(b.dark_secondary_color,"#1f2937"),dark_accent_color:color(b.dark_accent_color,"#10b981"),enable_glass_effect:b.enable_glass_effect!==false,background_blur:blur};
}
export async function portalList(req:Request,teamId?:string,single=false){
 try{const a=await actorFor(req,teamId,false);const rows=await list(a,new URL(req.url).searchParams.get("projectId"));return NextResponse.json(single?{portal:rows[0]||null}:{portals:rows.map((p:any)=>({...p,slug:p.portal_slug,name:p.portal_name}))},{headers:noStore});}catch(e){return campaignError(e);}
}
export async function portalSave(req:Request,teamId?:string,single=false){
 try{
  const a=await actorFor(req,teamId),b=await campaignBody(req);
  return await prismadb.$transaction(async(db:DB)=>{
   await confirmActor(db,a);const data=await dataFor(db,a,b);
   const existing=single?await db.crm_Message_Portal.findMany({where:{team_id:a.teamId},take:2}):[];
   if(existing.length>1)return problem(409,"Choose a specific portal");
   let p;
   if(existing.length===1){
    await managedPortal(db,a,existing[0].id);
    // Existing audiences cannot be transferred to a different project.
    if(existing[0].project!==data.project)return problem(409,"Project reassignment requires review");
    p=await db.crm_Message_Portal.update({where:{id:existing[0].id,team_id:a.teamId},data,include:count});
   }else{
    if(data.project&&await db.crm_Message_Portal.findFirst({where:{team_id:a.teamId,project:data.project},select:{id:true}}))return problem(409,"Portal already exists for project");
    const slug=b.custom_slug??b.slug??slugFor(data.portal_name);
    if(typeof slug!=="string"||! /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/.test(slug)||reserved.has(slug))return problem(400,"Invalid or reserved slug");
    if(await db.crm_Message_Portal.findUnique({where:{portal_slug:slug},select:{id:true}}))return problem(409,"Portal slug unavailable");
    p=await db.crm_Message_Portal.create({data:{...data,team_id:a.teamId,portal_slug:slug},include:count});
   }
   await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:p.id,action:"MESSAGE_PORTAL_CONFIG_UPDATED"}});
   return NextResponse.json({portal:{...p,slug:p.portal_slug,name:p.portal_name}},{headers:noStore});
  });
 }catch(e){return campaignError(e);}
}
export async function portalRegenerate(req:Request,teamId:string){
 try{const a=await actorFor(req,teamId);
  return await prismadb.$transaction(async(db:DB)=>{
   await confirmActor(db,a);
   const rows=await db.crm_Message_Portal.findMany({where:{team_id:a.teamId},take:2});
   if(rows.length!==1)return problem(409,"Choose a specific portal");
   const p=await managedPortal(db,a,rows[0].id);
   const portal=await db.crm_Message_Portal.update({where:{id:p.id,team_id:a.teamId},data:{portal_slug:slugFor(p.portal_name||"portal")},include:count});
   await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:p.id,action:"MESSAGE_PORTAL_SLUG_ROTATED"}});
   return NextResponse.json({portal},{headers:noStore});
  });
 }catch(e){return campaignError(e);}
}
