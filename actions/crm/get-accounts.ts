import {serverTask} from "@/lib/project-task-boundary";
import {browserList} from "@/lib/browser-crm";
export const getAccounts=async()=>serverTask([] as any[],a=>browserList(a,"accounts"));
