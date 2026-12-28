import {projectHandler,projectResponse,watchBoard} from "@/lib/project-boundary";
type P={params:Promise<{projectId:string}>};
export async function POST(req:Request,{params}:P){const {projectId}=await params;return projectHandler(req,a=>watchBoard(a,projectId,false));}
