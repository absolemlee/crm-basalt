import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {createProjectTask,updateProjectTask,retainTask,reorderTasks,addTaskComment,getVisibleTask,visibleTasks} from "@/lib/project-task-boundary";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse({tasks:await visibleTasks(a)}));
export const PUT=(req:Request)=>projectHandler(req,async a=>{const b=await boundedJson(req);return updateProjectTask(a,b.id,b);});
export const DELETE=(req:Request)=>projectHandler(req,async a=>retainTask(a,(await boundedJson(req)).id));
