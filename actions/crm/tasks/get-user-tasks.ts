import {serverTask} from "@/lib/project-task-boundary";
import {listCrmTasks} from "@/lib/crm-task-boundary";
export const getUserCRMTasks=(id:string)=>serverTask([] as Awaited<ReturnType<typeof listCrmTasks>>,a=>listCrmTasks(a,{user:id}));
