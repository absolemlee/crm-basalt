import {projectHandler,projectResponse} from "@/lib/project-boundary";
export async function POST(req:Request){return projectHandler(req,async ()=>projectResponse({error:"External AI analysis unavailable; use local CSV mapping"},409));}
