import {serverTask,visibleTasks} from "@/lib/project-task-boundary";
export const getUserTasks=(id:string)=>serverTask([] as Awaited<ReturnType<typeof visibleTasks>>,a=>visibleTasks(a,id));
