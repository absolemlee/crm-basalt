import {prismadb} from "@/lib/prisma";
import type {MailboxActor} from "@/lib/mailbox-sync";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {leadScope,contactMutationScope,isObjectId} from "@/lib/tenant-policy";
import {projectScope,boardAccess} from "@/lib/project-boundary";
import {taskAccess} from "@/lib/project-task-boundary";
import {crmTaskAccess} from "@/lib/crm-task-boundary";
import {oppScope,opportunity} from "@/lib/v1-boundary";
import {accessInvoice,invoiceAmount} from "@/lib/invoice-boundary";
import {ownerDocScope} from "@/lib/project-document-policy";
import {plain} from "@/lib/brand-boundary";
import {documentView} from "@/lib/document-policy";
import {REPORTABLE_OBJECTS} from "@/lib/reports-config";

const accountScope=(a:MailboxActor)=>({team_id:a.teamId,...(a.isAdmin?{}:{OR:[{createdBy:a.userId},{assigned_to:a.userId}]})});
const poolScope=(a:MailboxActor)=>({team_id:a.teamId,status:"ACTIVE",...(a.isAdmin?{}:{OR:[{user:a.userId},{assigned_members:{has:a.userId}}]})});
const contractScope=accountScope;
const contains=(q:string,k:string)=>({[k]:{contains:q,mode:"insensitive"}});
async function localAccount(db:DB,a:MailboxActor,id:unknown){if(id&&!await db.crm_Accounts.findFirst({where:{id,...accountScope(a)},select:{id:true}}))return problem(404,"Record relation unavailable");}
async function localAssignee(db:DB,a:MailboxActor,id:unknown){if(id&&!await db.users.findFirst({where:{id,team_id:a.teamId,userStatus:"ACTIVE"},select:{id:true}}))return problem(404,"Record relation unavailable");}
export type InsightKind="leads"|"accounts"|"contacts"|"opportunities"|"contracts"|"documents"|"invoices"|"tasks"|"projects"|"users"|"products"|"crmTasks"|"projectOpportunities"|"leadPools";
const dateFields:Record<InsightKind,string>={leads:"createdAt",accounts:"createdAt",contacts:"cratedAt",opportunities:"createdAt",contracts:"createdAt",documents:"date_created",invoices:"date_created",tasks:"createdAt",projects:"createdAt",users:"createdAt",products:"createdAt",crmTasks:"createdAt",projectOpportunities:"createdAt",leadPools:"createdAt"};
const searchFields:Record<InsightKind,string[]>={leads:["firstName","lastName","company","email"],accounts:["name","description","email"],contacts:["first_name","last_name","email"],opportunities:["name","description"],contracts:["title","description"],documents:["document_name","description"],invoices:["invoice_number","description","partner"],tasks:["title","content"],projects:["title","description"],users:["name"],products:["name","sku"],crmTasks:["title","content"],projectOpportunities:["title","description"],leadPools:["name"]};
const scopes=(a:MailboxActor):Record<InsightKind,{model:string,where:any}>=>({
 leads:{model:"crm_Leads",where:leadScope(a)},accounts:{model:"crm_Accounts",where:accountScope(a)},contacts:{model:"crm_Contacts",where:contactMutationScope(a)},
 opportunities:{model:"crm_Opportunities",where:oppScope(a)},contracts:{model:"crm_Contracts",where:contractScope(a)},documents:{model:"documents",where:ownerDocScope(a)},
 invoices:{model:"invoices",where:{team_id:a.teamId,...(a.isAdmin?{}:{assigned_user_id:a.userId})}},tasks:{model:"tasks",where:{team_id:a.teamId}},projects:{model:"boards",where:projectScope(a)},
 users:{model:"users",where:{team_id:a.teamId,userStatus:"ACTIVE",...(a.isAdmin?{}:{id:a.userId})}},products:{model:"crm_Products",where:{team_id:a.teamId,active:true}},
 crmTasks:{model:"crm_Accounts_Tasks",where:{team_id:a.teamId,OR:[{uocArchivedAt:null},{uocArchivedAt:{isSet:false}}]}},
 projectOpportunities:{model:"project_Opportunities",where:{assigned_project:{is:projectScope(a)}}},leadPools:{model:"crm_Lead_Pools",where:poolScope(a)}
});
type Row=Record<string,any>;
async function verify(a:MailboxActor,kind:InsightKind,r:Row){
 switch(kind){
  case "leads":await localAssignee(prismadb,a,r.assigned_to);await localAccount(prismadb,a,r.accountsIDs);if(r.project)await boardAccess(prismadb,a,r.project);return;
  case "accounts":await localAssignee(prismadb,a,r.assigned_to);await localAccount(prismadb,a,r.parent_account_id);return;
  case "contacts":await localAssignee(prismadb,a,r.assigned_to);await localAccount(prismadb,a,r.accountsIDs);await localAccount(prismadb,a,r.account);if(r.account&&r.accountsIDs&&r.account!==r.accountsIDs)return problem(404,"Record relation unavailable");return;
  case "contracts":await localAccount(prismadb,a,r.account);await localAssignee(prismadb,a,r.assigned_to);return;
  case "opportunities":await opportunity(prismadb,a,r.id);for(const id of (r.connected_contacts??[])){const c=await prismadb.crm_Contacts.findFirst({where:{id,...contactMutationScope(a)},select:{accountsIDs:true}});if(!c||c.accountsIDs&&c.accountsIDs!==r.account)return problem(404,"Record relation unavailable");}return;
  case "tasks":await taskAccess(prismadb,a,r.id);return;
  case "crmTasks":await crmTaskAccess(prismadb,a,r.id);return;
  case "invoices":await accessInvoice(prismadb,a,r.id);if(r.status==="Archived")return problem(404,"Archived invoice");return;
  case "projects":await boardAccess(prismadb,a,r.id);if(r.status==="ARCHIVED")return problem(404,"Archived project");return;
  case "projectOpportunities":await boardAccess(prismadb,a,r.project);if(r.status==="ARCHIVED")return problem(404,"Archived opportunity");return;
  case "documents":if(r.status!=="ACTIVE"||r.visibility==="HIDDEN")return problem(404,"Inactive document");return;
  case "leadPools":await localAssignee(prismadb,a,r.user);return;
  default:return;
 }
}
function dateRange(from?:Date,to?:Date){
 if(from!==undefined&&(!(from instanceof Date)||!Number.isFinite(+from))||to!==undefined&&(!(to instanceof Date)||!Number.isFinite(+to))||from&&to&&from>to)return problem(400,"Invalid date range");
 return from||to?{...(from?{gte:from}:{}),...(to?{lte:to}:{})}:null;
}
/** Only a trusted, server-owned model/field map reaches Prisma; input is not a query object. */
export async function scopedRows(a:MailboxActor,kind:InsightKind,options:{q?:string;from?:Date;to?:Date;cap?:number}={}){
 const {model,where}=scopes(a)[kind],cap=options.cap??500;
 const range=dateRange(options.from,options.to),conditions=[where];
 if(range&&kind!=="users"&&kind!=="products")conditions.push({[dateFields[kind]]:range});
 if(options.q)conditions.push({OR:searchFields[kind].map(k=>contains(options.q!,k))});
 const rows:Row[]=await (prismadb as any)[model].findMany({where:{AND:conditions},take:cap+1,orderBy:{id:"asc"}});
 const result=[];for(const r of rows.slice(0,cap)){try{await verify(a,kind,r);result.push(r);}catch{}}
 return {rows:result,truncated:rows.length>cap};
}
function projection(kind:InsightKind,r:Row):Row{
 const common={id:r.id};const p=(k:string,n=512)=>plain(r[k],n);
 switch(kind){
 case "leads":return {...common,firstName:p("firstName",128),lastName:p("lastName",128),company:p("company",255),email:p("email",320),status:p("status",64),pipeline_stage:p("pipeline_stage",64),createdAt:r.createdAt};
 case "accounts":return {...common,name:p("name",255),description:p("description",1000),email:p("email",320),industry:null,annual_revenue:p("annual_revenue",32),status:p("status",64),createdAt:r.createdAt};
 case "contacts":return {...common,first_name:p("first_name",128),last_name:p("last_name",128),email:p("email",320)};
 case "opportunities":return {...common,name:p("name",255),description:p("description",1000),budget:r.budget,expected_revenue:r.expected_revenue,close_date:r.close_date,status:p("status",64),createdAt:r.createdAt};
 case "contracts":return {...common,title:p("title",255),description:p("description",1000),value:r.value,startDate:r.startDate,endDate:r.endDate,status:p("status",64)};
 case "documents":return {...common,document_name:p("document_name",255),description:p("description",1000)};
 case "invoices":return {...common,invoice_number:p("invoice_number",128),description:p("description",1000),partner:p("partner",255)};
 case "tasks":case "crmTasks":return {...common,title:p("title",512),content:p("content",1000),priority:p("priority",32),taskStatus:p("taskStatus",32),dueDateAt:r.dueDateAt,createdAt:r.createdAt};
 case "projects":return {...common,title:p("title",255),description:p("description",1000)};
 case "users":return {...common,name:p("name",128)};
 case "products":return {...common,name:p("name",255),sku:p("sku",128)};
 case "projectOpportunities":return {...common,title:p("title",255),description:p("description",1000)};
 default:return {...common,name:p("name",255)};
 }
}
export async function scopedSearch(a:MailboxActor,value:unknown){
 if(typeof value!=="string"||value.trim().length<2||value.length>128||plain(value,128)!==value)return problem(400,"Search must be 2–128 characters");
 const q=value.trim(),kinds=["opportunities","accounts","contacts","leads","contracts","documents","invoices","tasks","projects","users","products","crmTasks"] as const;
 const results=await Promise.all(kinds.map(async kind=>{const {rows}=await scopedRows(a,kind,{q,cap:50});return [kind,rows.map(r=>projection(kind,r))] as const;}));
 await confirmActor(prismadb,a);return Object.fromEntries(results) as Record<typeof kinds[number],Row[]>;
}
const kinds=["leads","tasks","projects","contacts","accounts","contracts","invoices","documents","opportunities","projectOpportunities","users","leadPools","crmTasks"] as const;
export const emptySummary={leads:0,tasks:0,boards:0,contacts:0,accounts:0,contracts:0,invoices:0,documents:0,opportunities:0,users:0,revenue:0,actualRevenue:0,unrealizedRevenue:0,forecastRevenue:0,storageMB:0,leadPools:0,partial:false};
export async function insightSummary(a:MailboxActor,from?:Date,to?:Date){
 const pairs=await Promise.all(kinds.map(async k=>[k,await scopedRows(a,k,{from,to,cap:500})] as const)),data=Object.fromEntries(pairs) as Record<typeof kinds[number],{rows:Row[];truncated:boolean}>;
 const n=(k:typeof kinds[number])=>data[k].rows.length;
 let actual=0,unrealized=0,forecast=0,partial=pairs.some(([,r])=>r.truncated);
 const invoiceRows=new Map<string,{amount:number,row:Row}>();
 for(const i of data.invoices.rows){if(i.invoice_currency!=="USD"){partial=true;continue;}try{const amount=Math.round(Number(invoiceAmount(i.invoice_amount))*100);if(i.payment_status==="PAID")actual+=amount;else if(["UNPAID","PENDING"].includes(i.payment_status))unrealized+=amount;else{partial=true;continue;}invoiceRows.set(i.id,{amount,row:i});}catch{partial=true;}}
 for(const k of ["opportunities","projectOpportunities"] as const){for(const o of data[k].rows){
 if(k==="opportunities"&&o.status!=="ACTIVE"||k==="projectOpportunities"&&o.status!=="OPEN")continue;
 if(k==="opportunities"&&(o.currency||o.currency_code||"USD")!=="USD"){partial=true;continue;}
 const amount=k==="opportunities"?o.expected_revenue:o.valueEstimate;
 if(!Number.isSafeInteger(amount)||amount<0){partial=true;continue;}
 const ids=Array.from(new Set<string>(o.invoiceIDs??[]));let linked=0,valid=true;
 for(const id of ids){const found=invoiceRows.get(id),field=k==="opportunities"?"opportunityIDs":"projectOpportunityIDs";if(!found||!found.row[field]?.includes(o.id)){valid=false;break;}linked+=found.amount;}
 if(!valid){partial=true;continue;}forecast+=Math.max(0,amount*100-linked);
 }}
 const bytes=data.documents.rows.reduce((sum,r)=>sum+(Number.isSafeInteger(r.size)&&r.size>=0?r.size:0),0);
 await confirmActor(prismadb,a);
 return {leads:n("leads"),tasks:n("tasks")+n("crmTasks"),boards:n("projects"),contacts:n("contacts"),accounts:n("accounts"),contracts:n("contracts"),invoices:n("invoices"),documents:n("documents"),opportunities:n("opportunities")+n("projectOpportunities"),users:n("users"),revenue:(actual+unrealized+forecast)/100,actualRevenue:actual/100,unrealizedRevenue:unrealized/100,forecastRevenue:forecast/100,storageMB:Math.round(bytes/10000)/100,leadPools:n("leadPools"),partial};
}
export async function currentInsightCount(a:MailboxActor,k:InsightKind){const r=await scopedRows(a,k);await confirmActor(prismadb,a);return r.rows.length;}
export async function scopedRecentFiles(a:MailboxActor){
 const {rows}=await scopedRows(a,"documents",{cap:500});const ordered=rows.sort((x,y)=>+new Date(y.date_created??0)-+new Date(x.date_created??0)).slice(0,10),out=[];
 for(const r of ordered){const d=await documentView(a,r as any);if(d.document_file_url)out.push({id:d.id,name:plain(d.document_name,255),url:d.document_file_url,mimeType:d.document_file_mimeType,size:d.size,uploadedBy:plain(d.created_by?.name,128)||"Unknown",time:d.date_created?.toISOString()??""});}
 await confirmActor(prismadb,a);return out;
}
export async function visualPreview(a:MailboxActor,config:unknown){
 if(!config||typeof config!=="object"||Array.isArray(config))return problem(400,"Invalid report configuration");
 const x=config as Record<string,unknown>,target=REPORTABLE_OBJECTS.find(o=>o.id===x.objectType);
 if(Object.keys(x).some(k=>!["objectType","fields","filters","chartType"].includes(k)))return problem(400,"Unsupported report configuration");
 if(!target||!Array.isArray(x.fields)||x.fields.length<1||x.fields.length>20||!Array.isArray(x.filters)||x.filters.length>10)return problem(400,"Invalid report configuration");
 const allowed=new Set(target.fields.map(f=>f.id)),fields=x.fields as string[];
 if(fields.some(f=>typeof f!=="string"||!allowed.has(f))||new Set(fields).size!==fields.length)return problem(400,"Unsupported report field");
 const filters=x.filters.map(raw=>{if(!raw||typeof raw!=="object"||Array.isArray(raw))return problem(400,"Invalid filter");const f=raw as Record<string,unknown>;
 if(typeof f.field!=="string"||!allowed.has(f.field)||typeof f.operator!=="string"||!["equals","contains","gt","lt","not_empty"].includes(f.operator)||typeof f.value!=="string"||f.value.length>256)return problem(400,"Unsupported report filter");return {field:f.field,operator:f.operator,value:f.value};});
 const {rows,truncated}=await scopedRows(a,target.id as InsightKind,{cap:500});
 const matches=rows.map(r=>projection(target.id as InsightKind,r)).filter(r=>filters.every(f=>{const v=r[f.field];if(f.operator==="not_empty")return v!==null&&v!==undefined&&v!=="";if(f.operator==="contains")return typeof v==="string"&&v.toLowerCase().includes(f.value.toLowerCase());if(f.operator==="equals")return String(v)===f.value;return Number.isFinite(Number(v))&&Number.isFinite(Number(f.value))&&(f.operator==="gt"?Number(v)>Number(f.value):Number(v)<Number(f.value));}));
 const data=matches.slice(0,100).map(r=>Object.fromEntries([["id",r.id],...fields.map(f=>[f,r[f]??null])]));
 await confirmActor(prismadb,a);return {success:true,data,partial:truncated||matches.length>100};
}
