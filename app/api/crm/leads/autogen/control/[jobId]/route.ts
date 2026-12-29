import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {controlJob} from "@/lib/lead-job-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
export async function POST(req:Request,{params}:{params:Promise<{jobId:string}>}){const {jobId}=await params;return projectHandler(req,async a=>projectResponse(await controlJob(a,jobId,await boundedJson(req))));}
