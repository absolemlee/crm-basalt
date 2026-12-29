"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {scopedSearch} from "@/lib/scoped-insights";
export interface SearchResult {type:"task"|"lead"|"project"|"opportunity"|"account"|"contact"|"contract"|"invoice"|"document"|"user"|"product";id:string;title:string;subtitle?:string|null;url:string;}
export const globalSearch=async(query:string):Promise<SearchResult[]>=>serverTask([] as SearchResult[],async a=>{
 const d=await scopedSearch(a,query),out:SearchResult[]=[];
 const add=(rows:Record<string,any>[],type:SearchResult["type"],title:(r:any)=>string,url:(r:any)=>string,subtitle?:(r:any)=>string)=>rows.slice(0,10).forEach(r=>out.push({id:r.id,type,title:title(r)||"Untitled",url:url(r),subtitle:subtitle?.(r)??null}));
 add(d.leads,"lead",r=>[r.firstName,r.lastName].filter(Boolean).join(" "),r=>"/crm/leads/"+r.id,r=>r.company);
 add(d.accounts,"account",r=>r.name,r=>"/crm/accounts/"+r.id);add(d.contacts,"contact",r=>[r.first_name,r.last_name].filter(Boolean).join(" "),r=>"/crm/contacts/"+r.id);
 add(d.opportunities,"opportunity",r=>r.name,r=>"/crm/opportunities/"+r.id);add(d.contracts,"contract",r=>r.title,r=>"/crm/contracts/"+r.id);
 add(d.projects,"project",r=>r.title,r=>"/projects/boards/"+r.id);add(d.tasks,"task",r=>r.title,r=>"/projects/tasks/viewtask/"+r.id);add(d.crmTasks,"task",r=>r.title,r=>"/crm/tasks/viewtask/"+r.id);
 add(d.invoices,"invoice",r=>r.invoice_number||"Draft invoice",r=>"/invoice/detail/"+r.id);add(d.documents,"document",r=>r.document_name,r=>"/documents/view/"+r.id);add(d.products,"product",r=>r.name,r=>"/crm/products/"+r.id);add(d.users,"user",r=>r.name,r=>"/settings/users/"+r.id);
 return out;
});
