import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {scopedClv} from "@/lib/report-analytics";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse(await scopedClv(req,a)));
