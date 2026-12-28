import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {createProjectTask,updateProjectTask,retainTask,reorderTasks,addTaskComment,getVisibleTask,visibleTasks} from "@/lib/project-task-boundary";
export async function GET(req:Request,p:{params:Promise<{id:string}>}){const {id}=await p.params;return projectHandler(req,async a=>projectResponse(await getVisibleTask(a,id)));}
