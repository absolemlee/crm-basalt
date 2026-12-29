import type {Boards,Tasks,Sections,Prisma} from "@prisma/client";
import {prismadb} from "@/lib/prisma";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
import {mailboxBrowserActor} from "@/lib/mailbox-connection";
import {boardAccess,boardTouch,projectId,projectResponse} from "@/lib/project-boundary";
import {taskView} from "@/lib/v1-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {plain} from "@/lib/brand-boundary";
import {documentView} from "@/lib/document-policy";
import {validProjectLink} from "@/lib/project-document-policy";

const audit=(db:DB,a:MailboxActor,id:string,action:string)=>db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id,action}});
const text=(v:unknown,max:number,empty=false)=>typeof v==="string"&&plain(v,max)===v&&(empty||v.trim())?v:problem(400,"Invalid task text");
const status=(v:unknown)=>v==="ACTIVE"||v==="PENDING"||v==="COMPLETE"?v:problem(400,"Invalid task status");
async function writer(db:DB,a:MailboxActor,b:Boards){
 if(b.status==="ARCHIVED")return problem(409,"Archived project is read-only");
 if(a.isAdmin||b.user===a.userId||b.createdBy===a.userId)return true;
 const membership=await db.projectMember.findFirst({where:{project:b.id,user:a.userId,role:{in:["MEMBER","LEAD"]}}});
 if(!membership)return problem(403,"Task write denied");
 return membership.role==="LEAD";
}
async function section(db:DB,a:MailboxActor,id:unknown,b:Boards){
 const s=await db.sections.findFirst({where:{id:projectId(id),board:b.id}});if(!s)return problem(404,"Section unavailable");return s;
}
async function assignee(db:DB,a:MailboxActor,id:unknown,b:Boards|null){
 const uid=projectId(id);
 if(!await db.users.findFirst({where:{id:uid,team_id:a.teamId,userStatus:"ACTIVE",mustChangePassword:false,team_role:{not:"VIEWER"}},select:{id:true}}))return problem(404,"Assignee unavailable");
 if(b&&uid!==b.user&&uid!==b.createdBy&&!await db.projectMember.findFirst({where:{project:b.id,user:uid,role:{in:["MEMBER","LEAD"]}}}))return problem(404,"Assignee unavailable");
 return uid;
}
export async function taskAccess(db:DB,a:MailboxActor,id:unknown,write=false){
 const t=await db.tasks.findFirst({where:{id:projectId(id),team_id:a.teamId}});if(!t)return problem(404,"Task unavailable");
 await taskView(db,a,t);
 let b:Boards|null=null,manage=a.isAdmin;
 if(t.section){const s=await db.sections.findUnique({where:{id:t.section}});if(!s)return problem(404,"Task unavailable");b=await boardAccess(db,a,s.board);if(write)manage=await writer(db,a,b);}
 else if(!a.isAdmin&&t.user!==a.userId&&t.createdBy!==a.userId)return problem(404,"Task unavailable");
 if(write&&!manage&&t.user!==a.userId&&t.createdBy!==a.userId)return problem(403,"Task write denied");
 return {t,b,manage};
}
async function projection(db:DB,a:MailboxActor,t:Tasks,b:Boards|null){
 const v=await taskView(db,a,t),u=t.user?await db.users.findFirst({where:{id:t.user,team_id:a.teamId,userStatus:"ACTIVE"},select:{id:true,name:true}}):null;
 const s=t.section?await db.sections.findFirst({where:{id:t.section,board:b?.id},select:{id:true,title:true,board:true}}):null;
 return {...v,v:t.v,position:t.position,section:t.section,lastEditedAt:t.lastEditedAt,assigned_section:s?{...s,title:plain(s.title,128)}:null,assigned_user:u?{id:u.id,name:plain(u.name,128)}:null,board:b?{id:b.id,title:plain(b.title,255)}:null,documentIDs:[] as string[],tags:null};
}
export async function getVisibleTask(a:MailboxActor,id:unknown){const {t,b}=await taskAccess(prismadb,a,id);const out=await projection(prismadb,a,t,b);await confirmActor(prismadb,a);await taskAccess(prismadb,a,id);return out;}
export async function visibleTasks(a:MailboxActor,user?:string){
 const rows:Tasks[]=await prismadb.tasks.findMany({where:{team_id:a.teamId,...(user?{user}:{} )},take:500,orderBy:{createdAt:"desc"}});
 const out=[];for(const row of rows){try{const {t,b}=await taskAccess(prismadb,a,row.id);out.push(await projection(prismadb,a,t,b));}catch{}}
 await confirmActor(prismadb,a);return out;
}
function fields(body:Record<string,unknown>){
 const allowed=["title","content","priority","dueDateAt","dueTime","taskStatus","user","board","boardId","section","id","accountId","opportunityId","leadId","contactId"];
 if(Object.keys(body).some(k=>!allowed.includes(k)))return problem(400,"Unsupported task field");
 if(["accountId","opportunityId","leadId","contactId"].some(k=>body[k]!=null&&body[k]!==""))return problem(409,"Task relationships require separate review");
 const data:Prisma.TasksUncheckedUpdateInput={};
 if(body.title!==undefined)data.title=text(body.title,512);
 if(body.content!==undefined)data.content=text(body.content??"",10000,true);
 if(body.priority!==undefined)data.priority=text(body.priority,32);
 if(body.taskStatus!=null)data.taskStatus=status(body.taskStatus);
 if(body.dueDateAt!==undefined){if(body.dueDateAt===null||body.dueDateAt==="")data.dueDateAt=null;else{if(typeof body.dueDateAt!=="string"||!Number.isFinite(Date.parse(body.dueDateAt)))return problem(400,"Invalid due date");data.dueDateAt=new Date(body.dueDateAt);}}
 return data;
}
export async function createProjectTask(req:Request,a:MailboxActor,boardId?:string){
 const body=await boundedJson(req),data=fields(body);
 return projectResponse(await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const bid=boardId??body.board??body.boardId;let b:Boards|null=null,s=null,manage=a.isAdmin;
  if(boardId&&((body.board&&body.board!==boardId)||(body.boardId&&body.boardId!==boardId)))return problem(409,"Cross-project request denied");
  if(bid){b=await boardAccess(db,a,bid);manage=await writer(db,a,b);await boardTouch(db,a,b);s=body.section?await section(db,a,body.section,b):await db.sections.findFirst({where:{board:b.id},orderBy:{position:"asc"}});if(!s)return problem(409,"Project requires a section");}
  else if(body.section)return problem(400,"Project required");
  const uid=await assignee(db,a,body.user??a.userId,b);if(!manage&&uid!==a.userId)return problem(403,"Task assignment denied");
  const last=s?await db.tasks.findFirst({where:{team_id:a.teamId,section:s.id},orderBy:{position:"desc"},select:{position:true}}):null;
  const t=await db.tasks.create({data:{v:0,position:(last?.position??-1)+1,priority:"normal",taskStatus:"ACTIVE",...(data as Partial<Prisma.TasksUncheckedCreateInput>),title:typeof data.title==="string"?data.title:"New task",team_id:a.teamId,section:s?.id??null,user:uid,createdBy:a.userId,updatedBy:a.userId,documentIDs:[]}});
  await audit(db,a,t.id,"PROJECT_TASK_CREATED");return projection(db,a,t,b);
 }));
}
async function updateTx(db:DB,a:MailboxActor,id:unknown,body:Record<string,unknown>){
 await confirmActor(db,a);const {t,b,manage}=await taskAccess(db,a,id,true),data=fields(body);
 if((body.board&&body.board!==b?.id)||(body.boardId&&body.boardId!==b?.id))return problem(409,"Cross-project move denied");
 if(body.user!==undefined&&body.user!==t.user){if(!manage)return problem(403,"Task assignment denied");data.user=await assignee(db,a,body.user,b);}
 if(b){
  await boardTouch(db,a,b);
  if(body.section&&body.section!==t.section){
   if(t.documentIDs.length||await db.uocProjectDocumentLink.count({where:{taskId:t.id}}))return problem(409,"Document-linked task cannot move");
   data.section=(await section(db,a,body.section,b)).id;
  }else if(body.taskStatus&&body.taskStatus!==t.taskStatus&&!t.documentIDs.length&&!await db.uocProjectDocumentLink.count({where:{taskId:t.id}})){
   const sections:Sections[]=await db.sections.findMany({where:{board:b.id},orderBy:{position:"asc"},take:100});
   const target=body.taskStatus==="COMPLETE"?sections.find(s=>/complete|done/i.test(s.title)):body.taskStatus==="ACTIVE"?sections.find(s=>/progress|doing|to do|backlog/i.test(s.title)):null;
   if(target)data.section=target.id;
  }
 }else if(body.section)return problem(409,"Standalone task cannot move to project");
 const n=await db.tasks.updateMany({where:{id:t.id,team_id:a.teamId,updatedAt:t.updatedAt},data:{...data,updatedBy:a.userId}});if(n.count!==1)return problem(409,"Task changed");
 await audit(db,a,t.id,"PROJECT_TASK_UPDATED");
}
export async function updateProjectTask(a:MailboxActor,id:unknown,body:Record<string,unknown>){await prismadb.$transaction((db:DB)=>updateTx(db,a,id,body));return projectResponse({status:200});}
export async function retainTask(a:MailboxActor,id:unknown){await taskAccess(prismadb,a,id,true);return projectResponse({error:"Task and comments retained pending an approved archive policy"},409);}
export async function reorderTasks(req:Request,a:MailboxActor){
 const x=await boundedJson(req),src=projectId(x.resourceSectionId),dst=projectId(x.destinationSectionId);
 const ids=(v:unknown)=>Array.isArray(v)&&v.length<=200?v.map(i=>projectId(i?.id)):problem(400,"Invalid task order");
 const left=src===dst?[]:ids(x.resourceList),right=ids(x.destinationList),all=[...left,...right];if(new Set(all).size!==all.length)return problem(400,"Duplicate task IDs");
 await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const s=await db.sections.findUnique({where:{id:src}});if(!s)return problem(404,"Section unavailable");
  const b=await boardAccess(db,a,s.board,"structure"),dest=await section(db,a,dst,b);await boardTouch(db,a,b);
  const rows:Tasks[]=await db.tasks.findMany({where:{section:{in:[src,dst]}},take:401});
  if(rows.length!==all.length||!rows.every(t=>t.team_id===a.teamId&&all.includes(t.id)))return problem(409,"Complete single-project task order required");
  for(const t of rows)await taskAccess(db,a,t.id,true);
  for(const [sid,list] of [[src,left],[dst,right]] as const){for(let i=0;i<list.length;i++){
   const t=rows.find(r=>r.id===list[i])!;if(t.section!==sid&&(t.documentIDs.length||await db.uocProjectDocumentLink.count({where:{taskId:t.id}})))return problem(409,"Document-linked task cannot move");
   await db.tasks.update({where:{id:t.id,team_id:a.teamId},data:{section:sid,position:list.length-i-1,updatedBy:a.userId,...(sid===dest.id&&/complete|done/i.test(dest.title)?{taskStatus:"COMPLETE"}:{})}});
  }}await audit(db,a,b.id,"PROJECT_TASKS_REORDERED");
 });return projectResponse({message:"Task positions updated"});
}
export async function addTaskComment(req:Request,a:MailboxActor,id:unknown){
 const body=await boundedJson(req),comment=text(body.comment,4000);if(Object.keys(body).some(k=>k!=="comment"))return problem(400,"Unsupported comment field");
 return projectResponse(await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const {t,b}=await taskAccess(db,a,id,true);if(b)await boardTouch(db,a,b);const c=await db.tasksComments.create({data:{v:0,task:t.id,user:a.userId,comment,uocTaskKind:"PROJECT"}});await audit(db,a,t.id,"PROJECT_TASK_COMMENT_CREATED");return {id:c.id,comment,createdAt:c.createdAt};}));
}
export async function taskComments(a:MailboxActor,id:unknown){
 const {t}=await taskAccess(prismadb,a,id),rows=await prismadb.tasksComments.findMany({where:{task:t.id,uocTaskKind:"PROJECT"},take:200,orderBy:{createdAt:"desc"}}),out=[];
 for(const c of rows){if(!c.user||c.assigned_crm_account_task)continue;const u=await prismadb.users.findFirst({where:{id:c.user,team_id:a.teamId},select:{id:true,name:true}});if(u)out.push({id:c.id,comment:plain(c.comment,4000),createdAt:c.createdAt,assigned_user:{id:u.id,name:plain(u.name,128),avatar:null}});}
 await confirmActor(prismadb,a);return out;
}
export async function taskDocuments(a:MailboxActor,id:unknown){
 const {t,b}=await taskAccess(prismadb,a,id);if(!b)return [];
 const links=await prismadb.uocProjectDocumentLink.findMany({where:{taskId:t.id,projectId:b.id,teamId:a.teamId},take:100}),out=[];
 for(const l of links){const doc=await prismadb.documents.findFirst({where:{id:l.documentId,team_id:a.teamId}}),asset=await prismadb.uocStoredAsset.findFirst({where:{id:l.assetId,teamId:a.teamId}});if(doc&&asset&&await validProjectLink(prismadb,a,doc,asset,l))out.push(await documentView(a,doc,[t.id]));}
 await confirmActor(prismadb,a);return out;
}
export async function serverTask<T>(empty:T,fn:(a:MailboxActor)=>Promise<T>){try{const a=await mailboxBrowserActor();return a?await fn(a):empty;}catch{return empty;}}
