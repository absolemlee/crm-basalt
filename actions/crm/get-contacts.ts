import {serverTask} from "@/lib/project-task-boundary";
import {browserList} from "@/lib/browser-crm";
export const getContacts=async()=>serverTask([] as any[],a=>browserList(a,"contacts"));
