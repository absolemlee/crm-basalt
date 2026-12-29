import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {listPools,poolDetail,renamePool,createPool,archivePool,poolMembers,setMember,poolDirectory,poolLeadList,readCandidates,addPoolLead,removePoolLead,assignCandidates,manualResources,manualPool,mergePools} from "@/lib/lead-pool-boundary";
type P={params:Promise<{poolId:string}>};
import {findPool} from "@/lib/pool-store";
export async function POST(req:Request,{params}:P){const {poolId}=await params;return projectHandler(req,async a=>{await findPool(a,poolId,true);return projectResponse({error:"Use verified campaign delivery with explicit consent; no candidate email prepared"},409);});}
