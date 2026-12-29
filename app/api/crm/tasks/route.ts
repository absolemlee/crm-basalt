import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {createCrmTask,readCrmTask,listCrmTasks,crmTaskComments,addCrmComment,archiveCrmTask,crmTaskDocuments,assignCrmTaskDocument} from "@/lib/crm-task-boundary";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse({tasks:await listCrmTasks(a)}));
export const DELETE=(req:Request)=>projectHandler(req,async a=>archiveCrmTask(a,(await boundedJson(req)).id));
