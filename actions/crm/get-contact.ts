import {serverTask} from "@/lib/project-task-boundary";
import {browserDetail} from "@/lib/browser-crm";
export const getContact=(id:string)=>serverTask(null as any,a=>browserDetail(a,"contacts",id));
