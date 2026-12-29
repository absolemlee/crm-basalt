import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {createProjectTask,updateProjectTask,retainTask,reorderTasks,addTaskComment,getVisibleTask,visibleTasks} from "@/lib/project-task-boundary";
export async function PUT(req:Request,p:{params:Promise<{taskId:string}>}){const {taskId}=await p.params;return projectHandler(req,async a=>updateProjectTask(a,taskId,await boundedJson(req)));}
