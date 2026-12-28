import {keyHandler,listTasks,createTask} from "@/lib/v1-boundary";
export const GET=(req:Request)=>keyHandler(req,a=>listTasks(req,a));
export const POST=(req:Request)=>keyHandler(req,a=>createTask(req,a));
