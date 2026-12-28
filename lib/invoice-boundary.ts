import type {Invoices,Prisma,crm_Opportunities} from "@prisma/client";
import {createHash} from "node:crypto";
import {prismadb} from "@/lib/prisma";
import type {MailboxActor} from "@/lib/mailbox-sync";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {boardAccess,boardTouch,projectId,projectResponse,projectScope} from "@/lib/project-boundary";
import {opportunity,oppScope} from "@/lib/v1-boundary";
import {contactMutationScope} from "@/lib/tenant-policy";
import {plain} from "@/lib/brand-boundary";

const audit=(db:DB,a:MailboxActor,id:string,action:string)=>db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id,action}});
const text=(v:unknown,max:number,empty=false)=>typeof v==="string"&&plain(v,max)===v&&(empty||v.trim())?v:problem(400,"Invalid invoice text");
function keys(x:Record<string,unknown>,allow:string[]){if(Object.keys(x).some(k=>!allow.includes(k)))return problem(400,"Unsupported invoice field");}
export function invoiceAmount(v:unknown){
 if(typeof v!=="string"||!/^\d{1,7}(?:\.\d{1,2})?$/.test(v))return problem(400,"Invalid invoice amount");
 const [whole,fraction=""]=v.split("."),cents=Number(whole)*100+Number(fraction.padEnd(2,"0"));
 if(!Number.isSafeInteger(cents)||cents<=0||cents>999999999)return problem(400,"Invalid invoice amount");return (cents/100).toFixed(2);
}
const currency=(v:unknown)=>typeof v==="string"&&/^[A-Z]{3}$/.test(v)?v:"";
const invoiceScope=(a:MailboxActor):Prisma.InvoicesWhereInput=>({team_id:a.teamId,...(a.isAdmin?{}:{assigned_user_id:a.userId})});
async function account(db:DB,a:MailboxActor,id:string){
 const c=await db.crm_Accounts.findFirst({where:{id,team_id:a.teamId,...(a.isAdmin?{}:{OR:[{createdBy:a.userId},{assigned_to:a.userId}]})}});
 if(!c)return problem(404,"Invoice account unavailable");return c;
}
async function projectOpp(db:DB,a:MailboxActor,id:unknown,write=false){
 const o=await db.project_Opportunities.findUnique({where:{id:projectId(id)}});if(!o)return problem(404,"Opportunity unavailable");
 const b=await boardAccess(db,a,o.project,write?"manage":"read");if(write&&o.status==="ARCHIVED")return problem(409,"Archived opportunity is read-only");return {o,b};
}
async function crmOpp(db:DB,a:MailboxActor,id:unknown){
 const o=await opportunity(db,a,id);
 for(const contact of Array.from(new Set(o.connected_contacts))){const r=await db.crm_Contacts.findFirst({where:{id:contact,...contactMutationScope(a)},select:{id:true,accountsIDs:true}});if(!r||r.accountsIDs&&r.accountsIDs!==o.account)return problem(404,"Opportunity contact unavailable");}
 return o;
}
function mutable(i:Invoices){
 if(i.status==="Archived"||i.payment_status!=="UNPAID"||i.surge_payment_id||i.surge_payment_link||i.mercury_invoice_id)return problem(409,"Historical or payment-linked invoice is read-only");
}
export async function accessInvoice(db:DB,a:MailboxActor,id:unknown,write=false){
 const i=await db.invoices.findFirst({where:{id:projectId(id),...invoiceScope(a)}});if(!i)return problem(404,"Invoice unavailable");
 if(i.assigned_user_id&&!await db.users.findFirst({where:{id:i.assigned_user_id,team_id:a.teamId,userStatus:"ACTIVE"},select:{id:true}}))return problem(404,"Invoice assignee unavailable");
 if(i.assigned_account_id)await account(db,a,i.assigned_account_id);
 if(i.opportunityIDs.length>100||i.projectOpportunityIDs.length>100)return problem(409,"Invoice relations require review");
 for(const id of i.opportunityIDs){const o=await crmOpp(db,a,id);if(o.account&&o.account!==i.assigned_account_id)return problem(404,"Invoice opportunity account unavailable");}
 for(const id of i.projectOpportunityIDs)await projectOpp(db,a,id);
 if(write)mutable(i);
 return i;
}
function safeItems(v:unknown){
 if(!Array.isArray(v)||v.length>100)return [];
 return v.flatMap(x=>{if(!x||typeof x!=="object"||Array.isArray(x))return [];const i=x as Record<string,unknown>;
 const q=i.quantity,p=i.unit_price,t=i.total_price;if(typeof q!=="number"||typeof p!=="number"||typeof t!=="number"||![q,p,t].every(n=>Number.isFinite(n)&&n>=0&&n<=10000000))return [];
 return [{description:plain(i.description,512),quantity:q,unit_price:p,total_price:t}];});
}
async function invoiceView(db:DB,a:MailboxActor,i:Invoices){
 const user=i.assigned_user_id?await db.users.findFirst({where:{id:i.assigned_user_id,team_id:a.teamId,userStatus:"ACTIVE"},select:{name:true}}):null;
 const opportunities=[];for(const id of i.opportunityIDs){const o=await crmOpp(db,a,id);opportunities.push({id:o.id,name:plain(o.name,512)});}
 return {id:i.id,v:i.v,date_created:i.date_created,last_updated:i.last_updated,date_received:i.date_received,date_of_case:i.date_of_case,date_tax:i.date_tax,date_due:i.date_due,
 description:plain(i.description,5000),document_type:plain(i.document_type,64),favorite:i.favorite,variable_symbol:plain(i.variable_symbol,64),constant_symbol:plain(i.constant_symbol,64),specific_symbol:plain(i.specific_symbol,64),order_number:plain(i.order_number,128),internal_number:plain(i.internal_number,128),invoice_number:plain(i.invoice_number,128),invoice_amount:plain(i.invoice_amount,32),invoice_file_mimeType:plain(i.invoice_file_mimeType,128),invoice_file_url:"",invoice_items:safeItems(i.invoice_items),invoice_type:plain(i.invoice_type,64),invoice_currency:currency(i.invoice_currency),invoice_language:plain(i.invoice_language,32),
 partner:plain(i.partner,255),partner_street:plain(i.partner_street,255),partner_city:plain(i.partner_city,128),partner_zip:plain(i.partner_zip,32),partner_country:plain(i.partner_country,128),partner_country_code:plain(i.partner_country_code,8),partner_business_street:plain(i.partner_business_street,255),partner_business_city:plain(i.partner_business_city,128),partner_business_zip:plain(i.partner_business_zip,32),partner_business_country:plain(i.partner_business_country,128),partner_business_country_code:plain(i.partner_business_country_code,8),partner_email:plain(i.partner_email,320),partner_phone_number:plain(i.partner_phone_number,40),partner_phone_prefix:plain(i.partner_phone_prefix,16),
 status:plain(i.status,32),payment_status:plain(i.payment_status,32),surge_payment_id:null,surge_payment_link:null,mercury_invoice_id:null,rossum_annotation_id:null,rossum_annotation_url:null,rossum_status:null,rossum_document_id:null,rossum_document_url:null,rossum_annotation_json_url:null,rossum_annotation_xml_url:null,money_s3_url:null,partner_bank:null,partner_account_number:null,partner_account_bank_number:null,partner_IBAN:null,partner_SWIFT:null,partner_BIC:null,partner_VAT_number:null,partner_TAX_number:null,partner_TAX_local_number:null,
 assigned_user_id:i.assigned_user_id,assigned_account_id:i.assigned_account_id,team_id:a.teamId,visibility:i.visibility,connected_documents:[],opportunityIDs:i.opportunityIDs,projectOpportunityIDs:i.projectOpportunityIDs,users:user?{name:plain(user.name,128)}:null,opportunities};
}
export async function getInvoiceData(a:MailboxActor,id:unknown){const row=await accessInvoice(prismadb,a,id);const v=await invoiceView(prismadb,a,row);await confirmActor(prismadb,a);await accessInvoice(prismadb,a,id);return v;}
export async function listInvoiceData(a:MailboxActor,user?:string){
 if(user)projectId(user);
 const rows:Invoices[]=await prismadb.invoices.findMany({where:{...invoiceScope(a),...(user?{AND:[{assigned_user_id:user}]}:{}),OR:[{status:{not:"Archived"}},{status:null},{status:{isSet:false}}]},take:200,orderBy:{date_created:"desc"}});
 const out=[];for(const row of rows){try{const i=await accessInvoice(prismadb,a,row.id);out.push(await invoiceView(prismadb,a,i));}catch{}}
 await confirmActor(prismadb,a);return out;
}
async function touchOpp(db:DB,a:MailboxActor,o:crm_Opportunities,invoiceId:string){
 if(o.invoiceIDs.length>=100&&!o.invoiceIDs.includes(invoiceId))return problem(409,"Invoice link limit");
 const n=await db.crm_Opportunities.updateMany({where:{id:o.id,...oppScope(a),updatedAt:o.updatedAt},data:{invoiceIDs:{set:Array.from(new Set([...o.invoiceIDs,invoiceId]))},updatedBy:a.userId}});if(n.count!==1)return problem(409,"Opportunity changed");
}
const deterministic=(...s:string[])=>createHash("sha256").update(JSON.stringify(s)).digest("hex").slice(0,24);
export async function manualInvoice(a:MailboxActor,x:Record<string,unknown>,derived=false){
 keys(x,["number","amount","description","opportunityId"]);const number=text(x.number,128).trim().toUpperCase();if(!/^[A-Z0-9][A-Z0-9 ._/-]{0,127}$/.test(number))return problem(400,"Invalid invoice number");
 const amount=invoiceAmount(x.amount),description=text(x.description??"Manual Invoice",5000,true),oppId=x.opportunityId&&x.opportunityId!=="none"?projectId(x.opportunityId):null;
 const id=deterministic("uoc-manual-invoice",a.teamId,number);
 const created=await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const o=oppId?await crmOpp(db,a,oppId):null;
  if(o&&o.status!=="ACTIVE"&&o.status!=="PENDING")return problem(409,"Opportunity is not active");
  if(o&&currency(o.currency||o.currency_code||"USD")!=="USD")return problem(409,"Non-USD invoice requires reviewed currency handling");
  const c=o?.account?await account(db,a,o.account):null;
  const existing:Invoices[]=await db.invoices.findMany({where:{team_id:a.teamId,invoice_number:{equals:number,mode:"insensitive"}},take:2});
  if(existing.length){if(existing.length!==1||existing[0].id!==id)return problem(409,"Invoice number requires review");const i=await accessInvoice(db,a,id);if(i.status==="Archived"||i.assigned_user_id!==a.userId||i.invoice_amount!==amount||i.description!==description||JSON.stringify(i.opportunityIDs)!==JSON.stringify(oppId?[oppId]:[]))return problem(409,"Invoice number already used");return i;}
  if(derived&&o&&invoiceAmount(String(o.expected_revenue))!==amount)return problem(409,"Opportunity value changed");
  const row=await db.invoices.create({data:{id,v:0,invoice_number:number,invoice_amount:amount,description,invoice_currency:"USD",status:"Pending",payment_status:"UNPAID",date_due:new Date(Date.now()+7*86400000),invoice_file_mimeType:"application/manual",invoice_file_url:"",assigned_user_id:a.userId,assigned_account_id:c?.id??null,partner:c?plain(c.name,255):null,partner_email:c?plain(c.email,320):null,team_id:a.teamId,opportunityIDs:oppId?[oppId]:[],projectOpportunityIDs:[],connected_documents:[]}});
  if(o)await touchOpp(db,a,o,row.id);await audit(db,a,row.id,"INVOICE_CREATED");return row;
 });return {success:true,invoiceId:created.id};
}
export async function invoiceFromOpp(a:MailboxActor,id:unknown){
 const o=await crmOpp(prismadb,a,id);return manualInvoice(a,{number:"INV-"+o.id.toUpperCase(),amount:String(o.expected_revenue),description:"Invoice for "+(plain(o.name,512)||"opportunity"),opportunityId:o.id},true);
}
export async function changeInvoice(a:MailboxActor,id:unknown,x:Record<string,unknown>){
 keys(x,["partner","amount","payment_status"]);if(x.payment_status!==undefined&&x.payment_status!=="UNPAID")return problem(409,"Payment status requires verified settlement");
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const i=await accessInvoice(db,a,id,true);
  const amount=x.amount!==undefined?invoiceAmount(x.amount):i.invoice_amount;
  if(amount!==i.invoice_amount&&(i.opportunityIDs.length||i.projectOpportunityIDs.length||i.invoice_file_mimeType!=="application/manual"))return problem(409,"Linked or imported financial amount requires review");
  const partner=x.partner!==undefined?text(x.partner,255,true):i.partner;
  if(i.assigned_account_id&&partner!==i.partner)return problem(409,"Linked account identity cannot be overwritten");
  const n=await db.invoices.updateMany({where:{id:i.id,...invoiceScope(a),last_updated:i.last_updated,payment_status:"UNPAID"},data:{invoice_amount:amount,partner,last_updated_by:a.userId}});if(n.count!==1)return problem(409,"Invoice changed");
  await audit(db,a,i.id,"INVOICE_UPDATED");
 });return {success:true};
}
export async function archiveInvoice(a:MailboxActor,id:unknown){
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const i=await accessInvoice(db,a,id);if(i.status==="Archived")return;mutable(i);
  const n=await db.invoices.updateMany({where:{id:i.id,...invoiceScope(a),last_updated:i.last_updated,payment_status:"UNPAID"},data:{status:"Archived",visibility:false,last_updated_by:a.userId}});if(n.count!==1)return problem(409,"Invoice changed");await audit(db,a,i.id,"INVOICE_ARCHIVED");});return projectResponse({success:true,message:"Invoice archived; records retained"});
}
export async function linkInvoice(a:MailboxActor,id:unknown,oppId:unknown,type:unknown){
 if(type!=="crm_opportunity"&&type!=="project_opportunity")return problem(400,"Invalid opportunity type");
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const i=await accessInvoice(db,a,id,true);invoiceAmount(i.invoice_amount);if(i.invoice_currency!=="USD")return problem(409,"Currency requires review");
  if(type==="crm_opportunity"){
   const o=await crmOpp(db,a,oppId);if(o.status!=="ACTIVE"&&o.status!=="PENDING")return problem(409,"Opportunity is not active");if(currency(o.currency||o.currency_code||"USD")!=="USD"||(i.assigned_account_id&&i.assigned_account_id!==o.account)||i.projectOpportunityIDs.length||i.opportunityIDs.some(x=>x!==o.id))return problem(409,"Invoice relationship requires review");
   if(i.opportunityIDs.includes(o.id)&&o.invoiceIDs.includes(i.id))return;
   const linkedAccount=o.account?await account(db,a,o.account):null;
   const n=await db.invoices.updateMany({where:{id:i.id,...invoiceScope(a),last_updated:i.last_updated},data:{assigned_account_id:o.account??i.assigned_account_id,...(linkedAccount?{partner:plain(linkedAccount.name,255),partner_email:plain(linkedAccount.email,320)}:{}),opportunityIDs:{set:[o.id]},last_updated_by:a.userId}});if(n.count!==1)return problem(409,"Invoice changed");await touchOpp(db,a,o,i.id);
  }else{
   const {o,b}=await projectOpp(db,a,oppId,true);if(i.opportunityIDs.length||i.projectOpportunityIDs.some(x=>x!==o.id))return problem(409,"Invoice relationship requires review");if(i.projectOpportunityIDs.includes(o.id)&&o.invoiceIDs.includes(i.id))return;
   if(o.invoiceIDs.length>=100)return problem(409,"Invoice link limit");await boardTouch(db,a,b);
   const n=await db.invoices.updateMany({where:{id:i.id,...invoiceScope(a),last_updated:i.last_updated},data:{projectOpportunityIDs:{set:[o.id]},last_updated_by:a.userId}});if(n.count!==1)return problem(409,"Invoice changed");
   await db.project_Opportunities.update({where:{id:o.id,project:b.id},data:{invoiceIDs:{set:Array.from(new Set([...o.invoiceIDs,i.id]))}}});
  }await audit(db,a,i.id,"INVOICE_OPPORTUNITY_LINKED");
 });return {success:true};
}
export async function invoiceOppSearch(a:MailboxActor,q:unknown){
 const query=text(q,128,true),rows:crm_Opportunities[]=await prismadb.crm_Opportunities.findMany({where:{...oppScope(a),OR:[{name:{contains:query,mode:"insensitive"}},{description:{contains:query,mode:"insensitive"}}],AND:[oppScope(a)]},take:20,orderBy:{updatedAt:"desc"}});
 const result=[];for(const row of rows){try{const o=await crmOpp(prismadb,a,row.id);result.push({id:o.id,title:plain(o.name,512),subtitle:plain(o.description,500),type:"crm_opportunity"});}catch{}}
 const boards=await prismadb.boards.findMany({where:projectScope(a),select:{id:true},take:200});const proj=await prismadb.project_Opportunities.findMany({where:{project:{in:boards.map((b:{id:string})=>b.id)},OR:[{title:{contains:query,mode:"insensitive"}},{description:{contains:query,mode:"insensitive"}}]},take:20,orderBy:{createdAt:"desc"}});
 for(const r of proj){try{const {o,b}=await projectOpp(prismadb,a,r.id);result.push({id:o.id,title:plain(o.title,255),subtitle:plain(b.title,255),type:"project_opportunity"});}catch{}}
 await confirmActor(prismadb,a);return result;
}
export async function invoiceActivity(a:MailboxActor,id:unknown){
 const i=await accessInvoice(prismadb,a,id),rows=await prismadb.systemActivity.findMany({where:{team_id:a.teamId,resource:i.id,action:{startsWith:"INVOICE_"}},take:100,orderBy:{createdAt:"desc"}}),out=[];
 for(const r of rows){const u=r.userId?await prismadb.users.findFirst({where:{id:r.userId,team_id:a.teamId},select:{name:true}}):null;out.push({id:r.id,user:plain(u?.name,128)||"System",action:plain(r.action,128),details:null,timestamp:r.createdAt});}
 await confirmActor(prismadb,a);return out;
}
export async function unavailableInvoice(a:MailboxActor,id:unknown){await accessInvoice(prismadb,a,id);return projectResponse({error:"Verified private financial integration required; no external action performed"},409);}
