import {projectHandler,projectResponse,boardSummary} from "@/lib/project-boundary";
type P={params:Promise<{projectId:string}>};
export async function GET(req:Request,{params}:P){const {projectId}=await params;return projectHandler(req,a=>boardSummary(a,projectId));}
