import {serverTask} from "@/lib/project-task-boundary";
import {relatedBrowser} from "@/lib/browser-crm";
export const getOpportunitiesFullByAccountId=(id:string)=>serverTask([] as any[],a=>relatedBrowser(a,"accounts",id,"opportunities"));
