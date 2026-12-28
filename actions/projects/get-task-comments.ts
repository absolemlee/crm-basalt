import {serverTask,taskComments} from "@/lib/project-task-boundary";
export const getTaskComments=(id:string)=>serverTask([] as Awaited<ReturnType<typeof taskComments>>,a=>taskComments(a,id));
