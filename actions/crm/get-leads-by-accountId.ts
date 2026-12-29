import {serverTask} from "@/lib/project-task-boundary";
import {relatedBrowser} from "@/lib/browser-crm";
export const getLeadsByAccountId=(id:string)=>serverTask([] as any[],a=>relatedBrowser(a,"accounts",id,"leads"));
