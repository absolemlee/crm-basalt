import {projectHandler} from "@/lib/project-boundary";
import {leadBrand} from "@/lib/project-relations";
export async function GET(req:Request,{params}:{params:Promise<{leadId:string}>}){const {leadId}=await params;return projectHandler(req,a=>leadBrand(a,leadId));}
