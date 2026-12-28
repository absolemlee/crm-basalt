import {projectHandler,projectResponse,renameSection} from "@/lib/project-boundary";
type P={params:Promise<{sectionId:string}>};
export async function PUT(req:Request,{params}:P){const {sectionId}=await params;return projectHandler(req,a=>renameSection(req,a,sectionId));}
