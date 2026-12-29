import {serverTask,taskDocuments} from "@/lib/project-task-boundary";
export const getTaskDocuments=(id:string)=>serverTask([] as Awaited<ReturnType<typeof taskDocuments>>,a=>taskDocuments(a,id));
