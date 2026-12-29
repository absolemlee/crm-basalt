import {serverTask} from "@/lib/project-task-boundary";
import {relatedBrowser} from "@/lib/browser-crm";
export const getContactsByOpportunityId=(id:string)=>serverTask([] as any[],a=>relatedBrowser(a,"opportunities",id,"contacts"));
