import {projectHandler,projectResponse,assignments} from "@/lib/project-boundary";
export const GET=(req:Request)=>projectHandler(req,a=>assignments(a));
