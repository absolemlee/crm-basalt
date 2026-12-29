import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {jobs} from "@/lib/lead-job-boundary";
export async function GET(req:Request){return projectHandler(req,async a=>projectResponse(await jobs(a)));}
