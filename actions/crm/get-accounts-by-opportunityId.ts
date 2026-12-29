import {serverTask} from "@/lib/project-task-boundary";
import {relatedBrowser} from "@/lib/browser-crm";
export const getAccountsByOpportunityId=(id:string)=>serverTask([] as any[],a=>relatedBrowser(a,"opportunities",id,"accounts"));
