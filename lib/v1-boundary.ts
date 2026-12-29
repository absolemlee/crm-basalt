import {Prisma,type crm_Lead_Activities,type crm_Opportunities,type Tasks} from "@prisma/client";
import {prismadb} from "@/lib/prisma";
import type {ApiKeyAuth} from "@/lib/api-key-auth";
import {eligibleKeyIssuer,eligibleKeyPlan} from "@/lib/api-key-policy";
import {apiError,apiSuccess,apiPaginatedSuccess} from "@/lib/api-response";
import {body,plain} from "@/lib/brand-boundary";
import {confirmActor,CampaignError,problem,type DB} from "@/lib/campaign-policy";
import {contactMutationScope,isObjectId,leadScope} from "@/lib/tenant-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
import {canonicalEmail} from "@/lib/session-policy";
import {projectAccess} from "@/lib/project-document-policy";
import {createHash,randomUUID} from "node:crypto";
export type KeyActor=MailboxActor&{key:ApiKeyAuth};
export async function confirmKey(db:DB,a:KeyActor,write=false){
 const k=await db.crm_ApiKeys.findFirst({where:{id:a.key.apiKeyId,tenant_id:a.teamId,created_by:a.userId,status:"ACTIVE"},select:{user:{select:{id:true,team_id:true,team_role:true,is_admin:true,is_account_admin:true,userStatus:true,mustChangePassword:true,session_version:true,mfaEnabled:true,mfaSecret:true,authenticators:{select:{id:true}}}},team:{select:{id:true,status:true,slug:true,subscription_plan:true,assigned_plan:{select:{slug:true}}}}}});
 if(!k||!eligibleKeyIssuer(k.user,k.team,a.teamId)||!eligibleKeyPlan(k.team)||k.user.session_version!==a.version)return problem(401,"API authorization changed");
 if(write){const touched=await db.crm_ApiKeys.updateMany({where:{id:a.key.apiKeyId,tenant_id:a.teamId,created_by:a.userId,status:"ACTIVE",team:{is:{id:a.teamId,status:"ACTIVE"}},user:{is:{id:a.userId,team_id:a.teamId,session_version:a.version,userStatus:"ACTIVE",mustChangePassword:false,team_role:k.user.team_role,is_admin:k.user.is_admin,is_account_admin:k.user.is_account_admin,mfaEnabled:true}}},data:{last_used:new Date()}});if(touched.count!==1)return problem(401,"API authorization changed");}
}
export async function keyHandler(req:Request,run:(a:KeyActor)=>Promise<Response>){
 const {requireApiKey}=await import("@/lib/api-key-auth");
 const {auth,error}=await requireApiKey(req);if(error)return error;
 const a:KeyActor={key:auth!,teamId:auth!.tenantId,userId:auth!.issuerId,isAdmin:true,version:auth!.issuerVersion};
 try{await confirmKey(prismadb,a);return await run(a);}catch(e){return e instanceof CampaignError?apiError(e.status===401?"UNAUTHORIZED":e.status===404?"NOT_FOUND":e.status===409?"REVIEW_REQUIRED":"VALIDATION_ERROR",e.message,e.status):apiError("UNAVAILABLE","Resource unavailable",503);}
}
export const id=(v:unknown)=>isObjectId(v)?v:problem(400,"Invalid record ID");
export function text(v:unknown,max=512,required=false){if(typeof v!=="string"||plain(v,max)!==v||(required&&!v.trim()))return problem(400,"Invalid text");return v;}
export function optionalText(v:unknown,max=512){return v==null?null:text(v,max);}
export function pagination(req:Request){
 const url=new URL(req.url),p=Number(url.searchParams.get("page")??1),s=Number(url.searchParams.get("pageSize")??25);
 if(!Number.isInteger(p)||p<1||p>1000||!Number.isInteger(s)||s<1||s>100)return problem(400,"Invalid pagination");
 return {url,page:p,pageSize:s,skip:(p-1)*s};
}
type Target={lead?:string;contact?:string};
const accountScope=(a:MailboxActor)=>({team_id:a.teamId,...(a.isAdmin?{}:{OR:[{assigned_to:a.userId},{createdBy:a.userId}]})});
async function target(db:DB,a:MailboxActor,leadId:unknown,contactId:unknown,email:unknown):Promise<Target>{
 if(leadId&&contactId)return problem(400,"Choose exactly one recipient record");
 if(email!=null&&!canonicalEmail(email))return problem(400,"Invalid email");
 const e=canonicalEmail(email);
 const l=leadId?await db.crm_Leads.findFirst({where:{id:id(leadId),...leadScope(a)}}):null;
 const c=contactId?await db.crm_Contacts.findFirst({where:{id:id(contactId),...contactMutationScope(a)}}):null;
 if((leadId&&!l)||(contactId&&!c))return problem(404,"Message record unavailable");
 if(l||c){const record=l??c!;if(e&&canonicalEmail(record.email)!==e)return problem(404,"Message record unavailable");if(record.accountsIDs&&!await db.crm_Accounts.findFirst({where:{id:record.accountsIDs,...accountScope(a)},select:{id:true}}))return problem(404,"Message account unavailable");return l?{lead:l.id}:{contact:c!.id};}
 if(!e)return problem(400,"Select a recipient");
 const [ls,cs]=await Promise.all([db.crm_Leads.findMany({where:{...leadScope(a),email:{equals:e,mode:"insensitive"}},take:2,select:{id:true}}),db.crm_Contacts.findMany({where:{...contactMutationScope(a),email:{equals:e,mode:"insensitive"}},take:2,select:{id:true}})]);
 if(ls.length+cs.length!==1)return problem(404,"Unique message record unavailable");
 return target(db,a,ls[0]?.id,cs[0]?.id,e);
}
const noLead={OR:[{lead:null},{lead:{isSet:false}}]},noContact={OR:[{contact:null},{contact:{isSet:false}}]};
export function messageScope(a:MailboxActor,t?:Target):Prisma.crm_Lead_ActivitiesWhereInput{
 const lead={AND:[{assigned_lead:{is:leadScope(a)}},noContact,...(t?.lead?[{lead:t.lead}]:[])]};
 const contact={AND:[{assigned_contact:{is:contactMutationScope(a)}},noLead,...(t?.contact?[{contact:t.contact}]:[])]};
 return {type:{in:["API_MESSAGE","EMAIL","SMS","NOTE"]},AND:[{OR:t?.lead?[lead]:t?.contact?[contact]:[lead,contact]},
  {OR:[{user:null},{user:{isSet:false}},{assigned_user:{is:{team_id:a.teamId}}}]}]};
}
const threadId=(v:unknown)=>typeof v==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(v)?v:problem(400,"Invalid conversation");
const msgSelect={id:true,conversation_id:true,lead:true,contact:true,type:true,direction:true,channel:true,subject:true,body:true,createdAt:true} as const;
type Msg=Prisma.crm_Lead_ActivitiesGetPayload<{select:typeof msgSelect}>;
const msgView=(m:Msg)=>({...m,subject:plain(m.subject,500),body:plain(m.body,50000),metadata:null});
async function verifiedMessages(db:DB,a:KeyActor,where:Prisma.crm_Lead_ActivitiesWhereInput,take:number,skip=0,order:"asc"|"desc"="desc"){
 const rows:Msg[]=await db.crm_Lead_Activities.findMany({where:{AND:[messageScope(a),where]},take,skip,orderBy:{createdAt:order},select:msgSelect});
 const out=[];for(const m of rows){try{await target(db,a,m.lead,m.contact,null);out.push(msgView(m));}catch{}}
 return out;
}
export async function listMessages(req:Request,a:KeyActor){
 const {url,page,pageSize,skip}=pagination(req),l=url.searchParams.get("leadId"),c=url.searchParams.get("contactId");
 const t=l||c?await target(prismadb,a,l,c,null):undefined;
 const dir=url.searchParams.get("direction"),ch=url.searchParams.get("channel"),conv=url.searchParams.get("conversation_id");
 if(dir&&!["INBOUND","OUTBOUND"].includes(dir.toUpperCase()))return problem(400,"Invalid direction");
 if(ch&&!["NOTE","EMAIL","SMS","API"].includes(ch.toUpperCase()))return problem(400,"Invalid channel");
 const where={AND:[messageScope(a,t),{...(dir?{direction:dir.toUpperCase()}:{}),...(ch?{channel:ch.toUpperCase()}:{}),...(conv?{conversation_id:threadId(conv)}:{})}]};
 const messages=await verifiedMessages(prismadb,a,where,pageSize,skip);
 await confirmKey(prismadb,a);return apiPaginatedSuccess(messages,await prismadb.crm_Lead_Activities.count({where}),page,pageSize);
}
export async function singleMessage(a:KeyActor,value:unknown){
 const m=(await verifiedMessages(prismadb,a,{id:id(value)},1))[0];if(!m)return problem(404,"Message unavailable");
 const thread=m.conversation_id?await verifiedMessages(prismadb,a,{AND:[{conversation_id:m.conversation_id},messageScope(a,m.lead?{lead:m.lead}:{contact:m.contact!})]},100,0,"asc"):[];
 await confirmKey(prismadb,a);return apiSuccess({...m,thread});
}
export async function messageThread(a:KeyActor,value:unknown){
 const thread=threadId(value),messages=await verifiedMessages(prismadb,a,{conversation_id:thread},101,0,"asc");
 if(!messages.length)return problem(404,"Thread unavailable");if(messages.length>100)return problem(409,"Thread exceeds bounded review limit");
 const first=messages[0];if(messages.some(m=>m.lead!==first.lead||m.contact!==first.contact))return problem(409,"Thread participants require review");
 await confirmKey(prismadb,a);return apiSuccess({summary:{threadId:thread,messageCount:messages.length,firstMessageAt:first.createdAt,lastMessageAt:messages.at(-1)?.createdAt,participants:{leadId:first.lead,contactId:first.contact}},messages});
}
export async function recordMessage(req:Request,a:KeyActor,inbound:boolean){
 const b=await body(req),to=inbound?b:b.to;if(!to||typeof to!=="object"||Array.isArray(to))return problem(400,"Recipient required");
 const o=to as Record<string,unknown>,content=text(b.body,50000,true),subject=optionalText(b.subject,500);
 const ch=typeof b.channel==="string"?b.channel.toUpperCase():inbound?"API":"NOTE";
 if(ch!==(inbound?"API":"NOTE")||b.from||b.isHtml)return problem(409,"External delivery or provider claims require verified transport");
 const row=await prismadb.$transaction(async(db:DB)=>{
  await confirmKey(db,a,true);const t=await target(db,a,o.leadId,o.contactId,o.email);
  const conv=b.conversation_id===undefined?randomUUID():threadId(b.conversation_id);
  if(b.conversation_id!==undefined){
   const prior:Msg[]=await db.crm_Lead_Activities.findMany({where:{AND:[messageScope(a),{conversation_id:conv}]},take:101,select:msgSelect});
   if(!prior.length||prior.length>100||prior.some(m=>m.lead!==(t.lead??null)||m.contact!==(t.contact??null)))return problem(404,"Conversation unavailable");
  }
  const r=await db.crm_Lead_Activities.create({data:{v:0,...t,user:a.userId,conversation_id:conv,type:"API_MESSAGE",direction:inbound?"INBOUND":"OUTBOUND",channel:ch,subject,body:content,metadata:{source:inbound?"api_submitted":"api_note"}}});
  await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:r.id,action:inbound?"API_MESSAGE_RECORDED":"API_NOTE_RECORDED"}});return r;
 });
 return apiSuccess({...msgView(row),delivery:"recorded-only"},undefined,201);
}
export const oppScope=(a:MailboxActor):Prisma.crm_OpportunitiesWhereInput=>({team_id:a.teamId,...(a.isAdmin?{}:{OR:[{assigned_to:a.userId},{createdBy:a.userId},{created_by:a.userId}]})});
async function localUser(db:DB,a:MailboxActor,v:unknown){if(!v)return null;const u=await db.users.findFirst({where:{id:id(v),team_id:a.teamId,userStatus:"ACTIVE"},select:{id:true,name:true}});if(!u)return problem(404,"Assignee unavailable");return u;}
async function relationChecks(db:DB,a:MailboxActor,o:Pick<crm_Opportunities,"account"|"contact"|"lead_id"|"assigned_to"|"project">){
 const account=o.account?await db.crm_Accounts.findFirst({where:{id:o.account,...accountScope(a)},select:{id:true}}):null;
 if(o.account&&!account)return problem(404,"Opportunity account unavailable");
 const l=o.lead_id?await db.crm_Leads.findFirst({where:{id:o.lead_id,...leadScope(a)},select:{id:true,accountsIDs:true,project:true}}):null;
 const c=o.contact?await db.crm_Contacts.findFirst({where:{id:o.contact,...contactMutationScope(a)},select:{id:true,accountsIDs:true,tags:true}}):null;
 if((o.lead_id&&!l)||(o.contact&&!c))return problem(404,"Opportunity contact or lead unavailable");
 const linked=Array.from(new Set([l?.accountsIDs,c?.accountsIDs,o.account].filter(Boolean)));
 if(linked.length>1||l&&c&&!c.tags.includes("leadId:"+l.id))return problem(409,"Opportunity links require review");
 if(linked.length&&!await db.crm_Accounts.findFirst({where:{id:linked[0]!,...accountScope(a)},select:{id:true}}))return problem(404,"Opportunity relation unavailable");
 if(l?.project&&o.project!==l.project)return problem(409,"Opportunity project requires review");
 if(o.project)await projectAccess(db,a,o.project);
 const user=await localUser(db,a,o.assigned_to);return{user,account:linked[0]??null};
}
export async function opportunity(db:DB,a:MailboxActor,value:unknown){
 const o=await db.crm_Opportunities.findFirst({where:{id:id(value),...oppScope(a)}});if(!o)return problem(404,"Opportunity unavailable");
 await relationChecks(db,a,o);return o;
}
export async function oppView(db:DB,a:MailboxActor,o:crm_Opportunities){
 const {user}=await relationChecks(db,a,o);
 return{id:o.id,name:plain(o.name,512),description:plain(o.description,10000),budget:o.budget,expected_revenue:o.expected_revenue,currency:o.currency,close_date:o.close_date,sales_stage:o.sales_stage,type:o.type,status:o.status,account:o.account,contact:o.contact,lead_id:o.lead_id,assigned_to:user?.id??null,assigned_to_user:user?{name:plain(user.name,128),avatar:null}:null,project:o.project,next_step:plain(o.next_step,1000),createdAt:o.createdAt,updatedAt:o.updatedAt};
}
async function stage(db:DB,v:unknown){
 if(typeof v!=="string"||!v||v.length>128)return problem(400,"Invalid sales stage");
 const rows=await db.crm_Opportunities_Sales_Stages.findMany({where:isObjectId(v)?{id:v}:{name:{equals:v,mode:"insensitive"}},take:2});
 if(rows.length!==1)return problem(400,"Sales stage unavailable");return rows[0];
}
async function oppType(db:DB,v:unknown){
 if(typeof v!=="string"||!v||v.length>128)return problem(400,"Invalid opportunity type");
 const r=await db.crm_Opportunities_Type.findMany({where:isObjectId(v)?{id:v}:{name:{equals:v,mode:"insensitive"}},take:2});
 if(r.length!==1)return problem(400,"Opportunity type unavailable");return r[0].id;
}
const amount=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=2147483647?v:problem(400,"Invalid amount");
const date=(v:unknown)=>{if(v===null)return null;if(typeof v!=="string"||v.length>40)return problem(400,"Invalid date");const d=new Date(v);if(!Number.isFinite(d.getTime()))return problem(400,"Invalid date");return d;};
export async function oppFields(db:DB,b:Record<string,unknown>){
 const data:Record<string,unknown>={};
 for(const k of ["name","description","next_step","lead_source"])if(b[k]!==undefined)data[k]=text(b[k],k==="description"?10000:512,k==="name");
 for(const k of ["budget","expected_revenue"])if(b[k]!==undefined)data[k]=amount(b[k]);
 if(b.currency!==undefined){if(typeof b.currency!=="string"||!(/^[A-Z]{3}$/.test(b.currency)))return problem(400,"Invalid currency");data.currency=b.currency;}
 if(b.close_date!==undefined)data.close_date=date(b.close_date);
 if(b.sales_stage!==undefined||b.stage!==undefined)data.sales_stage=(await stage(db,b.sales_stage??b.stage)).id;
 if(b.type!==undefined)data.type=await oppType(db,b.type);
 return data as Prisma.crm_OpportunitiesUncheckedUpdateInput;
}
export async function changeStage(db:DB,a:MailboxActor,o:crm_Opportunities,value:unknown){
 const s=await stage(db,value),related=await relationChecks(db,a,o);let account=o.account;
 if(s.probability===100||["Complete","Closed Won","Realization of the project"].includes(s.name)){
  if(!account){account=related.account;if(!account){
   const key=createHash("sha256").update("uoc-opportunity-account:"+o.id).digest("hex").slice(0,24);
   const existing=await db.crm_Accounts.findUnique({where:{id:key}});if(existing)return problem(409,"Opportunity account requires review");
   await db.crm_Accounts.create({data:{id:key,team_id:a.teamId,v:0,name:plain(o.name,512)||"New account",status:"Active",assigned_to:o.assigned_to||a.userId,createdBy:a.userId,annual_revenue:String(o.expected_revenue)}});account=key;
  }}
 }
 const changed=await db.crm_Opportunities.update({where:{...oppScope(a),id:o.id,updatedAt:o.updatedAt},data:{sales_stage:s.id,account,updatedBy:a.userId}});
 await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:o.id,action:"OPPORTUNITY_STAGE_CHANGED"}});return changed;
}
export async function listOpps(req:Request,a:KeyActor){
 const {url,page,pageSize,skip}=pagination(req),search=url.searchParams.get("search"),salesStage=url.searchParams.get("sales_stage");
 const where={...oppScope(a),...(search?{name:{contains:text(search,128),mode:"insensitive" as const}}:{}),...(salesStage?{sales_stage:id(salesStage)}:{})};
 const rows:crm_Opportunities[]=await prismadb.crm_Opportunities.findMany({where,skip,take:pageSize,orderBy:{createdAt:"desc"}});const out=[];for(const r of rows){try{out.push(await oppView(prismadb,a,r));}catch{}}
 await confirmKey(prismadb,a);return apiPaginatedSuccess(out,await prismadb.crm_Opportunities.count({where}),page,pageSize);
}
export async function createOpp(req:Request,a:KeyActor){
 const b=await body(req),name=text(b.name,512,true);
 const row=await prismadb.$transaction(async(db:DB)=>{
  await confirmKey(db,a,true);const data=await oppFields(db,b);
  const pick=(v:unknown)=>v==null?null:id(v);
  const links={account:pick(b.accountId??b.account_id??b.account),contact:pick(b.contactId??b.contact_id),lead_id:pick(b.leadId??b.lead_id),assigned_to:pick(b.assigned_to)??a.userId,project:pick(b.project)};
  await relationChecks(db,a,links);
  const o=await db.crm_Opportunities.create({data:{...(data as Prisma.crm_OpportunitiesUncheckedCreateInput),...links,name,team_id:a.teamId,createdBy:a.userId,created_by:a.userId,connected_contacts:links.contact?[links.contact]:[],connected_documents:[],invoiceIDs:[]}});
  await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:o.id,action:"API_OPPORTUNITY_CREATED"}});
  return data.sales_stage?changeStage(db,a,o,data.sales_stage):o;
 });return apiSuccess(await oppView(prismadb,a,row),undefined,201);
}
export async function updateOpp(req:Request,a:KeyActor,value:unknown){
 const b=await body(req);
 if(["account","accountId","account_id","contact","contactId","contact_id","lead_id","leadId","project","assigned_to","team_id"].some(k=>b[k]!==undefined))return problem(409,"Relation updates require separate review");
 const row=await prismadb.$transaction(async(db:DB)=>{await confirmKey(db,a,true);let o=await opportunity(db,a,value);const data=await oppFields(db,b);
 if(data.sales_stage){o=await changeStage(db,a,o,data.sales_stage);delete data.sales_stage;}
 const result=await db.crm_Opportunities.update({where:{...oppScope(a),id:o.id,updatedAt:o.updatedAt},data:{...data,updatedBy:a.userId}});
 await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:o.id,action:"API_OPPORTUNITY_UPDATED"}});return result;});return apiSuccess(await oppView(prismadb,a,row));
}
export async function taskView(db:DB,a:MailboxActor,t:Tasks){
 if(!t.section&&!a.isAdmin&&t.user!==a.userId&&t.createdBy!==a.userId)return problem(404,"Task unavailable");
 const user=await localUser(db,a,t.user);
 if(t.section){const section=await db.sections.findFirst({where:{id:t.section},select:{board:true}});if(!section?.board)return problem(404,"Task section unavailable");await projectAccess(db,a,section.board);}
 if(t.accountId&&!await db.crm_Accounts.findFirst({where:{id:t.accountId,...accountScope(a)},select:{id:true}}))return problem(404,"Task account unavailable");
 if(t.leadId)await target(db,a,t.leadId,null,null);
 if(t.contactId)await target(db,a,null,t.contactId,null);
 if(t.opportunityId)await opportunity(db,a,t.opportunityId);
 return{id:t.id,title:plain(t.title,512),description:plain(t.content,10000),content:plain(t.content,10000),status:t.taskStatus,taskStatus:t.taskStatus,priority:plain(t.priority,32),due_date:t.dueDateAt,dueDateAt:t.dueDateAt,user:user?.id??null,createdAt:t.createdAt,updatedAt:t.updatedAt};
}
export async function ownedTask(db:DB,a:MailboxActor,value:unknown){const t=await db.tasks.findFirst({where:{id:id(value),team_id:a.teamId}});if(!t)return problem(404,"Task unavailable");await taskView(db,a,t);return t;}
function taskStatus(v:unknown){if(v==="TODO")return "ACTIVE";if(v==="ACTIVE"||v==="PENDING"||v==="COMPLETE")return v;return problem(400,"Invalid task status");}
function taskFields(b:Record<string,unknown>){
 if(["team_id","section","project","accountId","opportunityId","contactId","leadId","user","assigned_to","documentIDs"].some(k=>b[k]!==undefined))return problem(409,"Task relationship changes require separate review");
 const data:Record<string,unknown>={};
 if(b.title!==undefined)data.title=text(b.title,512,true);if(b.description!==undefined||b.content!==undefined)data.content=optionalText(b.description??b.content,10000);
 if(b.status!==undefined||b.taskStatus!==undefined)data.taskStatus=taskStatus(b.status??b.taskStatus);
 if(b.priority!==undefined){const p=typeof b.priority==="string"?b.priority.toUpperCase():"";if(!["LOW","MEDIUM","HIGH","URGENT"].includes(p))return problem(400,"Invalid priority");data.priority=p;}
 if(b.due_date!==undefined||b.dueDateAt!==undefined)data.dueDateAt=date(b.due_date??b.dueDateAt);
 return data as Prisma.TasksUncheckedUpdateInput;
}
export async function listTasks(req:Request,a:KeyActor){
 const {url,page,pageSize,skip}=pagination(req),status=url.searchParams.get("status");const where={team_id:a.teamId,...(status?{taskStatus:taskStatus(status)}:{})};
 const rows:Tasks[]=await prismadb.tasks.findMany({where,skip,take:pageSize,orderBy:{createdAt:"desc"}});const out=[];for(const t of rows){try{out.push(await taskView(prismadb,a,t));}catch{}}
 await confirmKey(prismadb,a);return apiPaginatedSuccess(out,await prismadb.tasks.count({where}),page,pageSize);
}
export async function createTask(req:Request,a:KeyActor){const b=await body(req),title=text(b.title,512,true),data=taskFields(b);
 const row=await prismadb.$transaction(async(db:DB)=>{await confirmKey(db,a,true);const t=await db.tasks.create({data:{v:0,position:0,priority:"MEDIUM",taskStatus:"ACTIVE",...(data as Partial<Prisma.TasksUncheckedCreateInput>),title,team_id:a.teamId,user:a.userId,createdBy:a.userId,documentIDs:[]}});await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:t.id,action:"API_TASK_CREATED"}});return t;});return apiSuccess(await taskView(prismadb,a,row),undefined,201);}
export async function updateTask(req:Request,a:KeyActor,value:unknown){const b=await body(req),data=taskFields(b);
 const row=await prismadb.$transaction(async(db:DB)=>{await confirmKey(db,a,true);const t=await ownedTask(db,a,value);if(t.section)return problem(409,"Project task changes require project authorization");const x=await db.tasks.update({where:{id:t.id,team_id:a.teamId,updatedAt:t.updatedAt},data:{...data,updatedBy:a.userId}});await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:t.id,action:"API_TASK_UPDATED"}});return x;});return apiSuccess(await taskView(prismadb,a,row));}
