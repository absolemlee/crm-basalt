import {projectHandler,projectResponse,removeSection} from "@/lib/project-boundary";
type P={params:Promise<{sectionId:string}>};
export async function DELETE(req:Request,{params}:P){const {sectionId}=await params;return projectHandler(req,a=>removeSection(a,sectionId));}
