import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {commitPool} from "@/lib/pool-import";
import {boundedJson} from "@/lib/public-intake-boundary";
export async function POST(req:Request){return projectHandler(req,async a=>projectResponse(await commitPool(a,await boundedJson(req,128*1024))));}
