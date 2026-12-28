import {Prisma,type Form,type FormField} from "@prisma/client";
import {prismadb} from "@/lib/prisma";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {isObjectId} from "@/lib/tenant-policy";
import {resolveMailboxActor,type MailboxActor} from "@/lib/mailbox-sync";
import {projectAccess} from "@/lib/project-document-policy";
import {plain,color} from "@/lib/brand-boundary";
import {canonicalEmail} from "@/lib/session-policy";
import {securityRate} from "@/lib/password-reset";
import {createHash} from "node:crypto";
const types=["TEXT","TEXTAREA","EMAIL","PHONE","NUMBER","SELECT","MULTI_SELECT","CHECKBOX","RADIO","DATE","TIME","DATETIME","FILE","HIDDEN","CONSENT"] as const;
const mappings=["firstName","lastName","name","email","phone","company","jobTitle"];
export const validSlug=(v:unknown):v is string=>typeof v==="string"&&/^[a-z0-9][a-z0-9-]{0,119}$/.test(v);
const bounded=(v:unknown,max=512)=>{if(typeof v!=="string"||plain(v,max)!==v)return problem(400,"Invalid form text");return v;};
const nameOk=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(v)&&!["constructor","prototype","__proto__","form_slug","form_path","form_id","captcha_token","source_url","referrer","utm_source","utm_medium","utm_campaign","cf-turnstile-response"].includes(v);
function options(v:unknown){if(!Array.isArray(v))return [];return v.slice(0,50).flatMap(x=>typeof x==="string"&&plain(x,128)===x?[{value:x,label:x}]:x&&typeof x==="object"&&typeof x.value==="string"&&typeof x.label==="string"&&plain(x.value,128)===x.value&&plain(x.label,128)===x.label?[{value:x.value,label:x.label}]:[]);}
export function fieldView(f:FormField,admin=false){
 return {id:f.id,name:f.name,label:plain(f.label,128),placeholder:plain(f.placeholder,256)||null,help_text:plain(f.help_text,512)||null,field_type:f.field_type,is_required:f.is_required,is_visible:f.is_visible,min_length:f.min_length,max_length:f.max_length,position:f.position,options:options(f.options),...(admin?{lead_field_mapping:mappings.includes(f.lead_field_mapping||"")?f.lead_field_mapping:null,pattern:null}:{})};
}
export function publicFields(fields:FormField[]){
 const visible=fields.filter(f=>f.is_visible&&f.field_type!=="HIDDEN");
 if(visible.length>50||visible.some(f=>!nameOk(f.name)||f.pattern||f.field_type==="FILE")||new Set(visible.map(f=>f.name)).size!==visible.length)return problem(409,"Form requires field review");
 return visible;
}
export const formScope=(a:MailboxActor,write=false):Prisma.FormWhereInput=>({team_id:a.teamId,OR:[{created_by:a.userId},...(write?(a.isAdmin?[{visibility:"PUBLIC" as const}]:[]):[{visibility:"PUBLIC" as const}])]});
export async function managedForm(db:DB,a:MailboxActor,id:unknown,write=false){
 if(!isObjectId(id))return problem(400,"Invalid form");
 const f=await db.form.findFirst({where:{id,...formScope(a,write)}});
 if(!f)return problem(404,"Form unavailable");
 if(f.project_id)await projectAccess(db,a,f.project_id,write);return f;
}
export async function publicForm(db:DB,ref:unknown,byId=false){
 if(byId?!isObjectId(ref):!validSlug(ref))return problem(404,"Form unavailable");
 const f=await db.form.findFirst({where:{...(byId?{id:ref as string}:{slug:ref as string}),status:"ACTIVE",visibility:"PUBLIC"},include:{fields:{orderBy:{position:"asc"},take:51}}});
 if(!f)return problem(404,"Form unavailable");
 const owner=await resolveMailboxActor(f.created_by,db);
 if(!owner||owner.teamId!==f.team_id)return problem(404,"Form unavailable");
 if(f.project_id)await projectAccess(db,owner,f.project_id,true);
 return {...f,fields:publicFields(f.fields)};
}
export function publicView(f:Form&{fields:FormField[]}){
 return{id:f.id,name:plain(f.name,128),description:plain(f.description,2000),status:f.status,fields:f.fields.map(x=>fieldView(x)),primary_color:color(f.primary_color)||"#F54029",custom_css:null,require_captcha:f.require_captcha,captcha_site_key:null,submission_behavior:"MESSAGE",redirect_url:null,success_message:plain(f.success_message,512)||"Thank you for your submission!"};
}
export async function adminView(db:DB,a:MailboxActor,f:Form){
 const fields:FormField[]=await db.formField.findMany({where:{form_id:f.id},orderBy:{position:"asc"},take:50});
 return {...publicView({...f,fields:[]}),fields:fields.map(x=>fieldView(x,true)),visibility:f.visibility,project_id:f.project_id,created_by:f.created_by,slug:f.slug,team_id:f.team_id,createdAt:f.createdAt,updatedAt:f.updatedAt,submission_count:f.submission_count,view_count:f.view_count,notify_emails:[],webhook_url:null,auto_respond:false,auto_respond_subject:null,auto_respond_body:null,_count:{submissions:await db.formSubmission.count({where:{form_id:f.id,team_id:a.teamId}})}};
}
export async function listForms(a:MailboxActor,projectId?:string){
 await confirmActor(prismadb,a);if(projectId)await projectAccess(prismadb,a,projectId);
 const rows:Form[]=await prismadb.form.findMany({where:{...formScope(a),...(projectId?{project_id:projectId}:{})},take:100,orderBy:{createdAt:"desc"}});
 const out=[];for(const f of rows){try{await managedForm(prismadb,a,f.id);out.push(await adminView(prismadb,a,f));}catch{}}
 await confirmActor(prismadb,a);return out;
}
export function fieldInput(v:unknown,index:number){
 if(!v||typeof v!=="object"||Array.isArray(v))return problem(400,"Invalid field");
 const x=v as Record<string,unknown>,name=x.name||"field_"+index;
 if(!nameOk(name)||!types.includes(x.field_type as any))return problem(400,"Invalid field name or type");
 if(x.pattern)return problem(409,"Custom patterns require review");
 const min=x.min_length??null,max=x.max_length??null;
 for(const n of [min,max])if(n!==null&&(typeof n!=="number"||!Number.isInteger(n)||n<0||n>4096))return problem(400,"Invalid field length");
 if(typeof min==="number"&&typeof max==="number"&&min>max)return problem(400,"Invalid field length");
 return{name,label:bounded(x.label??"Field",128),field_type:x.field_type as typeof types[number],is_required:x.is_required===true,is_visible:x.is_visible!==false,position:index,placeholder:x.placeholder?bounded(x.placeholder,256):null,help_text:x.help_text?bounded(x.help_text,512):null,options:options(x.options),min_length:min as number|null,max_length:max as number|null,lead_field_mapping:mappings.includes(String(x.lead_field_mapping))?String(x.lead_field_mapping):null};
}
export function formSettings(b:Record<string,unknown>){
 const data:Record<string,unknown>={};
 for(const k of ["name","description","success_message"])if(b[k]!==undefined)data[k]=bounded(b[k],k==="name"?128:k==="success_message"?512:2000);
 if(b.visibility!==undefined){if(!["PUBLIC","PRIVATE"].includes(String(b.visibility)))return problem(400,"Invalid visibility");data.visibility=b.visibility;}
 if(b.status!==undefined){if(!["DRAFT","ACTIVE","PAUSED","ARCHIVED"].includes(String(b.status)))return problem(400,"Invalid status");data.status=b.status;}
 if(b.primary_color!==undefined){if(!color(b.primary_color))return problem(400,"Invalid color");data.primary_color=color(b.primary_color);}
 if(b.require_captcha!==undefined){if(typeof b.require_captcha!=="boolean")return problem(400,"Invalid captcha requirement");data.require_captcha=b.require_captcha;}
 // Explicit unsafe config cannot be enabled; existing sensitive settings never projected.
 if(b.redirect_url||b.webhook_url||b.auto_respond===true||(Array.isArray(b.notify_emails)&&b.notify_emails.length)||b.captcha_secret_key||b.submission_behavior==="REDIRECT")return problem(409,"External form integrations require verified configuration");
 return data as Prisma.FormUncheckedUpdateInput;
}
export async function readPublicBody(req:Request){
 const cap=65536,n=Number(req.headers.get("content-length")||0);if(n>cap)return problem(413,"Request too large");
 const reader=req.body?.getReader();if(!reader)return problem(400,"Invalid request");
 const chunks:Uint8Array[]=[];let total=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>cap){await reader.cancel();return problem(413,"Request too large");}chunks.push(value);}}finally{reader.releaseLock();}
 const buffer=Buffer.concat(chunks),type=req.headers.get("content-type")||"";
 if(type.startsWith("application/json")){try{const b=JSON.parse(buffer.toString("utf8"));if(b&&typeof b==="object"&&!Array.isArray(b))return b as Record<string,unknown>;}catch{}return problem(400,"Invalid form data");}
 if(type.startsWith("multipart/form-data")){
  const f=await new Response(new Uint8Array(buffer),{headers:{"content-type":type}}).formData();const data:Record<string,unknown>=Object.create(null);let slug:unknown;
  for(const [key,val] of Array.from(f.entries())){if(typeof val!=="string")return problem(409,"File intake requires private upload verification");if(key==="form_slug"){slug=val;continue;}if(["source_url","referrer","utm_source","utm_medium","utm_campaign","captcha_token","cf-turnstile-response"].includes(key))continue;if(Object.hasOwn(data,key))return problem(400,"Duplicate form field");data[key]=val;}
  return{form_slug:slug,data};
 }
 return problem(400,"Unsupported form content type");
}
export function submissionData(fields:FormField[],input:unknown){
 if(!input||typeof input!=="object"||Array.isArray(input))return problem(400,"Invalid form data");
 const b=input as Record<string,unknown>,data:Record<string,string|boolean|string[]>=Object.create(null);
 for(const k of Object.keys(b))if(!fields.some(f=>f.name===k))return problem(400,"Unexpected form field");
 const mapped:Record<string,string>={};
 for(const f of fields){
  const v=b[f.name];if(v===undefined||v===null||v===""){if(f.is_required)return problem(400,"Required form field missing");continue;}
  let value:string|boolean|string[];
  if(f.field_type==="CONSENT"||f.field_type==="CHECKBOX"){if(![true,false,"true","false","on"].includes(v as any))return problem(400,"Invalid checkbox");value=v===true||v==="true"||v==="on";if(f.is_required&&!value)return problem(400,"Required checkbox missing");}
  else if(f.field_type==="MULTI_SELECT"){if(!Array.isArray(v)||v.length>20||!v.every(x=>typeof x==="string"&&options(f.options).some(o=>o.value===x)))return problem(400,"Invalid selection");value=v as string[];}
  else{value=bounded(v,Math.min(f.max_length??4096,4096));if(value.length<(f.min_length??0))return problem(400,"Invalid field length");if(f.field_type==="EMAIL"){const e=canonicalEmail(value);if(!e)return problem(400,"Invalid email");value=e;}
   if(f.field_type==="PHONE"&&!/^\+?[0-9 ()-]{5,32}$/.test(value))return problem(400,"Invalid phone");
   if(f.field_type==="NUMBER"&&(!/^-?\d+(\.\d+)?$/.test(value)||!Number.isFinite(Number(value))))return problem(400,"Invalid number");
   if(["SELECT","RADIO"].includes(f.field_type)&&!options(f.options).some(o=>o.value===value))return problem(400,"Invalid selection");
  }
  data[f.name]=value;if(typeof value==="string"&&mappings.includes(f.lead_field_mapping||""))mapped[f.lead_field_mapping!]=value;
 }
 return{data,extracted_email:canonicalEmail(mapped.email),extracted_phone:mapped.phone?.slice(0,32)||null,extracted_name:[mapped.firstName,mapped.lastName].filter(Boolean).join(" ")||mapped.name||null,extracted_company:mapped.company||null};
}
export async function receiveForm(slug:unknown,input:unknown){
 const f=await publicForm(prismadb,slug);if(f.require_captcha)return problem(409,"CAPTCHA provider requires verified form configuration");
 submissionData(f.fields,input);
 if(!await securityRate("form-intake",f.id,100,3600000)||!await securityRate("form-intake-global","all",1000,3600000))return problem(429,"Try again later");
 await prismadb.$transaction(async(db:DB)=>{
  const current=await publicForm(db,slug);if(current.id!==f.id||current.team_id!==f.team_id||current.require_captcha)return problem(409,"Form changed");
  const value=submissionData(current.fields,input);
  await db.formSubmission.create({data:{form_id:current.id,team_id:current.team_id,...value,status:"NEW"}});
  const r=await db.form.updateMany({where:{id:current.id,team_id:current.team_id,status:"ACTIVE",visibility:"PUBLIC"},data:{submission_count:{increment:1}}});if(r.count!==1)return problem(409,"Form changed");
  await db.systemActivity.create({data:{team_id:current.team_id,userId:current.created_by,resource:current.id,action:"FORM_SUBMISSION_RECEIVED"}});
 });
 return {success:true,message:publicView(f).success_message,redirect_url:null,reviewRequired:true};
}
export async function managedSubmission(db:DB,a:MailboxActor,id:unknown,write=false){
 if(!isObjectId(id))return problem(400,"Invalid submission");
 const s=await db.formSubmission.findFirst({where:{id,team_id:a.teamId}});
 if(!s)return problem(404,"Submission unavailable");
 const f=await managedForm(db,a,s.form_id,write);return{s,f};
}
export async function submissionView(db:DB,a:MailboxActor,s:Prisma.FormSubmissionGetPayload<{}>,f:Form){
 const lead=s.lead_id?await db.crm_Leads.findFirst({where:{id:s.lead_id,team_id:a.teamId,...(a.isAdmin?{}:{assigned_to:a.userId})},select:{id:true}}):null;
 const fields:FormField[]=await db.formField.findMany({where:{form_id:f.id,is_visible:true},take:50});
 const data:Record<string,unknown>={};for(const field of fields)if(nameOk(field.name)&&s.data&&typeof s.data==="object"&&!Array.isArray(s.data)){const val=(s.data as Record<string,unknown>)[field.name];if(typeof val==="string")data[field.name]=plain(val,4096);else if(typeof val==="boolean")data[field.name]=val;else if(Array.isArray(val))data[field.name]=val.filter(v=>typeof v==="string").slice(0,20).map(v=>plain(v,128));}
 return{id:s.id,form_id:f.id,data,extracted_email:canonicalEmail(s.extracted_email),extracted_phone:plain(s.extracted_phone,32)||null,extracted_name:plain(s.extracted_name,512)||null,extracted_company:plain(s.extracted_company,512)||null,status:s.status,is_deleted:s.is_deleted,lead_id:lead?.id||null,source_url:null,createdAt:s.createdAt,form:{id:f.id,name:plain(f.name,128),slug:f.slug}};
}
export async function listSubmissions(a:MailboxActor,id?:string,limit=100,includeDeleted=true){
 await confirmActor(prismadb,a);const forms=id?[await managedForm(prismadb,a,id)]:await prismadb.form.findMany({where:formScope(a),take:100});
 const allowed:Form[]=[];for(const f of forms){try{await managedForm(prismadb,a,f.id);allowed.push(f);}catch{}}
 const rows:Prisma.FormSubmissionGetPayload<{}>[]=await prismadb.formSubmission.findMany({where:{team_id:a.teamId,form_id:{in:allowed.map(f=>f.id)},...(includeDeleted?{}:{is_deleted:false})},orderBy:{createdAt:"desc"},take:limit});
 const out=[];for(const s of rows){const f=allowed.find(x=>x.id===s.form_id);if(f)out.push(await submissionView(prismadb,a,s,f));}
 await confirmActor(prismadb,a);return out;
}
export async function convertFormSubmission(db:DB,a:MailboxActor,id:unknown){
 await confirmActor(db,a);const{s,f}=await managedSubmission(db,a,id,true);
 if(s.is_deleted||["SPAM","ARCHIVED"].includes(s.status))return problem(409,"Submission unavailable");
 if(s.lead_id){const existing=await db.crm_Leads.findFirst({where:{id:s.lead_id,team_id:a.teamId,...(a.isAdmin?{}:{assigned_to:a.userId})},select:{id:true}});if(!existing)return problem(409,"Existing lead requires review");return existing;}
 if(!f.project_id)return problem(409,"Form needs a project");await projectAccess(db,a,f.project_id,true);
 const email=canonicalEmail(s.extracted_email),phone=plain(s.extracted_phone,32)||null;
 if((email||phone)&&await db.crm_Leads.findFirst({where:{team_id:a.teamId,OR:[...(email?[{email:{equals:email,mode:"insensitive" as const}}]:[]),...(phone?[{phone}]:[])]},select:{id:true}}))return problem(409,"Possible existing lead requires review");
 const leadId=createHash("sha256").update("uoc-form-lead:"+s.id).digest("hex").slice(0,24);
 const parts=(plain(s.extracted_name,512)||"Unknown").split(/\s+/);
 const r=await db.formSubmission.updateMany({where:{id:s.id,team_id:a.teamId,form_id:f.id,is_deleted:false,OR:[{lead_id:null},{lead_id:{isSet:false}}]},data:{lead_id:leadId,status:"CONVERTED",converted_at:new Date()}});if(r.count!==1)return problem(409,"Submission changed");
 await db.crm_Leads.create({data:{id:leadId,team_id:a.teamId,assigned_to:a.userId,createdBy:a.userId,project:f.project_id,firstName:parts.slice(0,-1).join(" "),lastName:parts.at(-1)||"Unknown",email,phone,company:plain(s.extracted_company,512)||null,lead_source:"Reviewed form submission",status:"NEW",opt_out:true,opt_in_boolean:false,double_opt_in_boolean:false}});
 await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:s.id,action:"FORM_SUBMISSION_CONVERTED"}});return{id:leadId};
}
