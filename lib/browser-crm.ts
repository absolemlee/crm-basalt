import {prismadb} from "@/lib/prisma";
import type {Prisma,crm_Accounts} from "@prisma/client";
import {createHash} from "node:crypto";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {resolveMailboxActor,type MailboxActor} from "@/lib/mailbox-sync";
import {isObjectId,leadScope,contactMutationScope} from "@/lib/tenant-policy";
import {plain,safeLink} from "@/lib/brand-boundary";
import {canonicalEmail} from "@/lib/session-policy";
import {projectId,boardAccess,projectScope,projectResponse} from "@/lib/project-boundary";
import {opportunity,oppScope,oppFields,oppView,changeStage} from "@/lib/v1-boundary";
import {scopedRows} from "@/lib/scoped-insights";
import {relatedDocuments} from "@/lib/document-policy";
import {accessInvoice,getInvoiceData} from "@/lib/invoice-boundary";
import {checkTeamQuota} from "@/lib/quota-service";
type Kind="accounts"|"contacts"|"leads"|"opportunities"|"contracts";
type Row=Record<string,any>;
const scope=(a:MailboxActor)=>({team_id:a.teamId,...(a.isAdmin?{}:{OR:[{assigned_to:a.userId},{createdBy:a.userId}]})});
const audit=(db:DB,a:MailboxActor,id:string,action:string)=>db.systemActivity.create({data:{userId:a.userId,team_id:a.teamId,resource:id,action}});
const txt=(v:unknown,max:number,empty=false)=>typeof v==="string"&&plain(v,max)===v&&(empty||v.trim())?v:problem(400,"Invalid text");
const nullableId=(v:unknown)=>v==null||v===""?null:projectId(v);
function keycheck(x:Record<string,unknown>,keys:string[]){if(Object.keys(x).some(k=>!keys.includes(k)))return problem(400,"Unsupported field");}
function obj(v:unknown){if(!v||typeof v!=="object"||Array.isArray(v))return problem(400,"Invalid object");return v as Record<string,unknown>;}
const accountText=["name","description","office_phone","fax","vat","billing_street","billing_postal_code","billing_city","billing_state","billing_country","shipping_street","shipping_postal_code","shipping_city","shipping_state","shipping_country","annual_revenue","employees","member_of","status","type"];
const leadText=["firstName","lastName","company","jobTitle","email","phone","description","lead_source","status","type","email_status","outreach_status","pipeline_stage","sms_status","call_status"];
const contactText=["first_name","last_name","email","personal_email","office_phone","mobile_phone","description","type","website","email_status","social_twitter","social_facebook","social_linkedin","social_instagram","social_youtube","social_tiktok"];
const contractText=["title","description","status","type"];
const selectText=(r:Row,keys:string[])=>Object.fromEntries(keys.map(k=>[k,r[k]==null?null:plain(r[k],k==="description"?10000:512)]));
async function localUser(db:DB,a:MailboxActor,id:unknown){if(!id)return null;const u=await db.users.findFirst({where:{id:projectId(id),team_id:a.teamId,userStatus:"ACTIVE"},select:{id:true,name:true,email:true}});if(!u)return problem(404,"Record assignee unavailable");return{id:u.id,name:plain(u.name,128),email:plain(u.email,320),avatar:null};}
async function accountRow(db:DB,a:MailboxActor,id:unknown){const r=await db.crm_Accounts.findFirst({where:{id:projectId(id),...scope(a)}});if(!r)return problem(404,"Account unavailable");await localUser(db,a,r.assigned_to);if(r.parent_account_id&&!await db.crm_Accounts.findFirst({where:{id:r.parent_account_id,...scope(a)},select:{id:true}}))return problem(404,"Account parent unavailable");return r;}
async function rowFor(db:DB,a:MailboxActor,k:Kind,id:unknown):Promise<Row>{
 if(k==="accounts")return accountRow(db,a,id);
 if(k==="opportunities"){const o=await opportunity(db,a,id);for(const cid of o.connected_contacts.slice(0,100)){const c=await rowFor(db,a,"contacts",cid);if((c.accountsIDs||c.account)&&(c.accountsIDs||c.account)!==o.account)return problem(404,"Opportunity contact unavailable");}return o;}
 const row=k==="leads"?await db.crm_Leads.findFirst({where:{id:projectId(id),...leadScope(a)}}):k==="contacts"?await db.crm_Contacts.findFirst({where:{id:projectId(id),...contactMutationScope(a)}}):await db.crm_Contracts.findFirst({where:{id:projectId(id),...scope(a)}});
 if(!row)return problem(404,"Record unavailable");const r:Row=row;await localUser(db,a,r.assigned_to);
 for(const account of Array.from(new Set([r.account,r.accountsIDs].filter(Boolean))))await accountRow(db,a,account);
 if(r.account&&r.accountsIDs&&r.account!==r.accountsIDs)return problem(404,"Record relationship unavailable");
 if(k==="leads"&&r.project)await boardAccess(db,a,r.project);return r;
}
const customTypes=["text","textarea","number","date","select","url","currency","email","phone"];
function safeKey(v:unknown,tab=false){const t=txt(v,64);if(["__proto__","constructor","prototype"].includes(t)||!(tab?/^[A-Za-z0-9 _-]+$/:/^[a-zA-Z][a-zA-Z0-9_]*$/).test(t))return problem(400,"Invalid custom field key");return t;}
function defs(v:unknown){
 if(!Array.isArray(v)||v.length>100)return problem(400,"Invalid field definitions");
 const seen=new Set<string>();return v.map(raw=>{const x=obj(raw);keycheck(x,["key","label","type","tab","placeholder","required","options","description","order","isCollection"]);
 const key=safeKey(x.key),tab=safeKey(x.tab,true),type=x.type;if(seen.has(key)||typeof type!=="string"||!customTypes.includes(type))return problem(400,"Invalid custom field definition");seen.add(key);
 const out:Record<string,any>={key,tab,type,label:txt(x.label,128),required:x.required===true,isCollection:x.isCollection===true};
 for(const k of ["required","isCollection"])if(x[k]!==undefined&&typeof x[k]!=="boolean")return problem(400,"Invalid field flag");
 for(const k of ["placeholder","description"])if(x[k]!==undefined)out[k]=txt(x[k],512,true);
 if(x.order!==undefined){if(typeof x.order!=="number"||!Number.isInteger(x.order)||x.order<0||x.order>1000)return problem(400,"Invalid field order");out.order=x.order;}
 if(x.options!==undefined){if(type!=="select"||!Array.isArray(x.options)||x.options.length>50)return problem(400,"Invalid options");out.options=x.options.map(y=>{const o=obj(y);keycheck(o,["label","value"]);return {label:txt(o.label,128),value:txt(o.value,128)};});if(new Set(out.options.map((o:Row)=>o.value)).size!==out.options.length)return problem(400,"Duplicate options");}
 return out;
 });
}
async function getDefs(db:DB,a:MailboxActor){const team=await db.team.findFirst({where:{id:a.teamId,status:"ACTIVE"},select:{custom_field_definitions:true,updated_at:true}});if(!team)return problem(404,"Team unavailable");return {team,definitions:defs(team.custom_field_definitions??[])};}
export async function browserDefinitions(a:MailboxActor){const r=await getDefs(prismadb,a);await confirmActor(prismadb,a);return r.definitions;}
export async function readDefinitions(a:MailboxActor){try{const r=await getDefs(prismadb,a);await confirmActor(prismadb,a);return projectResponse({definitions:r.definitions});}catch{return projectResponse({definitions:[],reviewRequired:true});}}
export async function writeDefinitions(a:MailboxActor,x:Record<string,unknown>){
 if(!a.isAdmin)return problem(403,"Tenant manager required");keycheck(x,["definitions"]);const definitions=defs(x.definitions);
 // A tab cannot be both a scalar group and a collection.
 const groups=new Map<string,boolean>();for(const d of definitions){if(groups.has(d.tab)&&groups.get(d.tab)!==d.isCollection)return problem(400,"Mixed collection tab");groups.set(d.tab,d.isCollection);}
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const t=await db.team.findFirst({where:{id:a.teamId,status:"ACTIVE"},select:{updated_at:true}});if(!t)return problem(404,"Team unavailable");
 const n=await db.team.updateMany({where:{id:a.teamId,updated_at:t.updated_at,status:"ACTIVE"},data:{custom_field_definitions:definitions as Prisma.InputJsonValue}});if(n.count!==1)return problem(409,"Field definitions changed");await audit(db,a,a.teamId,"CRM_ACCOUNT_FIELD_DEFINITIONS_UPDATED");});
 return projectResponse({success:true,definitions});
}
function customValue(v:unknown,d:Row){
 if(v===null||v==="")return null;
 if(d.type==="number"||d.type==="currency"){const n=typeof v==="number"?v:typeof v==="string"&&/^-?\d{1,9}(\.\d{1,4})?$/.test(v)?Number(v):NaN;if(!Number.isFinite(n)||Math.abs(n)>1e9)return problem(400,"Invalid number");return n;}
 const t=txt(v,d.type==="textarea"?4000:512,true);
 if(d.type==="select"&&!d.options?.some((o:Row)=>o.value===t))return problem(400,"Invalid option");
 if(d.type==="url"&&!safeLink(t))return problem(400,"Invalid URL");
 if(d.type==="email"&&!canonicalEmail(t))return problem(400,"Invalid email");
 if(d.type==="date"&&(!/^\d{4}-\d{2}-\d{2}$/.test(t)||!Number.isFinite(Date.parse(t))))return problem(400,"Invalid date");
 return t;
}
function customValues(v:unknown,definitions:Row[]){
 const x=obj(v??{}),out:Record<string,any>={};
 for(const [k,val] of Object.entries(x)){
  const d=definitions.find(d=>d.key===k&&!d.isCollection);if(d){out[k]=customValue(val,d);continue;}
  const group=definitions.filter(d=>d.tab===k&&d.isCollection);if(!group.length||!Array.isArray(val)||val.length>20)return problem(400,"Unknown custom field");
  out[k]=val.map(row=>{const r=obj(row),o:Record<string,any>={};for(const [key,value] of Object.entries(r)){const f=group.find(d=>d.key===key);if(!f)return problem(400,"Unknown collection field");o[key]=customValue(value,f);}return o;});
 }
 return out;
}
async function quoteList(a:MailboxActor,k:Kind,id:string){
 const field=k==="accounts"?"accountId":k==="contacts"?"contactId":k==="leads"?"leadId":"opportunityId";if(k==="contracts")return [];
 const rows=await prismadb.crm_Quotes.findMany({where:{team_id:a.teamId,[field]:id,...(a.isAdmin?{}:{createdBy:a.userId})},take:100,select:{id:true,title:true,quoteNumber:true,status:true,totalAmount:true,accountId:true,contactId:true,leadId:true,opportunityId:true}});
 const out=[];for(const q of rows){try{for(const [kind,v] of [["accounts",q.accountId],["contacts",q.contactId],["leads",q.leadId],["opportunities",q.opportunityId]] as const)if(v)await rowFor(prismadb,a,kind,v);out.push({id:q.id,title:plain(q.title,255),quoteNumber:plain(q.quoteNumber,128),status:plain(q.status,32),totalAmount:Number.isFinite(q.totalAmount)?q.totalAmount:0});}catch{}}
 return out;
}
async function compact(a:MailboxActor,k:Kind,r:Row):Promise<Row>{
 const user=await localUser(prismadb,a,r.assigned_to),base={id:r.id,v:r.v,team_id:a.teamId,assigned_to:user?.id??null,assigned_to_user:user,createdAt:r.createdAt??r.cratedAt,created_on:r.created_on,updatedAt:r.updatedAt};
 if(k==="accounts"){let custom_fields={};try{custom_fields=customValues(r.custom_fields,(await getDefs(prismadb,a)).definitions);}catch{}
  return {...base,...selectText(r,accountText),company_id:plain(r.company_id,128),email:plain(r.email,320),website:safeLink(r.website)||null,industry:r.industry?(await prismadb.crm_Industry_Type.findFirst({where:{id:r.industry},select:{id:true}}))?.id??null:null,parent_account_id:r.parent_account_id,custom_fields,watchers:r.watchers?.includes(a.userId)?[a.userId]:[],additional_emails:[],documentsIDs:[],opt_in_boolean:r.opt_in_boolean===true,double_opt_in_boolean:r.double_opt_in_boolean===true};}
 if(k==="contacts"||k==="leads"){const acc=r.accountsIDs||r.account?await accountRow(prismadb,a,r.accountsIDs||r.account):null;
  const out={...base,...selectText(r,k==="contacts"?contactText:leadText),status:k==="contacts"?r.status:r.status??null,accountsIDs:acc?.id??null,account:acc?.id??null,assigned_accounts:acc?{id:acc.id,name:plain(acc.name,255)}:null,project:k==="leads"?r.project:null,website:safeLink(r.website)||null,tags:[],documentsIDs:[],additional_emails:[],opt_out:r.opt_out===true,email_unsubscribed:r.email_unsubscribed===true,opt_in_boolean:r.opt_in_boolean===true,double_opt_in_boolean:r.double_opt_in_boolean===true,phone_verified:r.phone_verified===true,portal_access_nonce:null,call_recording_url:null,call_transcript_url:null,notes:[]};
  return out;}
 if(k==="opportunities"){const o=await opportunity(prismadb,a,r.id),v=await oppView(prismadb,a,o),acc=o.account?await accountRow(prismadb,a,o.account):null;
  const [stage,type,b,l]=await Promise.all([o.sales_stage?prismadb.crm_Opportunities_Sales_Stages.findUnique({where:{id:o.sales_stage},select:{name:true}}):null,o.type?prismadb.crm_Opportunities_Type.findUnique({where:{id:o.type},select:{name:true}}):null,o.project?boardAccess(prismadb,a,o.project):null,o.lead_id?rowFor(prismadb,a,"leads",o.lead_id):null]);
  const contacts=[];for(const cid of o.connected_contacts.slice(0,100)){try{const c=await rowFor(prismadb,a,"contacts",cid);if((c.accountsIDs||c.account)&& (c.accountsIDs||c.account)!==o.account)continue;contacts.push(await compact(a,"contacts",c));}catch{}}
  return {...base,...v,assigned_account:acc?{id:acc.id,name:plain(acc.name,255)}:null,assigned_sales_stage:stage,assigned_type:type,assigned_project:b?{id:b.id,title:plain(b.title,255)}:null,assigned_lead:l?{id:l.id,firstName:plain(l.firstName,128),lastName:plain(l.lastName,128),email:plain(l.email,320)}:null,contacts,connected_contacts:contacts.map(c=>c.id),documents:[],quotes:await quoteList(a,k,o.id)};}
 const acc=r.account?await accountRow(prismadb,a,r.account):null;return {...base,...selectText(r,contractText),value:r.value,account:acc?.id??null,assigned_account:acc?{name:plain(acc.name,255)}:null,startDate:r.startDate,endDate:r.endDate,customerSignedDate:r.customerSignedDate,companySignedDate:r.companySignedDate,renewalReminderDate:r.renewalReminderDate,deal_room:null};
}
export async function browserList(a:MailboxActor,k:Kind,filter?:(r:Row)=>boolean){
 const {rows}=await scopedRows(a,k,{cap:500}),out=[];for(const r of rows){if(filter&&!filter(r))continue;try{out.push(await compact(a,k,await rowFor(prismadb,a,k,r.id)));}catch{}}
 await confirmActor(prismadb,a);return out;
}
export async function browserDetail(a:MailboxActor,k:Kind,id:unknown){
 const r=await rowFor(prismadb,a,k,id),v:any=await compact(a,k,r);
 if(k==="accounts"){v.contacts=await browserList(a,"contacts",x=>x.accountsIDs===r.id||x.account===r.id);v.opportunities=await browserList(a,"opportunities",x=>x.account===r.id);v.assigned_documents=await relatedDocuments(a,"account",r.id);
  const invoices=await prismadb.invoices.findMany({where:{team_id:a.teamId,assigned_account_id:r.id},take:100,select:{id:true}});v.invoices=[];for(const i of invoices){try{v.invoices.push(await getInvoiceData(a,i.id));}catch{}}}
 if(k==="leads"){v.assigned_documents=[];v.quotes=await quoteList(a,k,r.id);v.opportunities=await browserList(a,"opportunities",o=>o.lead_id===r.id);}
 if(k==="opportunities"){v.documents=await relatedDocuments(a,"opportunity",r.id);}
 await confirmActor(prismadb,a);await rowFor(prismadb,a,k,id);return v;
}
export async function relatedBrowser(a:MailboxActor,parent:Kind,id:string,target:Kind){
 const r=await rowFor(prismadb,a,parent,id);
 if(parent==="accounts")return browserList(a,target,x=>target==="leads"?x.accountsIDs===id:target==="contacts"?x.accountsIDs===id||x.account===id:x.account===id);
 if(parent==="contacts"&&target==="accounts")return browserList(a,target,x=>x.id===(r.accountsIDs||r.account));
 if(parent==="contacts"&&target==="opportunities")return browserList(a,target,x=>x.contact===id||x.connected_contacts?.includes(id));
 if(parent==="opportunities"&&target==="accounts")return browserList(a,target,x=>x.id===r.account);
 if(parent==="opportunities"&&target==="contacts")return browserList(a,target,x=>x.id===r.contact||r.connected_contacts?.includes(x.id));
 return [];
}
export async function crmSelectors(a:MailboxActor){
 const [accounts,contacts,leads,opportunities,contracts,users,boards,industries,saleTypes,saleStages]=await Promise.all([browserList(a,"accounts"),browserList(a,"contacts"),browserList(a,"leads"),browserList(a,"opportunities"),browserList(a,"contracts"),prismadb.users.findMany({where:{team_id:a.teamId,userStatus:"ACTIVE",mustChangePassword:false,...(a.isAdmin?{}:{id:a.userId})},take:200,select:{id:true,name:true,email:true}}),prismadb.boards.findMany({where:projectScope(a),take:200,select:{id:true,title:true}}),prismadb.crm_Industry_Type.findMany({take:300,select:{id:true,name:true}}),prismadb.crm_Opportunities_Type.findMany({take:100,select:{id:true,name:true,order:true}}),prismadb.crm_Opportunities_Sales_Stages.findMany({take:100,select:{id:true,name:true,probability:true,order:true}})]);
 await confirmActor(prismadb,a);return {accounts,contacts,leads,opportunities,contracts,users:users.map((u:Row)=>({id:u.id,name:plain(u.name,128),email:plain(u.email,320),avatar:null})),boards,saleTypes,saleStages,campaigns:[],industries};
}
async function assignee(db:DB,a:MailboxActor,value:unknown){const uid=nullableId(value)??a.userId;if(!a.isAdmin&&uid!==a.userId)return problem(403,"Assignment requires tenant manager");
 const user=await resolveMailboxActor(uid,db);if(!user||user.teamId!==a.teamId)return problem(404,"Assignee unavailable");return uid;}
