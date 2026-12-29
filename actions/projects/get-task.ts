import {serverTask,getVisibleTask,taskComments,taskDocuments} from "@/lib/project-task-boundary";
export const getTask=(id:string)=>serverTask(null as any,async a=>({...await getVisibleTask(a,id),comments:await taskComments(a,id),documents:await taskDocuments(a,id)}));
