import {serverTask} from "@/lib/project-task-boundary";
import {browserDetail} from "@/lib/browser-crm";
export const getAccount=(id:string)=>serverTask(null as any,a=>browserDetail(a,"accounts",id));
