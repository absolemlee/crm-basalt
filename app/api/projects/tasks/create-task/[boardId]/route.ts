import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {createProjectTask,updateProjectTask,retainTask,reorderTasks,addTaskComment,getVisibleTask,visibleTasks} from "@/lib/project-task-boundary";
export async function POST(req:Request,p:{params:Promise<{boardId:string}>}){const {boardId}=await p.params;return projectHandler(req,a=>createProjectTask(req,a,boardId));}
