import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {createProjectTask,updateProjectTask,retainTask,reorderTasks,addTaskComment,getVisibleTask,visibleTasks} from "@/lib/project-task-boundary";
export const POST=(req:Request)=>projectHandler(req,a=>createProjectTask(req,a));
