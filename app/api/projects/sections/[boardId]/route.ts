import {projectHandler,projectResponse,createSection} from "@/lib/project-boundary";
type P={params:Promise<{boardId:string}>};
export async function POST(req:Request,{params}:P){const {boardId}=await params;return projectHandler(req,a=>createSection(req,a,boardId));}
