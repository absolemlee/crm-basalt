import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {scopedCohort} from "@/lib/report-analytics";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse(await scopedCohort(req,a)));
