import {serverTask} from "@/lib/project-task-boundary";
import {relatedBrowser} from "@/lib/browser-crm";
export const getAccountsByContactId=(id:string)=>serverTask([] as any[],a=>relatedBrowser(a,"contacts",id,"accounts"));
