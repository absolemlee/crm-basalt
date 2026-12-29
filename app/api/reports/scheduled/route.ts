import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {listReports,scheduleReport} from "@/lib/report-boundary";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse(await listReports(a,true)));
export const POST=(req:Request)=>projectHandler(req,async a=>scheduleReport(a,await boundedJson(req)));
