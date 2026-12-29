import {projectHandler} from "@/lib/project-boundary";
import {listSets,createSet,changeSet,duplicateSet,listProjectOpps,createProjectOpp,linkOppTask} from "@/lib/project-relations";
type P={params:Promise<{projectId:string;opportunityId:string}>};
export async function POST(req:Request,{params}:P){const {projectId,opportunityId}=await params;return projectHandler(req,a=>linkOppTask(req,a,projectId,opportunityId,true));}
export async function DELETE(req:Request,{params}:P){const {projectId,opportunityId}=await params;return projectHandler(req,a=>linkOppTask(req,a,projectId,opportunityId,false));}
