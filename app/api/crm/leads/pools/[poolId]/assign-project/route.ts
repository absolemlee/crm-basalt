import {projectHandler} from "@/lib/project-boundary";
import {bindPool} from "@/lib/project-relations";
export async function PATCH(req:Request,{params}:{params:Promise<{poolId:string}>}){const {poolId}=await params;return projectHandler(req,a=>bindPool(req,a,poolId,false));}
