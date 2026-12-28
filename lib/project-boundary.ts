import {Prisma,ProjectStatus,type Boards,type ProjectMember} from "@prisma/client";
import {createHash} from "node:crypto";
import {prismadb} from "@/lib/prisma";
import {browserCampaignActor,confirmActor,problem,CampaignError,type DB} from "@/lib/campaign-policy";
import {mailboxBrowserActor} from "@/lib/mailbox-connection";
import type {MailboxActor} from "@/lib/mailbox-sync";
import {taskView} from "@/lib/v1-boundary";
import {isObjectId} from "@/lib/tenant-policy";
import {plain,color,safeLink,signature} from "@/lib/brand-boundary";
import {boundedJson,publicReply,publicError} from "@/lib/public-intake-boundary";
export const projectResponse=publicReply;
export async function projectHandler(req:Request,run:(a:MailboxActor)=>Promise<Response>,write=req.method!=="GET"){try{return await run(await browserCampaignActor(req,write));}catch(e){if(["P2025","P2034","P2002"].includes((e as {code?:string})?.code||""))return projectResponse({error:"Project changed; retry"},409);return publicError(e);}}
export const projectId=(v:unknown)=>isObjectId(v)?v:problem(400,"Invalid record ID");
export const projectScope=(a:MailboxActor):Prisma.BoardsWhereInput=>({team_id:a.teamId,...(a.isAdmin?{}:{OR:[{user:a.userId},{createdBy:a.userId},{sharedWith:{has:a.userId}},{project_members:{some:{user:a.userId,role:{in:["LEAD","MEMBER","VIEWER"]}}}}]})});
const required=(v:unknown,max:number)=>typeof v==="string"&&v.trim()&&plain(v,max)===v?v.trim():problem(400,"Invalid text");
const optional=(v:unknown,max:number)=>v==null||v===""?"":required(v,max);
function list(v:unknown,max=30){if(!Array.isArray(v)||v.length>max)return problem(400,"Invalid list");return Array.from(new Set(v.map(x=>required(x,256))));}
export async function boardAccess(db:DB,a:MailboxActor,value:unknown,mode:"read"|"manage"|"structure"="read"){
 const b=await db.boards.findFirst({where:{id:projectId(value),...projectScope(a)}});
 if(!b)return problem(404,"Project unavailable");
 if(mode!=="read"){
  if(b.status==="ARCHIVED")return problem(409,"Archived project is read-only");
  const owner=b.user===a.userId||b.createdBy===a.userId;
  if(!owner&&!a.isAdmin){
   if(mode!=="structure"||!await db.projectMember.findFirst({where:{project:b.id,user:a.userId,role:"LEAD"},select:{id:true}}))return problem(403,"Project management denied");
  }
 }
 return b;
}
export async function boardTouch(db:DB,a:MailboxActor,b:Boards){
 const touched=await db.boards.updateMany({where:{id:b.id,team_id:a.teamId,status:b.status,updatedAt:b.updatedAt},data:{updatedBy:a.userId,updatedAt:new Date()}});if(touched.count!==1)return problem(409,"Project changed");
}
const safeList=(v:string[])=>v.slice(0,30).map(s=>plain(s,256)).filter(Boolean);
export async function boardView(db:DB,a:MailboxActor,b:Boards,detail=true){
 const user=b.user?await db.users.findFirst({where:{id:b.user,team_id:a.teamId,userStatus:"ACTIVE"},select:{id:true,name:true}}):null;
 const base={id:b.id,v:b.v,title:plain(b.title,255),description:plain(b.description,5000),visibility:b.visibility==="public"?"public":"private",status:b.status,require_approval:b.require_approval,user:user?.id??null,createdAt:b.createdAt,updatedAt:b.updatedAt,position:b.position,icon:null,brand_logo_url:null,brand_primary_color:color(b.brand_primary_color)||null,assigned_user:user?{name:plain(user.name,128)}:null};
 return {...base,...(detail?{target_industries:safeList(b.target_industries),target_geos:safeList(b.target_geos),target_titles:safeList(b.target_titles),key_value_props:safeList(b.key_value_props),campaign_brief:plain(b.campaign_brief,10000),messaging_tone:plain(b.messaging_tone,40),meeting_link:safeLink(b.meeting_link),signature_template:signature(b.signature_template),watchers:b.watchers.includes(a.userId)?[a.userId]:[]}:{} )};
}
async function boardFields(b:Record<string,unknown>,brandOnly=false){
 const out:Record<string,unknown>={};
 const allow=brandOnly?["brand_logo_url","brand_primary_color"]:["id","title","description","visibility","brand_logo_url","brand_primary_color","target_industries","target_geos","target_titles","key_value_props","campaign_brief","messaging_tone","meeting_link","signature_template","require_approval","status","accountId","opportunityId","projectManagerId","startDate","endDate","budget","product_focus"];
 for(const k of Object.keys(b)){
  if(!allow.includes(k))return problem(400,"Unsupported project field");
  const v=b[k];if(k==="id")continue;
  if(["accountId","opportunityId","projectManagerId","startDate","endDate","budget","product_focus"].includes(k)){if(v!==undefined&&v!==null&&v!==""&&v!==0)return problem(409,"Project relation or budget requires separate review");continue;}
  if(k==="title"||k==="description")out[k]=required(v,k==="title"?255:5000);
  else if(k==="visibility"){if(v!=="private"&&v!=="public")return problem(400,"Invalid visibility");out[k]=v;}
  else if(k==="status"){if(typeof v!=="string"||!Object.values(ProjectStatus).includes(v as ProjectStatus)||v==="ARCHIVED")return problem(400,"Invalid status");out[k]=v;}
  else if(k==="require_approval"){if(typeof v!=="boolean")return problem(400,"Invalid approval setting");out[k]=v;}
  else if(["target_industries","target_geos","target_titles","key_value_props"].includes(k))out[k]=list(v);
  else if(k==="campaign_brief")out[k]=optional(v,10000);
  else if(k==="messaging_tone"){if(v!==""&&!(["formal","casual","technical"].includes(String(v))))return problem(400,"Invalid tone");out[k]=v;}
  else if(k==="meeting_link"){if(v!==""&&v!==null&&!safeLink(v))return problem(400,"Invalid meeting link");out[k]=safeLink(v)||null;}
  else if(k==="signature_template")out[k]=signature(v);
  else if(k==="brand_primary_color"){if(v!==""&&v!==null&&!color(v))return problem(400,"Invalid color");out[k]=color(v)||null;}
  else if(k==="brand_logo_url"){if(v!==null&&v!=="")return problem(409,"Verified private logo required");out[k]=null;}
 }
 return out;
}
const stable=(...s:string[])=>createHash("sha256").update(JSON.stringify(s)).digest("hex").slice(0,24);
const audit=(db:DB,a:MailboxActor,id:string,action:string)=>db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id,action}});
export async function listBoards(a:MailboxActor,discover=false){
 const where=discover&&!a.isAdmin?{team_id:a.teamId,OR:[{visibility:"public"},projectScope(a)]}:projectScope(a);
 const rows:Boards[]=await prismadb.boards.findMany({where,take:200,orderBy:{updatedAt:"desc"}});
 const out=[];for(const b of rows){let detail=true;try{await boardAccess(prismadb,a,b.id);}catch{detail=false;}if(!detail&&(!discover||b.visibility!=="public"))continue;out.push(await boardView(prismadb,a,b,detail));}
 await confirmActor(prismadb,a);return out;
}
export async function createBoard(req:Request,a:MailboxActor){
 const b=await boundedJson(req),data=await boardFields(b),title=required(data.title,255),description=required(data.description,5000);
 const result=await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);
  const last=await db.boards.findFirst({where:{team_id:a.teamId},orderBy:{position:"desc"},select:{position:true}});
  const brand=await db.teamBrandIdentity.findMany({where:{team_id:a.teamId,is_default:true},take:2});
  if(brand.length===1){const v=brand[0];if(!Array.isArray(data.target_industries)||!data.target_industries.length)data.target_industries=plain(v.industry,256)?plain(v.industry,256).split(",").map(s=>s.trim()).filter(Boolean).slice(0,30):[];if(!Array.isArray(data.target_geos)||!data.target_geos.length)data.target_geos=plain(v.location,256)?[plain(v.location,256)]:[];if(!data.campaign_brief)data.campaign_brief=plain(v.mission_statement,10000);if(!Array.isArray(data.key_value_props)||!data.key_value_props.length)data.key_value_props=safeList(v.competitive_advantages||[]);}
  const row=await db.boards.create({data:{v:0,visibility:"private",status:"DRAFT",...data,title,description,team_id:a.teamId,user:a.userId,createdBy:a.userId,sharedWith:[a.userId],watchers:[],position:Math.max(0,(last?.position??-1)+1)}});
  await db.sections.create({data:{v:0,board:row.id,title:"Backlog",position:0}});
  await db.projectMember.create({data:{id:stable("project-member",row.id,a.userId),project:row.id,user:a.userId,assignedBy:a.userId,role:"LEAD"}});
  await audit(db,a,row.id,"PROJECT_CREATED");return boardView(db,a,row);
 });return projectResponse({newBoard:result});
}
export async function updateBoard(req:Request,a:MailboxActor,value?:unknown,brandOnly=false){
 const b=await boundedJson(req),data=await boardFields(b,brandOnly),id=projectId(value??b.id);
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const row=await boardAccess(db,a,id,"manage");const n=await db.boards.updateMany({where:{id:row.id,team_id:a.teamId,updatedAt:row.updatedAt,status:row.status},data:{...data,updatedBy:a.userId}});if(n.count!==1)return problem(409,"Project changed");await audit(db,a,id,brandOnly?"PROJECT_BRAND_UPDATED":"PROJECT_UPDATED");});
 return projectResponse({ok:true,message:"Project updated"});
}
export async function archiveBoard(a:MailboxActor,value:unknown){
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const b=await boardAccess(db,a,value,"manage");const n=await db.boards.updateMany({where:{id:b.id,team_id:a.teamId,updatedAt:b.updatedAt,status:b.status},data:{status:"ARCHIVED",updatedBy:a.userId}});if(n.count!==1)return problem(409,"Project changed");await audit(db,a,b.id,"PROJECT_ARCHIVED");});return projectResponse({message:"Project archived; records retained"});
}
export async function boardSummary(a:MailboxActor,value:unknown,brandOnly=false){
 const b=await boardAccess(prismadb,a,value),data=await boardView(prismadb,a,b);await confirmActor(prismadb,a);
 return projectResponse(brandOnly?{brand_logo_url:data.brand_logo_url,brand_primary_color:data.brand_primary_color}:data);
}
async function memberView(db:DB,a:MailboxActor,m:ProjectMember){
 const u=m.user?await db.users.findFirst({where:{id:m.user,team_id:a.teamId,userStatus:"ACTIVE"},select:{id:true,name:true,email:true}}):null;
 if(!u||!["LEAD","MEMBER","VIEWER"].includes(m.role))return null;
 return {id:m.id,user:u.id,role:m.role,assignedAt:m.assignedAt,member:{id:u.id,name:plain(u.name,128),email:u.email,avatar:null}};
}
export async function members(a:MailboxActor,value:unknown){
 const b=await boardAccess(prismadb,a,value),rows:ProjectMember[]=await prismadb.projectMember.findMany({where:{project:b.id},take:200,orderBy:{assignedAt:"desc"}});
 const out=[];for(const r of rows){const m=await memberView(prismadb,a,r);if(m)out.push(m);}await confirmActor(prismadb,a);return projectResponse({members:out});
}
export async function assignMember(req:Request,a:MailboxActor,value:unknown){
 const b=await boundedJson(req),uid=projectId(b.userId),role=b.role??"MEMBER";if(!["LEAD","MEMBER","VIEWER"].includes(String(role))||Object.keys(b).some(k=>!["userId","role"].includes(k)))return problem(400,"Invalid membership");
 const row=await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const p=await boardAccess(db,a,value,"manage");
  const user=await db.users.findFirst({where:{id:uid,team_id:a.teamId,userStatus:"ACTIVE",mustChangePassword:false},select:{id:true,team_role:true}});if(!user)return problem(404,"Member unavailable");
  if(uid===p.user||uid===p.createdBy||uid===a.userId)return problem(409,"Project owner membership retained");
  if(user.team_role==="VIEWER"&&role!=="VIEWER")return problem(403,"Role exceeds account permissions");
  const existing=await db.projectMember.findMany({where:{project:p.id,user:uid},take:2});if(existing.length)return problem(409,"Membership already exists or requires review");
  await boardTouch(db,a,p);const m=await db.projectMember.create({data:{id:stable("project-member",p.id,uid),project:p.id,user:uid,role:String(role),assignedBy:a.userId}});await audit(db,a,m.id,"PROJECT_MEMBER_ASSIGNED");return memberView(db,a,m);
 });return projectResponse({member:row},201);
}
export async function removeMember(a:MailboxActor,value:unknown,member:unknown){
 await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const p=await boardAccess(db,a,value,"manage");
  const m=await db.projectMember.findFirst({where:{id:projectId(member),project:p.id}});if(!m?.user||!await db.users.findFirst({where:{id:m.user,team_id:a.teamId},select:{id:true}}))return problem(404,"Membership unavailable");
  if(m.user===p.user||m.user===p.createdBy)return problem(409,"Project owner membership retained");
  const n=await db.boards.updateMany({where:{id:p.id,team_id:a.teamId,updatedAt:p.updatedAt,status:p.status},data:{sharedWith:{set:p.sharedWith.filter(x=>x!==m.user)},watchers:{set:p.watchers.filter(x=>x!==m.user)},updatedBy:a.userId}});if(n.count!==1)return problem(409,"Project changed");
  await db.projectMember.deleteMany({where:{project:p.id,user:m.user}});await audit(db,a,m.id,"PROJECT_MEMBER_REVOKED");
 });return projectResponse({success:true});
}
export async function watchBoard(a:MailboxActor,value:unknown,watch:boolean){
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const p=await boardAccess(db,a,value);
  const next=watch?Array.from(new Set([...p.watchers,a.userId])):p.watchers.filter(x=>x!==a.userId);if(next.length>200)return problem(409,"Watcher limit");
  const n=await db.boards.updateMany({where:{id:p.id,team_id:a.teamId,updatedAt:p.updatedAt},data:{watchers:{set:next},updatedBy:a.userId}});if(n.count!==1)return problem(409,"Project changed");await audit(db,a,p.id,watch?"PROJECT_WATCHED":"PROJECT_UNWATCHED");
 });return projectResponse({message:watch?"Project watched":"Project unwatched"});
}
export async function assignments(a:MailboxActor){
 const rows:ProjectMember[]=await prismadb.projectMember.findMany({where:{user:a.userId,board:{is:{team_id:a.teamId}},role:{in:["LEAD","MEMBER","VIEWER"]}},take:200,orderBy:{assignedAt:"desc"}});
 const projects=[];for(const m of rows){try{const b=await boardAccess(prismadb,a,m.project);projects.push({id:b.id,title:plain(b.title,255),description:plain(b.description,5000),status:b.status,role:m.role,assignedAt:m.assignedAt});}catch{}}
 await confirmActor(prismadb,a);return projectResponse({projects});
}
export async function projectSections(db:DB,a:MailboxActor,value:unknown){
 const b=await boardAccess(db,a,value);return db.sections.findMany({where:{board:b.id},take:100,orderBy:{position:"asc"},select:{id:true,v:true,board:true,title:true,position:true}});
}
async function sectionAccess(db:DB,a:MailboxActor,value:unknown){
 const s=await db.sections.findUnique({where:{id:projectId(value)}});if(!s)return problem(404,"Section unavailable");const b=await boardAccess(db,a,s.board,"structure");return{s,b};
}
export async function createSection(req:Request,a:MailboxActor,value:unknown){
 const body=await boundedJson(req),title=required(body.title,128);
 const row=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const b=await boardAccess(db,a,value,"structure");await boardTouch(db,a,b);const count=await db.sections.count({where:{board:b.id}});if(count>=100)return problem(409,"Section limit");const last=await db.sections.findFirst({where:{board:b.id},orderBy:{position:"desc"},select:{position:true}});const s=await db.sections.create({data:{v:0,board:b.id,title,position:(last?.position??-1)+1}});await audit(db,a,s.id,"PROJECT_SECTION_CREATED");return s;});return projectResponse({newsecton:row});
}
export async function renameSection(req:Request,a:MailboxActor,value:unknown){
 const body=await boundedJson(req),title=required(body.newTitle,128);
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const {s,b}=await sectionAccess(db,a,value);await boardTouch(db,a,b);await db.sections.update({where:{id:s.id,board:b.id},data:{title}});await audit(db,a,s.id,"PROJECT_SECTION_RENAMED");});return projectResponse({message:"Section renamed"});
}
export async function removeSection(a:MailboxActor,value:unknown){
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const {s,b}=await sectionAccess(db,a,value);await boardTouch(db,a,b);if(await db.uocProjectDocumentLink.count({where:{sectionId:s.id}}))return problem(409,"Section records retained; move tasks before removing");const removed=await db.sections.deleteMany({where:{id:s.id,board:b.id,tasks:{none:{}}}});if(removed.count!==1)return problem(409,"Section records retained; move tasks before removing");await audit(db,a,s.id,"PROJECT_EMPTY_SECTION_REMOVED");});return projectResponse({message:"Empty section removed"});
}
export async function reorderSections(req:Request,a:MailboxActor){
 const body=await boundedJson(req),items=body.list;if(!Array.isArray(items)||!items.length||items.length>100)return problem(400,"Invalid section order");const ids=items.map(x=>projectId(x?.id));if(new Set(ids).size!==ids.length)return problem(400,"Duplicate sections");
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const {b}=await sectionAccess(db,a,ids[0]);await boardTouch(db,a,b);const all=await db.sections.findMany({where:{board:b.id},take:101,select:{id:true}});if(all.length!==ids.length||!all.every(s=>ids.includes(s.id)))return problem(409,"Complete single-project section order required");for(let i=0;i<ids.length;i++)await db.sections.update({where:{id:ids[i],board:b.id},data:{position:i}});await audit(db,a,b.id,"PROJECT_SECTIONS_REORDERED");});return projectResponse({message:"Sections reordered"});
}
/** Server page data shares the actual project permission, not a caller-supplied user ID. */
export async function boardPageData(value:unknown){
 const a=await mailboxBrowserActor();if(!a)return {board:null,sections:[]};
 try{const b=await boardAccess(prismadb,a,value),sections=await projectSections(prismadb,a,value),out=[];
 for(const s of sections){
  const tasks=await prismadb.tasks.findMany({where:{team_id:a.teamId,section:s.id},take:200,orderBy:{position:"desc"}});
  const visible=[];for(const t of tasks){try{await taskView(prismadb,a,t);}catch{continue;}const u=t.user?await prismadb.users.findFirst({where:{id:t.user,team_id:a.teamId,userStatus:"ACTIVE"},select:{id:true,name:true}}):null;if(t.user&&!u)continue;visible.push({id:t.id,section:t.section,position:t.position,priority:plain(t.priority,40),user:t.user,taskStatus:t.taskStatus,dueDateAt:t.dueDateAt,createdAt:t.createdAt,updatedAt:t.updatedAt,title:plain(t.title,512),content:plain(t.content,10000),assigned_user:u?{id:u.id,name:plain(u.name,128),avatar:null}:null,documentIDs:[],tags:null});}
  out.push({...s,title:plain(s.title,128),tasks:visible});
 }
 await confirmActor(prismadb,a);return {board:await boardView(prismadb,a,b),sections:out};
 }catch{return {board:null,sections:[]};}
}
