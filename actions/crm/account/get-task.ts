import {serverTask} from "@/lib/project-task-boundary";
import {readCrmTask,crmTaskComments,crmTaskDocuments} from "@/lib/crm-task-boundary";
export const getCrMTask=(id:string)=>serverTask(null as any,async a=>({...await readCrmTask(a,id),comments:await crmTaskComments(a,id),documents:await crmTaskDocuments(a,id)}));
export const getCrmTaskComments=(id:string)=>serverTask([] as Awaited<ReturnType<typeof crmTaskComments>>,a=>crmTaskComments(a,id));
export const getCrmTaskDocuments=(id:string)=>serverTask([] as Awaited<ReturnType<typeof crmTaskDocuments>>,a=>crmTaskDocuments(a,id));
