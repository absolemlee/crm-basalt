import {projectHandler,projectResponse} from "@/lib/project-boundary";
export async function POST(req:Request){return projectHandler(req,async ()=>projectResponse({error:"External AI parsing unavailable; enter ICP manually"},409));}
