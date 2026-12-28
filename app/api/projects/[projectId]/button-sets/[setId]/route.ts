import {projectHandler} from "@/lib/project-boundary";
import {listSets,createSet,changeSet,duplicateSet,listProjectOpps,createProjectOpp,linkOppTask} from "@/lib/project-relations";
type P={params:Promise<{projectId:string;setId:string}>};
export async function PATCH(req:Request,{params}:P){const {projectId,setId}=await params;return projectHandler(req,a=>changeSet(req,a,projectId,setId));}
