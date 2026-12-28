import {projectHandler,projectResponse,archiveBoard} from "@/lib/project-boundary";
type P={params:Promise<{projectId:string}>};
export async function DELETE(req:Request,{params}:P){const {projectId}=await params;return projectHandler(req,a=>archiveBoard(a,projectId));}
