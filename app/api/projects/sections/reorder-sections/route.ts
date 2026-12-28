import {projectHandler,projectResponse,reorderSections} from "@/lib/project-boundary";
export const PUT=(req:Request)=>projectHandler(req,a=>reorderSections(req,a));
