import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {createCrmTask,readCrmTask,listCrmTasks,crmTaskComments,addCrmComment,archiveCrmTask,crmTaskDocuments,assignCrmTaskDocument} from "@/lib/crm-task-boundary";
export async function POST(req:Request,{params}:{params:Promise<{taskId:string}>}){const {taskId}=await params;return projectHandler(req,a=>addCrmComment(req,a,taskId));}
