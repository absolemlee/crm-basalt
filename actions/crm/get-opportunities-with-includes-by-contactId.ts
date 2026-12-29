import {serverTask} from "@/lib/project-task-boundary";
import {relatedBrowser} from "@/lib/browser-crm";
export const getOpportunitiesFullByContactId=(id:string)=>serverTask([] as any[],a=>relatedBrowser(a,"contacts",id,"opportunities"));
