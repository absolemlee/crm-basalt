import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {insightSummary} from "@/lib/scoped-insights";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse(await insightSummary(a)));
