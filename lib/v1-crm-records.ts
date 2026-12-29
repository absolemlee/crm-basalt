import {Prisma,PipelineStage,type crm_Accounts,type crm_Contacts,type crm_Leads} from "@prisma/client";
import {prismadb} from "@/lib/prisma";
import {body,plain,safeLink} from "@/lib/brand-boundary";
import {apiSuccess,apiPaginatedSuccess} from "@/lib/api-response";
import {problem,type DB} from "@/lib/campaign-policy";
import {confirmKey,id,pagination,text,type KeyActor} from "@/lib/v1-boundary";
import {canonicalEmail} from "@/lib/session-policy";
import {projectAccess} from "@/lib/project-document-policy";
import {createHash} from "node:crypto";
type Kind="accounts"|"contacts"|"leads";
type Row=crm_Accounts|crm_Contacts|crm_Leads;
const config={
 accounts:{required:"name",fields:["name","email","description","status","type","website","annual_revenue","employees","office_phone","billing_street","billing_city","billing_state","billing_country","billing_postal_code","shipping_street","shipping_city","shipping_state","shipping_country","shipping_postal_code"],search:["name","email","website"],filters:["name","status"]},
 contacts:{required:"last_name",fields:["first_name","last_name","email","personal_email","office_phone","mobile_phone","description","website","type","tags","social_twitter","social_facebook","social_linkedin","social_instagram","social_youtube","social_tiktok"],search:["first_name","last_name","email"],filters:["email","status","type"]},
 leads:{required:"lastName",fields:["firstName","lastName","company","jobTitle","email","phone","description","lead_source","status","type","social_twitter","social_facebook","social_linkedin"],search:["firstName","lastName","email","company"],filters:["status","email","company","pipeline_stage"]}
};
function fields(kind:Kind,b:Record<string,unknown>){
 const c=config[kind],out:Record<string,unknown>={};
 for(const k of Object.keys(b)){
  if(!c.fields.includes(k))return problem(400,"Unsupported record field");
  const v=b[k];
  if(v===null&&k!==c.required&&k!=="tags"){out[k]=null;continue;}
  if(k==="email"||k==="personal_email"){const e=canonicalEmail(v);if(!e)return problem(400,"Invalid email");out[k]=e;}
  else if(k==="website"){if(!safeLink(v))return problem(400,"Invalid website");out[k]=safeLink(v);}
  else if(k==="tags"){if(!Array.isArray(v)||v.length>30||v.some(t=>typeof t!=="string"||/^(leadId|contactId|accountId):/i.test(t)))return problem(400,"Invalid tags");out[k]=v.map(t=>text(t,80,true));}
  else out[k]=text(v,k==="description"?10000:512,k===c.required);
 }
 return out;
}
function view(kind:Kind,row:Row){
 const r=row as unknown as Record<string,unknown>,out:Record<string,unknown>={id:r.id,team_id:r.team_id,updatedAt:r.updatedAt,createdAt:r.createdAt??r.cratedAt};
 for(const k of config[kind].fields){const v=r[k];out[k]=Array.isArray(v)?v.filter(t=>typeof t==="string"&&!/^(leadId|contactId|accountId):/i.test(t)).map(t=>plain(t,80)).filter(Boolean):typeof v==="boolean"?v:v==null?null:plain(v,k==="description"?10000:512);}
 if(kind!=="accounts"){out.opt_out=r.opt_out===true;out.status=typeof r.status==="boolean"?r.status:plain(r.status,128);out.accountsIDs=r.accountsIDs??null;}
 if(kind==="leads"){out.pipeline_stage=r.pipeline_stage;out.outreach_status=r.outreach_status;}
 return out;
}
async function localAccount(db:DB,a:KeyActor,value:string|null|undefined){
 if(value&&!await db.crm_Accounts.findFirst({where:{id:value,team_id:a.teamId},select:{id:true}}))return problem(404,"Record relation unavailable");
}
async function checked(db:DB,a:KeyActor,kind:Kind,r:Row){
 if(r.assigned_to&&!await db.users.findFirst({where:{id:r.assigned_to,team_id:a.teamId},select:{id:true}}))return problem(404,"Record relation unavailable");
 if(kind==="accounts"){await localAccount(db,a,(r as crm_Accounts).parent_account_id);}
 else{
  await localAccount(db,a,(r as crm_Contacts|crm_Leads).accountsIDs);
  if(kind==="contacts"){const c=r as crm_Contacts;await localAccount(db,a,c.account);if(c.account&&c.accountsIDs&&c.account!==c.accountsIDs)return problem(404,"Record relation unavailable");}
  if(kind==="leads"&&(r as crm_Leads).project)await projectAccess(db,a,(r as crm_Leads).project!);
 }
 return r;
}
async function load(db:DB,a:KeyActor,kind:Kind,value:unknown){
 const where={id:id(value),team_id:a.teamId};
 const row=kind==="accounts"?await db.crm_Accounts.findFirst({where}):kind==="contacts"?await db.crm_Contacts.findFirst({where}):await db.crm_Leads.findFirst({where});
 if(!row)return problem(404,"Record unavailable");return checked(db,a,kind,row);
}
export async function recordDetail(a:KeyActor,kind:Kind,value:unknown){
 const r=await load(prismadb,a,kind,value),out=view(kind,r);
 if(kind==="accounts"){
  const [contacts,leads]=await Promise.all([prismadb.crm_Contacts.findMany({where:{team_id:a.teamId,accountsIDs:r.id},take:101,orderBy:{id:"asc"}}),prismadb.crm_Leads.findMany({where:{team_id:a.teamId,accountsIDs:r.id},take:101,orderBy:{id:"asc"}})]);
  const cs=[],ls=[];
  for(const c of contacts.slice(0,100)){try{await checked(prismadb,a,"contacts",c);cs.push({id:c.id,first_name:plain(c.first_name,512),last_name:plain(c.last_name,512),email:canonicalEmail(c.email)});}catch{}}
  for(const l of leads.slice(0,100)){try{await checked(prismadb,a,"leads",l);ls.push({id:l.id,firstName:plain(l.firstName,512),lastName:plain(l.lastName,512),email:canonicalEmail(l.email)});}catch{}}
  Object.assign(out,{contacts:cs,leads:ls,related_records_truncated:contacts.length>100||leads.length>100});
 }
 await confirmKey(prismadb,a);return apiSuccess(out);
}
export async function recordList(req:Request,a:KeyActor,kind:Kind){
 const {url,page,pageSize,skip}=pagination(req),c=config[kind],where:Record<string,unknown>={team_id:a.teamId};
 for(const k of c.filters){const v=url.searchParams.get(k);if(!v)continue;
  if(k==="status"&&kind==="contacts"){if(v!=="true"&&v!=="false")return problem(400,"Invalid status");where[k]=v==="true";}
  else if(k==="pipeline_stage"){if(!Object.values(PipelineStage).includes(v as never))return problem(400,"Invalid stage");where[k]=v;}
  else where[k]=["name","email","company"].includes(k)?{contains:text(v,128),mode:"insensitive"}:text(v,128);
 }
 const search=url.searchParams.get("search");if(search)where.OR=c.search.map(k=>({[k]:{contains:text(search,128),mode:"insensitive"}}));
 const args={skip,take:pageSize};
 let rows:Row[],total:number;
 if(kind==="accounts"){const w=where as Prisma.crm_AccountsWhereInput;[rows,total]=await Promise.all([prismadb.crm_Accounts.findMany({...args,where:w,orderBy:{createdAt:"desc"}}),prismadb.crm_Accounts.count({where:w})]);}
 else if(kind==="contacts"){const w=where as Prisma.crm_ContactsWhereInput;[rows,total]=await Promise.all([prismadb.crm_Contacts.findMany({...args,where:w,orderBy:{cratedAt:"desc"}}),prismadb.crm_Contacts.count({where:w})]);}
 else {const w=where as Prisma.crm_LeadsWhereInput;[rows,total]=await Promise.all([prismadb.crm_Leads.findMany({...args,where:w,orderBy:{createdAt:"desc"}}),prismadb.crm_Leads.count({where:w})]);}
 const out=[];for(const r of rows){try{await checked(prismadb,a,kind,r);out.push(view(kind,r));}catch{}}
 await confirmKey(prismadb,a);return apiPaginatedSuccess(out,total,page,pageSize);
}
async function duplicates(db:DB,a:KeyActor,kind:Kind,data:Record<string,unknown>,exclude?:string){
 const val=kind==="accounts"?data.name:data.email;if(typeof val!=="string"||!val)return [];
 const common={team_id:a.teamId,...(exclude?{id:{not:exclude}}:{})},f={equals:val,mode:"insensitive" as const};
 return kind==="accounts"?db.crm_Accounts.findMany({where:{...common,name:f},take:2}):kind==="contacts"?db.crm_Contacts.findMany({where:{...common,email:f},take:2}):db.crm_Leads.findMany({where:{...common,email:f},take:2});
}
export async function recordCreate(req:Request,a:KeyActor,kind:Kind){
 const b=await body(req),data=fields(kind,b),name=text(data[config[kind].required],512,true);
 if(name!==name.trim())return problem(400,"Invalid name");
 const result=await prismadb.$transaction(async(db:DB)=>{
  await confirmKey(db,a,true);
  const same=await duplicates(db,a,kind,data);
  if(same.length){if(same.length!==1)return problem(409,"Duplicate records require review");const r=await checked(db,a,kind,same[0]);if(Object.entries(data).every(([k,v])=>JSON.stringify((r as unknown as Record<string,unknown>)[k])===JSON.stringify(v)))return {r,status:200};return problem(409,"Duplicate record; use explicit update");}
  const identity=kind==="accounts"?name.toLowerCase():data.email;
  const common={...(typeof identity==="string"?{id:createHash("sha256").update("uoc-v1:"+kind+":"+a.teamId+":"+identity).digest("hex").slice(0,24)}:{}),team_id:a.teamId,createdBy:a.userId,assigned_to:a.userId,v:0};
  const r=kind==="accounts"?await db.crm_Accounts.create({data:{status:"Active",type:"Customer",...data,...common,name,documentsIDs:[],watchers:[],additional_emails:[]}}):
   kind==="contacts"?await db.crm_Contacts.create({data:{type:"Customer",...data,...common,last_name:name,created_by:a.userId,opt_out:true,email_unsubscribed:true,notes:[],opportunitiesIDs:[],documentsIDs:[]}}):
   await db.crm_Leads.create({data:{status:"NEW",type:"DEMO",lead_source:"API",campaign:"",...data,...common,lastName:name,opt_out:true,documentsIDs:[],additional_emails:[]}});
  await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:r.id,action:"API_CRM_RECORD_CREATED"}});return {r,status:201};
 });return apiSuccess(view(kind,result.r),undefined,result.status);
}
export async function recordUpdate(req:Request,a:KeyActor,kind:Kind,value:unknown,archive=false){
 const data=archive?{}:fields(kind,await body(req));
 const r=await prismadb.$transaction(async(db:DB)=>{
  await confirmKey(db,a,true);const old=await load(db,a,kind,value);
  if((await duplicates(db,a,kind,data,old.id)).length)return problem(409,"Duplicate record requires review");
  const changed=(k:string)=>data[k]!==undefined&&data[k]!== (old as unknown as Record<string,unknown>)[k];
  const where={id:old.id,team_id:a.teamId,updatedAt:old.updatedAt};
  const common={...data,updatedBy:a.userId};
  const reset={opt_in_boolean:false,double_opt_in_boolean:false,opt_in_verification_token:null,opt_in_ip:null,opt_in_timestamp:null,double_opt_in_ip:null,double_opt_in_timestamp:null};
  const result=kind==="accounts"?await db.crm_Accounts.update({where,data:{...common,...(changed("email")?reset:{}),...(archive?{status:"Inactive"}:{})}}):
   kind==="contacts"?await db.crm_Contacts.update({where,data:{...common,...(changed("email")||changed("personal_email")||changed("mobile_phone")||changed("office_phone")?{opt_out:true,email_unsubscribed:true}:{}),...(archive?{status:false,opt_out:true,email_unsubscribed:true}:{}),last_activity:new Date()}}):
   await db.crm_Leads.update({where,data:{...common,...(changed("email")||changed("phone")?{...reset,opt_out:true}:{}),...(archive?{status:"ARCHIVED",opt_out:true}:{})}});
  await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:old.id,action:archive?"API_CRM_RECORD_ARCHIVED":"API_CRM_RECORD_UPDATED"}});return result;
 });return apiSuccess(archive?{id:r.id,deleted:true}:view(kind,r));
}
