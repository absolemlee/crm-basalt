import {projectHandler,projectResponse,members,assignMember} from "@/lib/project-boundary";
type P={params:Promise<{projectId:string}>};
export async function GET(req:Request,{params}:P){const {projectId}=await params;return projectHandler(req,a=>members(a,projectId));}
export async function POST(req:Request,{params}:P){const {projectId}=await params;return projectHandler(req,a=>assignMember(req,a,projectId));}
