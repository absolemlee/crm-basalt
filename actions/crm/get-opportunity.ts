import {serverTask} from "@/lib/project-task-boundary";
import {browserDetail} from "@/lib/browser-crm";
export const getOpportunity=(id:string)=>serverTask(null as any,a=>browserDetail(a,"opportunities",id));
