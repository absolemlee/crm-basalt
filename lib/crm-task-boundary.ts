import type {crm_Accounts_Tasks,crm_Accounts,Documents,UocStoredAsset} from "@prisma/client";
import {prismadb} from "@/lib/prisma";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
import {projectId,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {plain} from "@/lib/brand-boundary";
import {isTenantManager,normalizedTeamRole} from "@/lib/tenant-policy";
import {ownerDocScope} from "@/lib/project-document-policy";
import {documentView} from "@/lib/document-policy";
import {authorizedAsset} from "@/lib/private-storage";

const live={OR:[{uocArchivedAt:null},{uocArchivedAt:{isSet:false}}]};
const audit=(db:DB,a:MailboxActor,id:string,action:string)=>db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id,action}});
const txt=(v:unknown,max:number,empty=false)=>typeof v==="string"&&plain(v,max)===v&&(empty||v.trim())?v:problem(400,"Invalid task text");
function fields(x:Record<string,unknown>,allowed:string[]){if(Object.keys(x).some(k=>!allowed.includes(k)))return problem(400,"Unsupported task field");}
async function accountAccess(db:DB,a:MailboxActor,id:unknown,write=false){
 const c=await db.crm_Accounts.findFirst({where:{id:projectId(id),team_id:a.teamId,...(a.isAdmin?{}:{OR:[{assigned_to:a.userId},{createdBy:a.userId}]})}});
 if(!c)return problem(404,"Account unavailable");
 if(write&&String(c.status).toLowerCase()==="archived")return problem(409,"Archived account is read-only");
 return c;
}
async function accountTouch(db:DB,a:MailboxActor,c:crm_Accounts){
 const r=await db.crm_Accounts.updateMany({where:{id:c.id,team_id:a.teamId,updatedAt:c.updatedAt},data:{updatedBy:a.userId,updatedAt:new Date()}});if(r.count!==1)return problem(409,"Account changed");
}
async function localUser(db:DB,a:MailboxActor,id:string|null){
 if(!id)return null;return db.users.findFirst({where:{id,team_id:a.teamId,userStatus:"ACTIVE"},select:{id:true,name:true,team_role:true,is_admin:true,is_account_admin:true,mustChangePassword:true}});
}
async function assignable(db:DB,a:MailboxActor,c:crm_Accounts,id:unknown){
 const uid=projectId(id),u=await localUser(db,a,uid);
 if(!u||u.mustChangePassword||!["MEMBER","OWNER","ADMIN","SUPER_ADMIN","PLATFORM_ADMIN"].includes(normalizedTeamRole(u)))return problem(404,"Assignee unavailable");
 if(uid!==c.assigned_to&&uid!==c.createdBy&&!isTenantManager(u))return problem(404,"Assignee needs current account access");
 return uid;
}
export async function crmTaskAccess(db:DB,a:MailboxActor,id:unknown,write=false){
 const t=await db.crm_Accounts_Tasks.findFirst({where:{id:projectId(id),team_id:a.teamId}});
 if(!t?.account)return problem(404,"Task unavailable");
 const c=await accountAccess(db,a,t.account,write);
 if(t.user&&!await localUser(db,a,t.user))return problem(404,"Task assignee unavailable");
 if(write&&t.uocArchivedAt)return problem(409,"Archived task is read-only");
 return {t,c};
}
async function touchTask(db:DB,a:MailboxActor,t:crm_Accounts_Tasks){
 const n=await db.crm_Accounts_Tasks.updateMany({where:{id:t.id,team_id:a.teamId,account:t.account,updatedAt:t.updatedAt,...live},data:{updatedBy:a.userId,updatedAt:new Date()}});if(n.count!==1)return problem(409,"Task changed");
}
async function taskView(db:DB,a:MailboxActor,t:crm_Accounts_Tasks){
 const [u,creator,editor]=await Promise.all([localUser(db,a,t.user),localUser(db,a,t.createdBy),localUser(db,a,t.updatedBy)]);
 if(t.user&&!u)return problem(404,"Task assignee unavailable");
 return {id:t.id,v:t.v,title:plain(t.title,512),content:plain(t.content,10000),priority:plain(t.priority,32),taskStatus:t.taskStatus,user:u?.id??null,account:t.account,team_id:a.teamId,createdBy:creator?.id??null,updatedBy:editor?.id??null,createdAt:t.createdAt,updatedAt:t.updatedAt,dueDateAt:t.dueDateAt,likes:null,tags:null,uocArchivedAt:t.uocArchivedAt,assigned_user:u?{id:u.id,name:plain(u.name,128)}:null};
}
export async function createCrmTask(req:Request,a:MailboxActor,id:unknown){
 const x=await boundedJson(req);fields(x,["title","content","priority","dueDateAt","user","account"]);
 if(x.account!==undefined&&x.account!==id)return problem(409,"Account mismatch");
 const title=txt(x.title,512),content=txt(x.content??"",10000,true),priority=txt(x.priority,32);
 let dueDateAt:Date|null=null;if(x.dueDateAt!=null&&x.dueDateAt!==""){if(typeof x.dueDateAt!=="string"||!Number.isFinite(Date.parse(x.dueDateAt)))return problem(400,"Invalid due date");dueDateAt=new Date(x.dueDateAt);}
 const row=await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const c=await accountAccess(db,a,id,true),uid=await assignable(db,a,c,x.user??a.userId);await accountTouch(db,a,c);
  const t=await db.crm_Accounts_Tasks.create({data:{v:0,title,content,priority,dueDateAt,account:c.id,team_id:a.teamId,user:uid,createdBy:a.userId,updatedBy:a.userId,taskStatus:"ACTIVE"}});
  await audit(db,a,t.id,"CRM_ACCOUNT_TASK_CREATED");return taskView(db,a,t);
 });return projectResponse(row);
}
export async function readCrmTask(a:MailboxActor,id:unknown){const {t}=await crmTaskAccess(prismadb,a,id);const data=await taskView(prismadb,a,t);await confirmActor(prismadb,a);await crmTaskAccess(prismadb,a,id);return data;}
export async function listCrmTasks(a:MailboxActor,filters:{account?:string;user?:string}={}){
 if(filters.account)await accountAccess(prismadb,a,filters.account);
 if(filters.user)projectId(filters.user);
 const rows:crm_Accounts_Tasks[]=await prismadb.crm_Accounts_Tasks.findMany({where:{team_id:a.teamId,...live,...(filters.account?{account:filters.account}:{}),...(filters.user?{user:filters.user}:{})},take:200,orderBy:{createdAt:"desc"}});
 const out=[];for(const r of rows){try{const {t}=await crmTaskAccess(prismadb,a,r.id);out.push(await taskView(prismadb,a,t));}catch{}}
 await confirmActor(prismadb,a);return out;
}
export async function crmTaskComments(a:MailboxActor,id:unknown){
 const {t}=await crmTaskAccess(prismadb,a,id),rows=await prismadb.tasksComments.findMany({where:{task:t.id,assigned_crm_account_task:t.id,uocTaskKind:"CRM_ACCOUNT"},take:200,orderBy:{createdAt:"desc"}}),out=[];
 for(const r of rows){const u=await localUser(prismadb,a,r.user);if(u)out.push({id:r.id,comment:plain(r.comment,4000),createdAt:r.createdAt,assigned_user:{id:u.id,name:plain(u.name,128),avatar:null}});}
 await confirmActor(prismadb,a);await crmTaskAccess(prismadb,a,id);return out;
}
export async function addCrmComment(req:Request,a:MailboxActor,id:unknown){
 const x=await boundedJson(req);fields(x,["comment"]);const comment=txt(x.comment,4000);
 return projectResponse(await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const {t,c}=await crmTaskAccess(db,a,id,true);await accountTouch(db,a,c);await touchTask(db,a,t);
  const r=await db.tasksComments.create({data:{v:0,comment,task:t.id,assigned_crm_account_task:t.id,uocTaskKind:"CRM_ACCOUNT",user:a.userId}});
  await audit(db,a,t.id,"CRM_ACCOUNT_TASK_COMMENT_CREATED");return {id:r.id,comment,createdAt:r.createdAt};
 }));
}
export async function archiveCrmTask(a:MailboxActor,id:unknown){
 await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const {t,c}=await crmTaskAccess(db,a,id);if(t.uocArchivedAt)return;
  await accountAccess(db,a,c.id,true);await accountTouch(db,a,c);const n=await db.crm_Accounts_Tasks.updateMany({where:{id:t.id,team_id:a.teamId,account:c.id,updatedAt:t.updatedAt,...live},data:{uocArchivedAt:new Date(),updatedBy:a.userId}});if(n.count!==1)return problem(409,"Task changed");
  await audit(db,a,t.id,"CRM_ACCOUNT_TASK_ARCHIVED");
 });return projectResponse({status:200,message:"Task archived; records retained"});
}
// This manifest establishes attachment provenance but never widens file-read permissions.
async function privateDoc(db:DB,a:MailboxActor,id:unknown){
 const doc=await db.documents.findFirst({where:{id:projectId(id),...ownerDocScope(a),status:"ACTIVE"}});
 if(!doc?.key||!doc.created_by_user)return problem(404,"Document unavailable");
 const assets=await db.uocStoredAsset.findMany({where:{teamId:a.teamId,documentId:doc.id,purpose:"DOCUMENT",ownerId:doc.created_by_user,objectKey:doc.key,state:"READY"},take:2});
 if(assets.length!==1||(!a.isAdmin&&assets[0].ownerId!==a.userId))return problem(404,"Verified private document unavailable");return {doc,asset:assets[0]};
}
export async function crmTaskDocuments(a:MailboxActor,id:unknown){
 const {t,c}=await crmTaskAccess(prismadb,a,id),links=await prismadb.uocCrmTaskDocumentLink.findMany({where:{teamId:a.teamId,accountId:c.id,taskId:t.id},take:100}),out=[];
 for(const l of links){try{const {doc,asset}=await privateDoc(prismadb,a,l.documentId);if(asset.id!==l.assetId||!doc.crm_accounts_tasksIDs.includes(t.id))continue;const access=await authorizedAsset(a,asset.objectKey);if(access.asset.id!==asset.id)continue;out.push({...await documentView(a,doc),crm_accounts_tasksIDs:[t.id]});}catch{}}
 await confirmActor(prismadb,a);await crmTaskAccess(prismadb,a,id);return out;
}
export async function assignCrmTaskDocument(req:Request,a:MailboxActor,id:unknown,link:boolean){
 const x=await boundedJson(req);fields(x,["documentId"]);const did=projectId(x.documentId);
 await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const {t,c}=await crmTaskAccess(db,a,id,true),{doc,asset}=await privateDoc(db,a,did);
  const old=await db.uocCrmTaskDocumentLink.findUnique({where:{taskId_documentId:{taskId:t.id,documentId:doc.id}}});
  if(old&&(old.teamId!==a.teamId||old.accountId!==c.id||old.assetId!==asset.id))return problem(409,"Document link requires review");
  if(link&&old&&doc.crm_accounts_tasksIDs.includes(t.id))return;
  if(!link&&!old)return problem(404,"Verified attachment unavailable");
  if(link&&!old&&doc.crm_accounts_tasksIDs.includes(t.id))return problem(409,"Legacy relation requires review");
  if(link&&doc.crm_accounts_tasksIDs.length>=100)return problem(409,"Attachment limit");
  await accountTouch(db,a,c);await touchTask(db,a,t);
  const ids=link?Array.from(new Set([...doc.crm_accounts_tasksIDs,t.id])):doc.crm_accounts_tasksIDs.filter(x=>x!==t.id);
  const n=await db.documents.updateMany({where:{id:doc.id,team_id:a.teamId,updatedAt:doc.updatedAt,status:"ACTIVE",key:doc.key},data:{crm_accounts_tasksIDs:{set:ids}}});if(n.count!==1)return problem(409,"Document changed");
  if(link)await db.uocCrmTaskDocumentLink.create({data:{teamId:a.teamId,accountId:c.id,taskId:t.id,documentId:doc.id,assetId:asset.id,createdBy:a.userId}});
  else await db.uocCrmTaskDocumentLink.delete({where:{id:old!.id}});
  await audit(db,a,t.id,link?"CRM_ACCOUNT_TASK_DOCUMENT_LINKED":"CRM_ACCOUNT_TASK_DOCUMENT_UNLINKED");
 });return projectResponse({ok:true,linked:link});
}
