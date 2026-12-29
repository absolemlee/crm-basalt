import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {jobStatus} from "@/lib/lead-job-boundary";
export async function GET(req:Request,{params}:{params:Promise<{jobId:string}>}){const {jobId}=await params;return projectHandler(req,async a=>projectResponse(await jobStatus(a,jobId)));}
