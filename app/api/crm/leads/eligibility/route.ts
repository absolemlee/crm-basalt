import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {eligibility} from "@/lib/lead-job-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
export async function POST(req:Request){return projectHandler(req,async a=>projectResponse(await eligibility(a,await boundedJson(req))));}
