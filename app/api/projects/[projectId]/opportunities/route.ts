import {projectHandler} from "@/lib/project-boundary";
import {listSets,createSet,changeSet,duplicateSet,listProjectOpps,createProjectOpp,linkOppTask} from "@/lib/project-relations";
type P={params:Promise<{projectId:string}>};
export async function GET(req:Request,{params}:P){const {projectId}=await params;return projectHandler(req,a=>listProjectOpps(a,projectId));}
export async function POST(req:Request,{params}:P){const {projectId}=await params;return projectHandler(req,a=>createProjectOpp(req,a,projectId));}
