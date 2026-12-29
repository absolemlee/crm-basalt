import {serverTask} from "@/lib/project-task-boundary";
import {browserDetail} from "@/lib/browser-crm";
export const getLead=(id:string)=>serverTask(null as any,a=>browserDetail(a,"leads",id));