async function quota(db:DB,a:MailboxActor,resource:"ACCOUNTS"|"OPPORTUNITIES"){
 const t=await db.team.findFirst({where:{id:a.teamId,status:"ACTIVE"},select:{updated_at:true}});if(!t)return problem(404,"Team unavailable");
 const result=await checkTeamQuota(a.teamId,resource);if(!result.allowed)return problem(403,"Account plan quota reached");
 const n=await db.team.updateMany({where:{id:a.teamId,updated_at:t.updated_at,status:"ACTIVE"},data:{updated_at:new Date()}});if(n.count!==1)return problem(409,"Team changed");
}
const accountFields=[...accountText,"email","website","industry","company_id","assigned_to","custom_fields","id"];
async function accountData(db:DB,a:MailboxActor,x:Record<string,unknown>){
 keycheck(x,accountFields);const d:Record<string,any>={};for(const k of accountText)if(x[k]!==undefined)d[k]=x[k]===null?null:txt(x[k],k==="description"?10000:512,k!=="name");
 if(x.email!==undefined){if(x.email===""||x.email===null)d.email=null;else{const email=canonicalEmail(x.email);if(!email)return problem(400,"Invalid email");d.email=email;}}
 if(x.website!==undefined){if(x.website===""||x.website===null)d.website=null;else{const url=safeLink(x.website);if(!url)return problem(400,"Invalid website");d.website=url;}}
 if(x.industry!==undefined){if(x.industry===""||x.industry===null)d.industry=null;else{const rows=await db.crm_Industry_Type.findMany({where:isObjectId(x.industry)?{id:x.industry}:{name:{equals:txt(x.industry,128),mode:"insensitive"}},take:2});if(rows.length!==1)return problem(400,"Industry unavailable; choose existing catalog entry");d.industry=rows[0].id;}}
 if(d.status===""||d.status===null)delete d.status;
 if(d.status!==undefined&&!["Active","Inactive"].includes(d.status))return problem(400,"Invalid account status");
 if(x.custom_fields!==undefined)d.custom_fields=customValues(x.custom_fields,(await getDefs(db,a)).definitions);
 return d;
}
async function duplicateAccount(db:DB,a:MailboxActor,data:Row,exclude?:string){
 const or=[];if(data.name)or.push({name:{equals:data.name,mode:"insensitive" as const}});if(data.email)or.push({email:{equals:data.email,mode:"insensitive" as const}});if(data.office_phone)or.push({office_phone:{equals:data.office_phone}});
 return or.length?db.crm_Accounts.findMany({where:{team_id:a.teamId,...(exclude?{id:{not:exclude}}:{}),OR:or},take:2}):[];
}
export async function createAccount(a:MailboxActor,x:Record<string,unknown>){
 const result=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const d=await accountData(db,a,x),name=txt(d.name,255).trim();if(x.id!==undefined)return problem(400,"Caller ID denied");
 const uid=await assignee(db,a,x.assigned_to),existing=await duplicateAccount(db,a,d);if(existing.length){
  if(existing.length===1&&existing[0].assigned_to===a.userId&&uid===a.userId&&Object.entries(d).every(([k,v])=>JSON.stringify((existing[0] as Row)[k])===JSON.stringify(v)))return existing[0];
  return problem(409,"Duplicate account requires explicit review");}
 await quota(db,a,"ACCOUNTS");const id=createHash("sha256").update("uoc-v1:accounts:"+a.teamId+":"+name.toLowerCase()).digest("hex").slice(0,24);
 const r=await db.crm_Accounts.create({data:{v:0,...d,name,id,company_id:"BSLT-"+id.slice(-8).toUpperCase(),status:"Active",assigned_to:uid,createdBy:a.userId,updatedBy:a.userId,team_id:a.teamId,documentsIDs:[],watchers:[],additional_emails:[]}});await audit(db,a,r.id,"CRM_ACCOUNT_CREATED");return r;});
 return projectResponse({newAccount:await compact(a,"accounts",result)});
}
export async function updateAccount(a:MailboxActor,x:Record<string,unknown>){
 const row=await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const r=await accountRow(db,a,x.id),d=await accountData(db,a,x);
 if(x.company_id!==undefined&&x.company_id!==""&&x.company_id!==r.company_id)return problem(409,"Company identifier is server-managed");
 if((await duplicateAccount(db,a,d,r.id)).length)return problem(409,"Duplicate account requires review");
 if(x.assigned_to!==undefined&&x.assigned_to!==r.assigned_to)d.assigned_to=await assignee(db,a,x.assigned_to);
 if(d.email!==undefined&&d.email!==r.email||d.office_phone!==undefined&&d.office_phone!==r.office_phone)Object.assign(d,{opt_in_boolean:false,double_opt_in_boolean:false,opt_in_verification_token:null,opt_in_ip:null,opt_in_timestamp:null,double_opt_in_ip:null,double_opt_in_timestamp:null});
 const n=await db.crm_Accounts.updateMany({where:{id:r.id,...scope(a),updatedAt:r.updatedAt},data:{...d,updatedBy:a.userId}});if(n.count!==1)return problem(409,"Account changed");await audit(db,a,r.id,"CRM_ACCOUNT_UPDATED");return db.crm_Accounts.findFirst({where:{id:r.id,team_id:a.teamId}});});
 return projectResponse({newAccount:await compact(a,"accounts",row)});
}
export async function archiveAccount(a:MailboxActor,id:unknown){
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const r=await accountRow(db,a,id);const n=await db.crm_Accounts.updateMany({where:{id:r.id,...scope(a),updatedAt:r.updatedAt},data:{status:"Inactive",opt_in_boolean:false,double_opt_in_boolean:false,opt_in_verification_token:null,opt_in_ip:null,opt_in_timestamp:null,double_opt_in_ip:null,double_opt_in_timestamp:null,updatedBy:a.userId}});if(n.count!==1)return problem(409,"Account changed");await audit(db,a,r.id,"CRM_ACCOUNT_ARCHIVED");});return projectResponse({message:"Account archived; records retained"});
}
export async function browserOppWrite(a:MailboxActor,x:Record<string,unknown>,update:boolean){
 keycheck(x,["id","name","description","next_step","lead_source","budget","expected_revenue","currency","close_date","sales_stage","type","assigned_to","account","contact","lead","assign_to_project"]);
 const result=await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const old=update?await opportunity(db,a,x.id):null;
  if(old&&old.invoiceIDs.length&&["account","contact","lead","assign_to_project","currency","budget","expected_revenue"].some(k=>x[k]!==undefined&&String(x[k]??"")!==String((old as Row)[k==="lead"?"lead_id":k==="assign_to_project"?"project":k]??"")))return problem(409,"Financial relationship requires separate review");
  const links={account:x.account!==undefined?nullableId(x.account):old?.account??null,contact:x.contact!==undefined?nullableId(x.contact):old?.contact??old?.connected_contacts[0]??null,lead_id:x.lead!==undefined?nullableId(x.lead):old?.lead_id??null,project:x.assign_to_project!==undefined?nullableId(x.assign_to_project):old?.project??null,assigned_to:x.assigned_to!==undefined&&x.assigned_to!==old?.assigned_to?await assignee(db,a,x.assigned_to):old?.assigned_to??a.userId};
  if(links.account)await accountRow(db,a,links.account);
  const c=links.contact?await rowFor(db,a,"contacts",links.contact):null,l=links.lead_id?await rowFor(db,a,"leads",links.lead_id):null;
  for(const r of [c,l])if(r&&(r.accountsIDs||r.account)&&(r.accountsIDs||r.account)!==links.account)return problem(409,"CRM relationship mismatch");
  if(c&&l&&!c.tags?.includes("leadId:"+l.id))return problem(409,"Contact and lead require verified relation");
  if(l?.project&&l.project!==links.project)return problem(409,"Lead project mismatch");if(links.project)await boardAccess(db,a,links.project,"structure");await localUser(db,a,links.assigned_to);
  const raw:Record<string,unknown>={};for(const k of ["name","description","next_step","lead_source","currency","close_date","sales_stage","type"])if(x[k]!==undefined&&x[k]!==null&&x[k]!=="")raw[k]=x[k];
  for(const k of ["budget","expected_revenue"])if(x[k]!==undefined){const v=x[k];if(v===null||v==="")raw[k]=0;else if(typeof v==="number"||typeof v==="string"&&/^\d{1,10}$/.test(v))raw[k]=Number(v);else return problem(400,"Invalid amount");}
  const data=await oppFields(db,raw);const requestedStage=data.sales_stage;delete data.sales_stage;
  if(old){const n=await db.crm_Opportunities.updateMany({where:{id:old.id,...oppScope(a),updatedAt:old.updatedAt},data:{...data,...links,connected_contacts:links.contact?[links.contact]:[],updatedBy:a.userId}});if(n.count!==1)return problem(409,"Opportunity changed");}
  else{await quota(db,a,"OPPORTUNITIES");}
  let row=old?await opportunity(db,a,old.id):await db.crm_Opportunities.create({data:{...(data as Prisma.crm_OpportunitiesUncheckedCreateInput),...links,name:txt(data.name,512),team_id:a.teamId,createdBy:a.userId,created_by:a.userId,status:"ACTIVE",connected_contacts:links.contact?[links.contact]:[],connected_documents:[],invoiceIDs:[]}});
  if(requestedStage&&requestedStage!==row.sales_stage)row=await changeStage(db,a,row,requestedStage);
  await audit(db,a,row.id,old?"CRM_OPPORTUNITY_UPDATED":"CRM_OPPORTUNITY_CREATED");return row;
 });
 return projectResponse({[update?"updatedOpportunity":"newOpportunity"]:await compact(a,"opportunities",result)});
}
