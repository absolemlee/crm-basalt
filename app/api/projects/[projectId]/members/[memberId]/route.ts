import {projectHandler,projectResponse,removeMember} from "@/lib/project-boundary";
type P={params:Promise<{projectId:string;memberId:string}>};
export async function DELETE(req:Request,{params}:P){const {projectId,memberId}=await params;return projectHandler(req,a=>removeMember(a,projectId,memberId));}
