import {projectHandler,projectResponse} from "@/lib/project-boundary";
export async function POST(req:Request){return projectHandler(req,async ()=>{return projectResponse({error:"External lead generation requires verified execution"},409);});}
